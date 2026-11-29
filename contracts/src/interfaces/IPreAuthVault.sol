// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title IPreAuthVault — authorize / capture / void for an ERC-20 stablecoin
/// @author Aevum Builder Challenge #1 submission (Fiducia)
/// @notice The card-rail primitive stablecoins lack, as a standalone interface.
///
/// Every card payment is three operations, not one: an **authorization** reserves
/// funds, a **capture** takes some or all of them later, and a **void** releases
/// the reservation. Token rails implement only the final settlement step, which is
/// why a hotel cannot take a crypto deposit, a fuel pump cannot pre-authorize, and
/// an agent cannot be given a budget it might not fully spend.
///
/// `approve()` is not a hold: an allowance does not stop the payer spending the
/// same balance elsewhere a second later. An implementation of this interface
/// therefore **escrows** the funds, and bounds that escrow with a mandatory
/// expiry plus a permissionless release so money can never be stranded.
///
/// @dev Published as its own interface so other builders can integrate against
///      Fiducia, or ship a competing implementation, without importing the vault.
///      MIT licensed. See docs/SPEC-PREAUTH.md for the full state machine.
interface IPreAuthVault {
    /*//////////////////////////////////////////////////////////////
                                  TYPES
    //////////////////////////////////////////////////////////////*/

    /// @notice Lifecycle of a hold. `Active` is the only mutable state; every
    ///         other state is terminal, so a hold can never be resurrected and
    ///         the audit trail stays honest.
    /// @param None      No hold has ever been opened at this id.
    /// @param Active    Funds are escrowed; capture, void and reclaim are reachable.
    /// @param Captured  Fully settled — the merchant took the final slice.
    /// @param Voided    Released early by the merchant; remainder went to the payer.
    /// @param Reclaimed Released after expiry by anyone; remainder went to the payer.
    enum HoldState {
        None,
        Active,
        Captured,
        Voided,
        Reclaimed
    }

    /// @notice A single authorization.
    /// @dev Field order is chosen for storage packing, not for readability:
    ///      slot 0 `payer|expiry|state` (160+64+8 = 232 bits), slot 1 `merchant`,
    ///      slot 2 `amount|captured` (128+128 = 256 bits). Three slots instead of
    ///      the four a naive ordering costs. tUSD8 has 6 decimals and a supply
    ///      around 3.2e6, so `uint128` is absurd headroom either way.
    /// @param payer    Who escrowed the funds, and the only address a release can pay.
    /// @param expiry   Unix seconds. Captures must happen strictly before this;
    ///                 at or after it, the hold can only unwind to the payer.
    /// @param state    See {HoldState}.
    /// @param merchant Who may capture, and the only address a capture can pay.
    /// @param amount   Total authorized, in token base units. Grows with
    ///                 {increaseAuthorization}; this is the amount actually
    ///                 received by the vault, not the amount requested.
    /// @param captured Cumulative captured so far. Always `<= amount`.
    struct Hold {
        address payer;
        uint64 expiry;
        HoldState state;
        address merchant;
        uint128 amount;
        uint128 captured;
    }

    /// @notice A merchant's scoped, revocable delegation of capture authority.
    /// @dev Least privilege by construction: a mandate lets an agent move money
    ///      **from a hold its merchant already owns** **to that merchant**. The
    ///      agent can never choose a destination, open a hold, void one, close
    ///      one, or touch another merchant's holds. That is the answer to "what
    ///      if the agent key leaks": the blast radius is exactly `totalCap`, and
    ///      it is capped on-chain rather than in the agent's own software.
    ///
    ///      The "close one" exclusion is load-bearing and easy to get wrong.
    ///      {captureAndClose} returns the whole un-captured remainder to the
    ///      payer, so an agent allowed to call it could destroy a large
    ///      authorization with a tiny capture — no money would reach the agent,
    ///      but the merchant would lose the hold, and the damage would scale
    ///      with the merchant's open holds rather than with `totalCap`. The
    ///      implementation therefore reverts {AgentMayNotClose}.
    /// @param perCaptureCap Maximum size of any single capture.
    /// @param totalCap      Cumulative ceiling for the mandate's whole lifetime.
    /// @param spent         Cumulative captured under this mandate. Monotonic.
    /// @param expiry        Hard stop, in unix seconds.
    /// @param revoked       Instant kill switch, independent of expiry.
    struct Mandate {
        uint128 perCaptureCap;
        uint128 totalCap;
        uint128 spent;
        uint64 expiry;
        bool revoked;
    }

