// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {AevumConstants} from "../src/AevumConstants.sol";

/// @dev `AevumConstants.toUnits` is an internal library function, so it gets inlined
///      into whatever calls it. `vm.expectRevert` needs the revert to happen at a
///      deeper call depth than the cheatcode, which means we need a real external
///      call — hence this harness. Reuse it for any future library revert test.
contract AevumConstantsHarness {
    function toUnits(uint256 whole, uint256 cents) external pure returns (uint256) {
        return AevumConstants.toUnits(whole, cents);
    }
}

/// @dev Baseline test: locks in the chain facts the whole project assumes, so a
///      wrong-decimals regression fails in CI rather than on stage during the demo.
contract AevumConstantsTest is Test {
    AevumConstantsHarness internal harness;

    function setUp() public {
        harness = new AevumConstantsHarness();
    }

    function test_chainFactsArePinned() public pure {
        assertEq(AevumConstants.CHAIN_ID, 44005, "chain id");
        assertEq(AevumConstants.TUSD8_DECIMALS, 6, "tUSD8 is 6 decimals, not 18");
        assertEq(AevumConstants.TUSD8, 0x456569838f1d43009A91ebA4263147Afd7233483, "tUSD8 address");
        assertEq(AevumConstants.ONE_TUSD8, 1_000_000, "one tUSD8 in base units");
    }

    /// @dev The 10^12 trap, written down as an assertion.
    function test_oneTusd8IsNotOneEther() public pure {
        assertEq(AevumConstants.ONE_TUSD8 * 1e12, 1 ether, "1 tUSD8 scaled by 1e12 == 1 ether");
    }

    function test_toUnits() public pure {
        assertEq(AevumConstants.toUnits(12, 34), 12_340_000, "12.34 tUSD8");
        assertEq(AevumConstants.toUnits(0, 1), 10_000, "0.01 tUSD8");
        assertEq(AevumConstants.toUnits(0, 0), 0, "zero");
        assertEq(AevumConstants.toUnits(1, 99), 1_990_000, "1.99 tUSD8");
    }

    function test_toUnits_revertsOnBadCents() public {
        vm.expectRevert(abi.encodeWithSelector(AevumConstants.CentsOutOfRange.selector, 100));
        harness.toUnits(1, 100);
    }

    function testFuzz_toUnits_matchesDirectMath(uint128 whole, uint8 cents) public pure {
        cents = uint8(bound(cents, 0, 99));
        assertEq(
            AevumConstants.toUnits(whole, cents),
            uint256(whole) * 1_000_000 + uint256(cents) * 10_000
        );
    }

    function testFuzz_toUnits_revertsAboveNinetyNine(uint256 cents) public {
        cents = bound(cents, 100, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(AevumConstants.CentsOutOfRange.selector, cents));
        harness.toUnits(0, cents);
    }
}
