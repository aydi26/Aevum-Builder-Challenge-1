// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IPreAuthVault} from "../../src/interfaces/IPreAuthVault.sol";

/// @title ReentrantToken
/// @notice A 6-decimal token that calls back into the vault from inside
///         `transfer`, so the `nonReentrant` guard can be proven rather than
///         asserted in a comment.
///
/// @dev tUSD8 is a plain token and does not do this. The mock exists because the
///      vault hands control to the token on every payout
///      (`asset.safeTransfer(...)`), and "the guard protects us" is a claim that
///      is only worth anything if a test has tried to break it.
///
///      The callback hangs off `transfer`, not `_update`, on purpose: the vault's
///      inbound leg uses `transferFrom`, and re-entering during `authorize` would
///      test a different (and far less interesting) thing than re-entering during
///      a payout.
///
///      To make the attack a real one rather than a formality, the test points a
///      hold's `merchant` or `payer` at this contract. The nested call then
///      arrives with `msg.sender == address(this)`, which **passes** the vault's
///      authority check — so if the nested call still fails, the guard is the
///      only thing that can have stopped it.
contract ReentrantToken is ERC20 {
    /// @notice Which vault entrypoint the callback should try to re-enter.
    enum Attack {
        None,
        Capture,
        CaptureAndClose,
        Void,
        Reclaim,
        IncreaseAuthorization
    }

    address public vault;
    Attack public attack;
    uint256 public holdId;
    uint256 public amount;

    /// @notice When true the callback swallows the nested revert and records it,
    ///         so a test can inspect the guard's error *and* assert that the
    ///         outer operation still settled correctly.
    bool public swallow;

    /// @notice True once the callback has actually fired — guards against a test
    ///         that proves nothing because the hook never ran.
    bool public didReenter;

    /// @notice Raw return data of the nested call when it reverted; empty when it
    ///         did not revert.
    bytes public lastRevert;

    constructor() ERC20("Reentrant USD8", "xUSD8") {}

    /// @dev Six decimals, like the asset it stands in for.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 value) external {
        _mint(to, value);
    }

    /// @dev Lets the token act as a hold's `payer`: it approves the vault to pull
    ///      its own balance.
    function selfApprove(address spender, uint256 value) external {
        _approve(address(this), spender, value);
    }

    function arm(address vault_, Attack attack_, uint256 holdId_, uint256 amount_, bool swallow_)
        external
    {
        vault = vault_;
        attack = attack_;
        holdId = holdId_;
        amount = amount_;
        swallow = swallow_;
        didReenter = false;
        lastRevert = "";
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        bool ok = super.transfer(to, value);
        _reenter();
        return ok;
    }

    function _reenter() private {
        Attack a = attack;
        if (a == Attack.None || vault == address(0)) return;

        // One shot. Without this the hook would recurse through its own nested
        // transfer and the test would be measuring stack depth, not the guard.
        attack = Attack.None;
        didReenter = true;

        bytes memory payload;
        if (a == Attack.Capture) {
            payload = abi.encodeWithSelector(IPreAuthVault.capture.selector, holdId, amount);
        } else if (a == Attack.CaptureAndClose) {
            payload = abi.encodeWithSelector(IPreAuthVault.captureAndClose.selector, holdId, amount);
        } else if (a == Attack.Void) {
            payload = abi.encodeWithSelector(IPreAuthVault.void.selector, holdId);
        } else if (a == Attack.Reclaim) {
            payload = abi.encodeWithSelector(IPreAuthVault.reclaim.selector, holdId);
        } else {
            payload = abi.encodeWithSelector(
                IPreAuthVault.increaseAuthorization.selector, holdId, amount
            );
        }

        (bool success, bytes memory ret) = vault.call(payload);
        if (success) return;

        lastRevert = ret;
        if (!swallow) {
            // Bubble the vault's own revert verbatim, so the test asserts the
            // guard's error rather than a wrapper invented here.
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}