    /// @notice Judge-facing activity counters, readable in one call.
    /// @dev Exists so on-chain activity can be **verified** rather than claimed:
    ///      a reviewer can `cast call vault "stats()"` and see what actually
    ///      happened, without indexing logs or trusting a screenshot.
    struct Stats {
        uint64 holdsOpened;
        uint64 holdsCaptured;
        uint64 holdsVoided;
        uint64 holdsReclaimed;
        uint128 totalAuthorized;
        uint128 totalCaptured;
        uint128 totalReturned;
        uint128 totalAgentCaptured;
    }

    /*//////////////////////////////////////////////////////////////
                                  EVENTS
    //////////////////////////////////////////////////////////////*/

    /// @notice A new hold was opened and funds were escrowed.
    /// @param amount The amount actually received by the vault.
    event HoldAuthorized(
        uint256 indexed id,
        address indexed payer,
        address indexed merchant,
        uint128 amount,
        uint64 expiry
    );

    /// @notice Incremental authorization — the payer topped up a live hold.
    event AuthorizationIncreased(uint256 indexed id, uint128 extra, uint128 newAmount);

    /// @notice Funds moved from the hold to the merchant.
    /// @param by       Either the merchant itself or an agent acting under a mandate.
    /// @param isAgent  True when `by != merchant`, i.e. a mandated capture.
    /// @param closed   True when this capture exhausted the hold and closed it.
    event HoldCaptured(
        uint256 indexed id,
        address indexed merchant,
        address indexed by,
        uint128 amount,
        uint128 totalCaptured,
        bool isAgent,
        bool closed
    );

    /// @notice The merchant released the hold early; `returned` went to the payer.
    /// @dev Emitted by {void} only. The remainder returned by {captureAndClose}
    ///      gets {RemainderReleased} instead, because that hold ends in
    ///      `Captured` — reusing this event would make an indexer's count of
    ///      voids disagree with `stats().holdsVoided`.
    event HoldVoided(uint256 indexed id, address indexed payer, uint128 returned);

    /// @notice {captureAndClose} returned the un-captured remainder to the payer.
    /// @dev The hold ends in `Captured`, not `Voided`. Together with
    ///      {HoldVoided} and {HoldReclaimed} this covers all three release
    ///      paths, one event each, so logs reconcile with {Stats}.
    event RemainderReleased(uint256 indexed id, address indexed payer, uint128 amount);

    /// @notice An expired hold was unwound; `returned` went to the payer.
    /// @param by Whoever triggered it — `reclaim` is permissionless by design.
    event HoldReclaimed(uint256 indexed id, address indexed payer, address by, uint128 returned);

    /// @notice A merchant granted or re-granted an agent mandate.
    /// @dev Re-granting resets `spent` to zero; the event is the audit trail.
    event MandateGranted(
        address indexed merchant,
        address indexed agent,
        uint128 perCaptureCap,
        uint128 totalCap,
        uint64 expiry
    );

    /// @notice A merchant revoked an agent mandate. Takes effect immediately.
    /// @param spentAtRevocation How much the agent had captured when the kill
    ///        switch was pulled — the number an incident review needs.
    event MandateRevoked(
        address indexed merchant, address indexed agent, uint128 spentAtRevocation
    );

    /*//////////////////////////////////////////////////////////////
                                  ERRORS
    //////////////////////////////////////////////////////////////*/
    // Custom errors, not require strings: cheaper, and the error *name* is what
    // the frontend turns into a plain-language sentence (see humanizeTxError in
    // @aevum/sdk). Names are therefore written to read well once de-camel-cased.

