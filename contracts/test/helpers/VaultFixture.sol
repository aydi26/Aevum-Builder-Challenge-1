// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";
import {PreAuthVault} from "../../src/PreAuthVault.sol";
import {IPreAuthVault} from "../../src/interfaces/IPreAuthVault.sol";
import {MockTUSD8} from "../mocks/MockTUSD8.sol";

/// @title VaultFixture
/// @notice Shared deployment, named actors and assertion helpers for the
///         {PreAuthVault} unit suite.
///
/// @dev Three rules this fixture exists to enforce:
///
///      1. **Six decimals.** Every amount goes through {_tusd8}, so one tUSD8 is
///         `1e6` and never `1e18`. A suite that writes `1 ether` for a token
///         amount is wrong by a factor of 10^12 and still passes every assertion
///         it makes — which is the single most likely bug in this codebase, and
///         one of the reasons this suite exists.
///      2. **One source of truth for the clock.** `setUp` warps to a realistic,
///         non-zero timestamp. At `block.timestamp == 0` an expiry boundary test
///         cannot tell "in the past" apart from "unset", so every timing
///         assertion would be weaker than it looks.
///      3. **Terminal states are built, not hand-rolled.** `_capturedHold`,
///         `_voidedHold` and `_reclaimedHold` are the only way the suite reaches
///         a terminal state, so the `HoldNotActive` matrix cannot drift from the
///         state machine it is meant to pin down.
abstract contract VaultFixture is Test {
    /*//////////////////////////////////////////////////////////////
                               ENVIRONMENT
    //////////////////////////////////////////////////////////////*/

    MockTUSD8 internal token;
    PreAuthVault internal vault;

    /*//////////////////////////////////////////////////////////////
                                 ACTORS
    //////////////////////////////////////////////////////////////*/

    address internal payer = makeAddr("payer");
    address internal merchant = makeAddr("merchant");
    address internal agent = makeAddr("agent");
    /// @dev No relationship to any hold or mandate. The negative control.
    address internal stranger = makeAddr("stranger");
    /// @dev A third party who sweeps expired holds. Gains nothing but the gas bill.
    address internal keeper = makeAddr("keeper");
    /// @dev A second merchant, used to prove a mandate is scoped to one merchant.
    address internal rivalMerchant = makeAddr("rivalMerchant");
    /// @dev Funded past `type(uint128).max` only where the downcast is the subject.
    address internal whale = makeAddr("whale");

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/

    /// @dev The smallest amount tUSD8 can express: 0.000001 tUSD8.
    uint256 internal constant ONE_BASE_UNIT = 1;

    /// @dev Default distance from `block.timestamp` to a hold's expiry.
    uint64 internal constant HOLD_WINDOW = 7 days;

    /// @dev A deliberately non-zero, realistic starting clock.
    uint256 internal constant START_TIME = 1_764_000_000;

    /*//////////////////////////////////////////////////////////////
                                  SETUP
    //////////////////////////////////////////////////////////////*/

    function setUp() public virtual {
        vm.warp(START_TIME);

        token = new MockTUSD8();
        vault = new PreAuthVault(address(token));
        vm.label(address(token), "tUSD8");
        vm.label(address(vault), "PreAuthVault");

        _fund(payer, _tusd8(1_000_000));
        _fund(stranger, _tusd8(1_000));
        _fund(keeper, _tusd8(1_000));
    }

    /*//////////////////////////////////////////////////////////////
                              AMOUNT HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Whole tUSD8 to base units. tUSD8 has 6 decimals, not 18.
    function _tusd8(uint256 whole) internal pure returns (uint256) {
        return whole * 1e6;
    }

    /// @dev {_tusd8} in the width the vault stores. Same number, narrower type.
    function _tusd8_128(uint256 whole) internal pure returns (uint128) {
        return uint128(_tusd8(whole));
    }

    /*//////////////////////////////////////////////////////////////
                              ACTION HELPERS
    //////////////////////////////////////////////////////////////*/

    function _defaultExpiry() internal view returns (uint64) {
        return uint64(block.timestamp) + HOLD_WINDOW;
    }

    /// @dev Mint `amount` base units to `who` and let the vault pull all of it.
    function _fund(address who, uint256 amount) internal {
        token.mint(who, amount);
        vm.prank(who);
        token.approve(address(vault), type(uint256).max);
    }

    /// @dev Open a hold of `whole` tUSD8 from `payer` to `merchant`.
    function _openHold(uint256 whole) internal returns (uint256 id) {
        return _openHold(whole, _defaultExpiry());
    }

    function _openHold(uint256 whole, uint64 expiry) internal returns (uint256 id) {
        vm.prank(payer);
        id = vault.authorize(merchant, _tusd8(whole), expiry);
    }

    function _capture(address caller, uint256 id, uint256 whole) internal {
        vm.prank(caller);
        vault.capture(id, _tusd8(whole));
    }

    function _captureAndClose(address caller, uint256 id, uint256 whole) internal {
        vm.prank(caller);
        vault.captureAndClose(id, _tusd8(whole));
    }

    /// @dev Grant `agent` a mandate from `merchant`, in whole tUSD8 caps.
    function _grantMandate(uint256 perCaptureWhole, uint256 totalWhole)
        internal
        returns (uint64 expiry)
    {
        expiry = _defaultExpiry();
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(perCaptureWhole), _tusd8_128(totalWhole), expiry);
    }

    /*//////////////////////////////////////////////////////////////
                           TERMINAL STATE BUILDERS
    //////////////////////////////////////////////////////////////*/

    /// @dev A hold driven to `Captured` by a single exhausting {capture} — no
    ///      `captureAndClose` involved, which is itself the claim that an exact
    ///      capture closes the hold on its own.
    function _capturedHold(uint256 whole) internal returns (uint256 id) {
        id = _openHold(whole);
        _capture(merchant, id, whole);
    }

    /// @dev A hold driven to `Voided` by the merchant.
    function _voidedHold(uint256 whole) internal returns (uint256 id) {
        id = _openHold(whole);
        vm.prank(merchant);
        vault.void(id);
    }

    /// @dev A hold driven to `Reclaimed` by an unrelated keeper after expiry.
    ///      NOTE: this advances `block.timestamp` to the hold's expiry.
    function _reclaimedHold(uint256 whole) internal returns (uint256 id) {
        uint64 expiry = _defaultExpiry();
        id = _openHold(whole, expiry);
        vm.warp(expiry);
        vm.prank(keeper);
        vault.reclaim(id);
    }

    /*//////////////////////////////////////////////////////////////
                            ASSERTION HELPERS
    //////////////////////////////////////////////////////////////*/

    function _assertHold(
        uint256 id,
        address expectedPayer,
        address expectedMerchant,
        uint128 amount,
        uint128 captured,
        uint64 expiry,
        IPreAuthVault.HoldState state,
        string memory ctx
    ) internal view {
        IPreAuthVault.Hold memory hold = vault.getHold(id);
        assertEq(hold.payer, expectedPayer, string.concat("hold.payer: ", ctx));
        assertEq(hold.merchant, expectedMerchant, string.concat("hold.merchant: ", ctx));
        assertEq(hold.amount, amount, string.concat("hold.amount in base units: ", ctx));
        assertEq(hold.captured, captured, string.concat("hold.captured in base units: ", ctx));
        assertEq(hold.expiry, expiry, string.concat("hold.expiry: ", ctx));
        assertEq(uint8(hold.state), uint8(state), string.concat("hold.state: ", ctx));
        assertLe(hold.captured, hold.amount, string.concat("captured <= amount, always: ", ctx));
    }

    function _assertSolvent(string memory ctx) internal view {
        _assertSolvent(vault, IERC20(address(token)), ctx);
    }

    function _assertSolvent(PreAuthVault v, IERC20 t, string memory ctx) internal view {
        (uint256 balance, uint256 owed, bool healthy) = v.solvency();
        assertEq(
            balance,
            t.balanceOf(address(v)),
            string.concat("solvency() must report the live token balance: ", ctx)
        );
        assertEq(
            owed, v.totalHeld(), string.concat("solvency() must report totalHeld as owed: ", ctx)
        );
        assertGe(balance, owed, string.concat("balance must cover every live hold: ", ctx));
        assertTrue(healthy, string.concat("the vault must never owe more than it holds: ", ctx));
    }

    function _assertHeld(uint256 expected, string memory ctx) internal view {
        assertEq(vault.totalHeld(), expected, string.concat("totalHeld: ", ctx));
        _assertSolvent(ctx);
    }
}
