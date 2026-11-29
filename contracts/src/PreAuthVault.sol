// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPreAuthVault} from "./interfaces/IPreAuthVault.sol";

/// @title PreAuthVault — authorize / capture / void for a single ERC-20
/// @notice Fiducia's core contract. Escrows a stablecoin under a mandatory expiry,
///         lets the merchant capture part or all of it, and returns everything
///         un-captured to the payer on void, close or expiry.
///
/// @dev Design decisions worth knowing before you read the code:
///
///      **Escrow, not allowance.** `authorize` moves tokens into this contract.
///      Tracking an `approve()` allowance would be cheaper but it is not a hold:
///      the payer could drain the balance and the "hold" would evaporate at
///      capture time, which is the exact failure mode merchants need removed.
///      The cost is that the payer's funds sit idle, which is bounded by the
///      mandatory expiry and the permissionless {reclaim}.
///
///      **No admin over funds.** There is deliberately no owner, no pause, no
///      upgrade path and no sweep. Nothing in this contract can move a payer's
///      money to an address that is not the hold's recorded `payer` or
///      `merchant` — including the deployer's. The vault is not a custodian with
///      good intentions; it is a custodian with no options.
///
///      **Capture is barred after expiry.** The spec's state machine allows a
///      capture while `Active`; this implementation additionally requires
///      `block.timestamp < expiry`. Without that, a merchant could sit on a hold
///      indefinitely and capture whenever it suited them, racing the payer's
///      reclaim. Barring it makes the payer's guarantee unconditional: once
///      expiry passes, the only reachable outcome is "the money goes back".
///      {void} stays open after expiry because its destination is the payer
///      either way.
///
///      **Classic `ReentrancyGuard`, not the transient variant.** Aevum runs
///      cdk-erigon (Polygon CDK family) and this codebase compiles for `paris`,
///      so `TSTORE`/`TLOAD` are off the table. See the comment in foundry.toml.
///
///      **Credited amounts are measured, not assumed.** Transfers are bracketed
///      by balance reads and the hold is credited with what actually arrived.
///      tUSD8 is a plain token, but a vault whose solvency invariant depends on
///      a token's honesty is a vault with a latent hole in it.
contract PreAuthVault is IPreAuthVault, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/

    /// @notice The escrowed token. Immutable: one vault, one asset, no routing.
    IERC20 public immutable asset;

    /// @notice Longest hold this vault will open. 30 days, matching the outer
    ///         bound of real card-network authorization windows.
    uint64 public constant MAX_HOLD_DURATION = 30 days;

    /// @dev Hold records by id. Ids start at 1 so that a zeroed struct — and the
    ///      id 0 — are unambiguously "never existed".
    mapping(uint256 => Hold) private _holds;

    /// @dev merchant => agent => mandate.
    mapping(address => mapping(address => Mandate)) private _mandates;

    /// @dev Next id {authorize} will hand out.
    uint256 private _nextHoldId = 1;

    /// @inheritdoc IPreAuthVault
    /// @dev Maintained incrementally so {solvency} is a cheap read rather than a
    ///      loop over every hold. Every path that moves tokens out of a hold
    ///      decrements this by the same number it transfers.
    uint256 public totalHeld;

    /// @dev Activity counters. See {Stats}.
    Stats private _stats;

    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    /// @param token_ The ERC-20 to escrow. On Aevum testnet this is tUSD8
    ///        (6 decimals) at 0x456569838f1d43009A91ebA4263147Afd7233483.
    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        asset = IERC20(token_);
    }

    /*//////////////////////////////////////////////////////////////
                             PAYER OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPreAuthVault
    function authorize(address merchant, uint256 amount, uint64 expiry)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (merchant == address(0)) revert ZeroAddress();
        if (merchant == msg.sender) revert MerchantIsPayer();
        if (amount == 0) revert ZeroAmount();
        _checkExpiry(expiry);

        uint128 credited = _pullFunds(msg.sender, amount);

        id = _nextHoldId++;
        _holds[id] = Hold({
            payer: msg.sender,
            expiry: expiry,
            state: HoldState.Active,
            merchant: merchant,
            amount: credited,
            captured: 0
        });

        totalHeld += credited;
        _stats.holdsOpened += 1;
        _stats.totalAuthorized += credited;

        emit HoldAuthorized(id, msg.sender, merchant, credited, expiry);
    }

    /// @inheritdoc IPreAuthVault
    function increaseAuthorization(uint256 id, uint256 extra) external nonReentrant {
        Hold storage hold = _holds[id];
        _requireActive(id, hold);
        // Identity before timing, so someone who is not the payer is told that
        // rather than being told about an expiry that was never their business.
        if (msg.sender != hold.payer) revert NotPayer(id, msg.sender);
        _requireNotExpired(id, hold);
        if (extra == 0) revert ZeroAmount();

        uint128 credited = _pullFunds(msg.sender, extra);

        // Widen before adding so an oversized top-up surfaces as the named
        // {AmountTooLarge} rather than a bare arithmetic panic. A panic is
        // technically safe and completely unreadable in a toast.
        uint128 newAmount = _toUint128(uint256(hold.amount) + uint256(credited));
        hold.amount = newAmount;

        totalHeld += credited;
        _stats.totalAuthorized += credited;

        emit AuthorizationIncreased(id, credited, newAmount);
    }

    /*//////////////////////////////////////////////////////////////
                            MERCHANT OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPreAuthVault
    function capture(uint256 id, uint256 amount) external nonReentrant {
        _capture(id, amount, false);
    }

    /// @inheritdoc IPreAuthVault
    function captureAndClose(uint256 id, uint256 amount) external nonReentrant {
        _capture(id, amount, true);
    }

    /// @inheritdoc IPreAuthVault
    function void(uint256 id) external nonReentrant {
        Hold storage hold = _holds[id];
        _requireActive(id, hold);
        if (msg.sender != hold.merchant) revert NotMerchant(id, msg.sender);

        uint128 refund = hold.amount - hold.captured;
        address payer = hold.payer;

        // State before transfer, every time. The guard makes reentrancy moot,
        // but ordering effects this way means the contract is still correct if
        // the guard is ever removed.
        hold.state = HoldState.Voided;
        totalHeld -= refund;
        _stats.holdsVoided += 1;
        _stats.totalReturned += refund;

        emit HoldVoided(id, payer, refund);

        // `refund` is always positive here: a capture that exhausts a hold sets
        // `Captured`, which is terminal, so an Active hold always has something
        // left. No zero-amount guard, because a branch that cannot be taken is
        // a branch nobody can reason about.
        asset.safeTransfer(payer, refund);
    }

    /*//////////////////////////////////////////////////////////////
                           PERMISSIONLESS RELEASE
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPreAuthVault
    function reclaim(uint256 id) external nonReentrant {
        Hold storage hold = _holds[id];
        _requireActive(id, hold);
        if (block.timestamp < hold.expiry) revert HoldNotYetExpired(id, hold.expiry);

        uint128 refund = hold.amount - hold.captured;
        address payer = hold.payer;

        hold.state = HoldState.Reclaimed;
        totalHeld -= refund;
        _stats.holdsReclaimed += 1;
        _stats.totalReturned += refund;

        emit HoldReclaimed(id, payer, msg.sender, refund);

        // Positive for the same reason as in {void}: an Active hold always has
        // an un-captured remainder.
        asset.safeTransfer(payer, refund);
    }

    /*//////////////////////////////////////////////////////////////
                             MANDATE OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPreAuthVault
    function grantMandate(address agent, uint128 perCaptureCap, uint128 totalCap, uint64 expiry)
        external
    {
        if (agent == address(0)) revert ZeroAddress();
        if (agent == msg.sender) revert AgentIsMerchant();
        if (perCaptureCap == 0 || totalCap == 0 || perCaptureCap > totalCap) {
            revert InvalidMandateCaps(perCaptureCap, totalCap);
        }
        _checkExpiry(expiry);

        // A re-grant is a fresh mandate, `spent` included. Raising a cap without
        // resetting the counter would make "how much can this agent still take"
        // depend on history the merchant has probably forgotten; the event log
        // keeps the previous mandate's record.
        _mandates[msg.sender][agent] = Mandate({
            perCaptureCap: perCaptureCap,
            totalCap: totalCap,
            spent: 0,
            expiry: expiry,
            revoked: false
        });

        emit MandateGranted(msg.sender, agent, perCaptureCap, totalCap, expiry);
    }

    /// @inheritdoc IPreAuthVault
    function revokeMandate(address agent) external {
        Mandate storage mandate = _mandates[msg.sender][agent];
        // `expiry == 0` is the only reliable "never granted" marker, since caps
        // are validated non-zero at grant time and expiry is validated future.
        if (mandate.expiry == 0) revert NoMandate(msg.sender, agent);
        if (mandate.revoked) revert MandateIsRevoked(msg.sender, agent);

        mandate.revoked = true;

        emit MandateRevoked(msg.sender, agent, mandate.spent);
    }

    /*//////////////////////////////////////////////////////////////
                                   VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPreAuthVault
    function token() external view returns (address) {
        return address(asset);
    }

    /// @inheritdoc IPreAuthVault
    function maxHoldDuration() external pure returns (uint64) {
        return MAX_HOLD_DURATION;
    }

    /// @inheritdoc IPreAuthVault
    function getHold(uint256 id) external view returns (Hold memory) {
        return _holds[id];
    }

    /// @inheritdoc IPreAuthVault
    function remaining(uint256 id) external view returns (uint128) {
        Hold storage hold = _holds[id];
        if (hold.state != HoldState.Active) return 0;
        return hold.amount - hold.captured;
    }

    /// @inheritdoc IPreAuthVault
    function getMandate(address merchant, address agent) external view returns (Mandate memory) {
        return _mandates[merchant][agent];
    }

    /// @inheritdoc IPreAuthVault
    function mandateHeadroom(address merchant, address agent) external view returns (uint128) {
        Mandate storage mandate = _mandates[merchant][agent];
        if (mandate.expiry == 0 || mandate.revoked) return 0;
        if (block.timestamp >= mandate.expiry) return 0;
        if (mandate.spent >= mandate.totalCap) return 0;

        uint128 left = mandate.totalCap - mandate.spent;
        return left < mandate.perCaptureCap ? left : mandate.perCaptureCap;
    }

    /// @inheritdoc IPreAuthVault
    function nextHoldId() external view returns (uint256) {
        return _nextHoldId;
    }

    /// @inheritdoc IPreAuthVault
    function stats() external view returns (Stats memory) {
        return _stats;
    }

    /// @inheritdoc IPreAuthVault
    function solvency() external view returns (uint256 balance, uint256 owed, bool healthy) {
        balance = asset.balanceOf(address(this));
        owed = totalHeld;
        healthy = balance >= owed;
    }

    /*//////////////////////////////////////////////////////////////
                                 INTERNALS
    //////////////////////////////////////////////////////////////*/

    /// @dev The one code path that pays a merchant. `close` folds the remainder
    ///      back to the payer in the same transaction.
    function _capture(uint256 id, uint256 amount, bool close) private {
        Hold storage hold = _holds[id];
        _requireActive(id, hold);
        _requireNotExpired(id, hold);
        if (amount == 0) revert ZeroAmount();

        uint128 amount128 = _toUint128(amount);

        address merchant = hold.merchant;
        address payer = hold.payer;
        bool isAgent = msg.sender != merchant;

        // Closing a hold discards the merchant's remaining authorization, which
        // is a decision only the merchant gets to make. Without this line a
        // mandate capped at 1 tUSD8 per capture could close a 500 tUSD8 hold
        // with a one-unit capture: no money reaches the agent, but the
        // merchant's authorization is destroyed, and the blast radius would be
        // every live hold of that merchant rather than the mandate's totalCap.
        if (isAgent && close) revert AgentMayNotClose(id, msg.sender);

        // Authority before amount. An unauthorized caller must always be told
        // they are not authorized — if the remaining-amount check came first, a
        // stranger asking for too much would get CaptureExceedsRemaining and
        // learn nothing about why they were really refused.
        //
        // An agent's caps are consumed here and nowhere else, so there is
        // exactly one place where delegated spend is accounted.
        if (isAgent) _consumeMandate(id, merchant, msg.sender, amount128);

        uint128 left = hold.amount - hold.captured;
        if (amount128 > left) revert CaptureExceedsRemaining(id, amount128, left);

        uint128 newCaptured = hold.captured + amount128;
        hold.captured = newCaptured;

        uint128 refund = 0;
        bool closed = false;
        if (newCaptured == hold.amount) {
            // Exhausted: terminal regardless of which entrypoint was used.
            hold.state = HoldState.Captured;
            closed = true;
        } else if (close) {
            refund = hold.amount - newCaptured;
            hold.state = HoldState.Captured;
            closed = true;
        }

        totalHeld -= (amount128 + refund);
        _stats.totalCaptured += amount128;
        if (isAgent) _stats.totalAgentCaptured += amount128;
        if (closed) _stats.holdsCaptured += 1;
        if (refund > 0) _stats.totalReturned += refund;

        // A distinct event, deliberately not HoldVoided: this hold ends in
        // `Captured`, so an indexer counting HoldVoided logs would disagree with
        // stats().holdsVoided. Each release path gets its own event and the
        // logs reconcile with the counters.
        emit HoldCaptured(id, merchant, msg.sender, amount128, newCaptured, isAgent, closed);
        if (refund > 0) emit RemainderReleased(id, payer, refund);

        asset.safeTransfer(merchant, amount128);
        if (refund > 0) asset.safeTransfer(payer, refund);
    }

    /// @dev Validate an agent's mandate and charge the capture against it.
    ///      Every rejection has its own named error so the UI can say which rule
    ///      stopped the agent, not just that something did.
    function _consumeMandate(uint256 id, address merchant, address agent, uint128 amount) private {
        Mandate storage mandate = _mandates[merchant][agent];

        // No mandate at all is the "stranger" case: the clearest thing to tell
        // the caller is that they may not capture this hold, not that a record
        // they never had is missing.
        if (mandate.expiry == 0) revert NotAuthorizedToCapture(id, agent);
        if (mandate.revoked) revert MandateIsRevoked(merchant, agent);
        if (block.timestamp >= mandate.expiry) {
            revert MandateHasExpired(merchant, agent, mandate.expiry);
        }
        if (amount > mandate.perCaptureCap) {
            revert ExceedsPerCaptureCap(amount, mandate.perCaptureCap);
        }

        // Widened before adding, like {increaseAuthorization}: an addition that
        // overflowed uint128 would panic (0x11) instead of reverting with the
        // named ExceedsTotalCap, and a panic is unreadable in a toast. Not
        // reachable with tUSD8's supply, but the cap check should fail as a cap
        // check at any supply.
        uint256 wouldSpend = uint256(mandate.spent) + uint256(amount);
        if (wouldSpend > mandate.totalCap) {
            revert ExceedsTotalCap(_toUint128(wouldSpend), mandate.totalCap);
        }

        mandate.spent = uint128(wouldSpend);
    }

    /// @dev Pull tokens in and return what actually arrived.
    function _pullFunds(address from, uint256 amount) private returns (uint128) {
        uint256 before = asset.balanceOf(address(this));
        asset.safeTransferFrom(from, address(this), amount);
        uint256 received = asset.balanceOf(address(this)) - before;
        if (received == 0) revert NoTokensReceived();
        return _toUint128(received);
    }

    function _requireActive(uint256 id, Hold storage hold) private view {
        if (hold.state != HoldState.Active) revert HoldNotActive(id, hold.state);
    }

    function _requireNotExpired(uint256 id, Hold storage hold) private view {
        if (block.timestamp >= hold.expiry) revert HoldExpired(id, hold.expiry);
    }

    function _checkExpiry(uint64 expiry) private view {
        uint64 nowTs = uint64(block.timestamp);
        if (expiry <= nowTs) revert ExpiryInPast(expiry, nowTs);
        uint64 maxExpiry = nowTs + MAX_HOLD_DURATION;
        if (expiry > maxExpiry) revert ExpiryTooFar(expiry, maxExpiry);
    }

    function _toUint128(uint256 value) private pure returns (uint128) {
        if (value > type(uint128).max) revert AmountTooLarge(value);
        // casting to 'uint128' is safe because the line above rejects every value
        // that would truncate. This is the only downcast in the contract, which is
        // why it is funnelled through one function rather than inlined.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128(value);
    }
}