    /// @notice A zero amount was supplied where a positive one is required.
    error ZeroAmount();

    /// @notice The zero address was supplied where a real account is required.
    error ZeroAddress();

    /// @notice A payer tried to open a hold against themselves.
    error MerchantIsPayer();

    /// @notice Amount does not fit in `uint128`.
    error AmountTooLarge(uint256 amount);

    /// @notice `expiry` is already in the past, so the hold could never be captured.
    error ExpiryInPast(uint64 expiry, uint64 nowTs);

    /// @notice `expiry` is further out than the implementation's maximum duration.
    error ExpiryTooFar(uint64 expiry, uint64 maxExpiry);

    /// @notice The hold is not `Active`, so this operation is unreachable.
    error HoldNotActive(uint256 id, HoldState state);

    /// @notice The hold has passed its expiry: it can now only unwind to the payer.
    error HoldExpired(uint256 id, uint64 expiry);

    /// @notice The hold has not reached its expiry yet, so it cannot be reclaimed.
    error HoldNotYetExpired(uint256 id, uint64 expiry);

    /// @notice Caller is not the payer of this hold.
    error NotPayer(uint256 id, address caller);

    /// @notice Caller is not the merchant of this hold.
    error NotMerchant(uint256 id, address caller);

    /// @notice Caller is neither the merchant nor an agent mandated by it.
    error NotAuthorizedToCapture(uint256 id, address caller);

    /// @notice An agent tried to {captureAndClose}. Closing a hold discards the
    ///         merchant's remaining authorization, so only the merchant may do
    ///         it; a mandated agent is capture-only.
    error AgentMayNotClose(uint256 id, address agent);

    /// @notice Capture is larger than what is left on the hold.
    error CaptureExceedsRemaining(uint256 id, uint128 requested, uint128 remaining);

    /// @notice The caller holds no mandate from this merchant.
    error NoMandate(address merchant, address agent);

    /// @notice The mandate was revoked. Instant, unconditional, irreversible.
    error MandateIsRevoked(address merchant, address agent);

    /// @notice The mandate's hard expiry has passed.
    error MandateHasExpired(address merchant, address agent, uint64 expiry);

    /// @notice Single capture exceeds the mandate's per-capture cap.
    error ExceedsPerCaptureCap(uint128 requested, uint128 perCaptureCap);

    /// @notice Capture would push the mandate past its cumulative cap.
    error ExceedsTotalCap(uint128 wouldSpend, uint128 totalCap);

    /// @notice Caps are nonsensical — zero, or a per-capture cap above the total.
    error InvalidMandateCaps(uint128 perCaptureCap, uint128 totalCap);

    /// @notice A merchant tried to mandate itself.
    error AgentIsMerchant();

    /// @notice The token moved less than the vault asked for and credited nothing.
    error NoTokensReceived();

    /*//////////////////////////////////////////////////////////////
                             PAYER OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Escrow `amount` and open an `Active` hold in favour of `merchant`.
    /// @dev Pulls tokens from `msg.sender`, who must have approved the vault.
    ///      The hold is credited with the amount **actually received**, which
    ///      differs from `amount` only for a fee-on-transfer token.
    /// @param merchant Who may later capture. Cannot be the caller or zero.
    /// @param amount   Base units to escrow. Must be positive.
    /// @param expiry   Unix seconds, in the future and within the max duration.
    /// @return id The new hold's identifier. Ids start at 1; 0 is never valid.
    function authorize(address merchant, uint256 amount, uint64 expiry)
        external
        returns (uint256 id);

    /// @notice Top up a live hold — the hotel adds a night.
    /// @dev Payer only, `Active` only, before expiry only.
    function increaseAuthorization(uint256 id, uint256 extra) external;

    /*//////////////////////////////////////////////////////////////
                            MERCHANT OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Pay `amount` from the hold to the merchant.
    /// @dev Callable by the merchant or by an agent inside its mandate. The hold
    ///      stays `Active` while a remainder exists and becomes `Captured` when
    ///      the capture exhausts it. Must happen strictly before expiry.
    function capture(uint256 id, uint256 amount) external;

