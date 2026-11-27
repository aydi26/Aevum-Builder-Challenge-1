// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PreAuthVault} from "../src/PreAuthVault.sol";
import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {VaultFixture} from "./helpers/VaultFixture.sol";

/*//////////////////////////////////////////////////////////////////////////////
                                 DEPLOYMENT
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultDeploymentTest is VaultFixture {
    function test_constructor_pinsTheAssetAndStartsEmpty() public view {
        assertEq(vault.token(), address(token), "token() must report the escrowed asset");
        assertEq(address(vault.asset()), address(token), "asset must be the token given at deploy");
        assertEq(vault.nextHoldId(), 1, "ids start at 1 so a zeroed record means 'never existed'");
        assertEq(vault.totalHeld(), 0, "a fresh vault owes nothing");
        _assertSolvent("fresh deployment");
    }

    function test_constructor_zeroToken_reverts() public {
        vm.expectRevert(IPreAuthVault.ZeroAddress.selector);
        new PreAuthVault(address(0));
    }

    function test_maxHoldDuration_isThirtyDays() public view {
        assertEq(vault.maxHoldDuration(), 30 days, "the advertised maximum hold is 30 days");
        assertEq(
            vault.MAX_HOLD_DURATION(),
            vault.maxHoldDuration(),
            "the constant and the view must agree"
        );
    }

    /// @dev The 10^12 trap, asserted rather than assumed. If this ever reads 18,
    ///      every amount in this suite is wrong and nothing else here is evidence.
    function test_theAssetHasSixDecimals() public view {
        assertEq(token.decimals(), 6, "tUSD8 has 6 decimals, not 18");
        assertEq(_tusd8(1), 1_000_000, "one tUSD8 is 1e6 base units");
    }

    function test_stats_areZeroOnAFreshVault() public view {
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsOpened, 0, "holdsOpened on a fresh vault");
        assertEq(s.holdsCaptured, 0, "holdsCaptured on a fresh vault");
        assertEq(s.holdsVoided, 0, "holdsVoided on a fresh vault");
        assertEq(s.holdsReclaimed, 0, "holdsReclaimed on a fresh vault");
        assertEq(s.totalAuthorized, 0, "totalAuthorized on a fresh vault");
        assertEq(s.totalCaptured, 0, "totalCaptured on a fresh vault");
        assertEq(s.totalReturned, 0, "totalReturned on a fresh vault");
        assertEq(s.totalAgentCaptured, 0, "totalAgentCaptured on a fresh vault");
    }

    function test_getHold_forAnIdThatWasNeverOpened_isTheNoneRecord() public view {
        _assertHold(
            0, address(0), address(0), 0, 0, 0, IPreAuthVault.HoldState.None, "id 0 is never valid"
        );
        _assertHold(
            7, address(0), address(0), 0, 0, 0, IPreAuthVault.HoldState.None, "an unopened id"
        );
        assertEq(vault.remaining(7), 0, "an unopened hold has nothing remaining");
    }

    function test_getMandate_forAnUnknownPair_isZeroed() public view {
        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertEq(m.perCaptureCap, 0, "no mandate means no per-capture cap");
        assertEq(m.totalCap, 0, "no mandate means no total cap");
        assertEq(m.spent, 0, "no mandate means nothing spent");
        assertEq(m.expiry, 0, "expiry == 0 is the 'never granted' marker");
        assertFalse(m.revoked, "an ungranted mandate is not 'revoked'");
    }
}