    /// @notice Capture `amount` and return the remainder to the payer, in one tx.
    /// @dev The checkout path: a hotel holding 200 charges 140 and the payer is
    ///      whole again immediately, with no second transaction and no waiting
    ///      for expiry.
    ///
    ///      **Merchant only.** A mandated agent calling this reverts
    ///      {AgentMayNotClose}: discarding the merchant's remaining
    ///      authorization is the merchant's decision, not its agent's. An agent
    ///      that should settle a hold in full captures the exact remainder with
    ///      {capture}, which closes the hold without discarding anything.
    function captureAndClose(uint256 id, uint256 amount) external;

    /// @notice Release the whole remainder to the payer and close the hold.
    /// @dev Merchant only. Allowed before and after expiry: the destination is
    ///      the payer either way, so there is no reason to block it.
    function void(uint256 id) external;

    /*//////////////////////////////////////////////////////////////
                           PERMISSIONLESS RELEASE
    //////////////////////////////////////////////////////////////*/

    /// @notice After expiry, return the remainder to the payer. Callable by anyone.
    /// @dev Permissionless on purpose. If only the payer could reclaim, a payer
    ///      who lost their key would be frozen until the merchant felt like
    ///      voiding. Funds go **only** to the recorded payer, so a third-party
    ///      caller gains nothing but paying the gas — which is exactly what lets
    ///      a keeper sweep expired holds on everyone's behalf.
    function reclaim(uint256 id) external;

    /*//////////////////////////////////////////////////////////////
                             MANDATE OPERATIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Let `agent` capture on the caller's holds, within hard caps.
    /// @dev Re-granting overwrites the mandate and resets `spent` to zero.
    /// @param perCaptureCap Max single capture. Must be positive and `<= totalCap`.
    /// @param totalCap      Lifetime cumulative ceiling.
    /// @param expiry        Hard stop, in the future and within the max duration.
    function grantMandate(address agent, uint128 perCaptureCap, uint128 totalCap, uint64 expiry)
        external;

    /// @notice Kill an agent's authority immediately. The only kill switch needed.
    /// @dev Idempotent-safe to call on an unknown agent? No — it reverts with
    ///      {NoMandate}, so a revocation that silently did nothing is impossible.
    function revokeMandate(address agent) external;

    /*//////////////////////////////////////////////////////////////
                                   VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @notice The token this vault escrows. Immutable for the vault's lifetime.
    function token() external view returns (address);

    /// @notice Longest hold this vault will open, in seconds.
    function maxHoldDuration() external view returns (uint64);

    /// @notice Sum of `amount - captured` over every `Active` hold.
    /// @dev The vault's total obligation to payers and merchants.
    function totalHeld() external view returns (uint256);

    /// @notice Full hold record. Returns a zeroed struct with `state == None` for
    ///         an id that was never opened.
    function getHold(uint256 id) external view returns (Hold memory);

    /// @notice What is still capturable or returnable on a hold. Zero once terminal.
    function remaining(uint256 id) external view returns (uint128);

    /// @notice Full mandate record for a merchant/agent pair.
    function getMandate(address merchant, address agent) external view returns (Mandate memory);

    /// @notice How much `agent` may still capture in one go, right now.
    /// @dev Zero if revoked, expired, or the cumulative cap is exhausted. This is
    ///      the number a UI should show next to the kill switch.
    function mandateHeadroom(address merchant, address agent) external view returns (uint128);

    /// @notice The id the next {authorize} will use.
    function nextHoldId() external view returns (uint256);

    /// @notice Activity counters. See {Stats}.
    function stats() external view returns (Stats memory);

    /// @notice Proof the vault owes no more than it holds.
    /// @dev `healthy` must be true in every block. It is asserted as an invariant
    ///      in the test suite and surfaced in the UI so the claim is checkable
    ///      rather than promised.
    function solvency() external view returns (uint256 balance, uint256 owed, bool healthy);
}
