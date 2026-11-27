// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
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

/*//////////////////////////////////////////////////////////////////////////////
                                  AUTHORIZE
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultAuthorizeTest is VaultFixture {
    function test_authorize_escrowsTheFundsAndOpensAnActiveHold() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = _defaultExpiry();

        vm.prank(payer);
        uint256 id = vault.authorize(merchant, _tusd8(200), expiry);

        assertEq(id, 1, "the first hold is id 1");
        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            0,
            expiry,
            IPreAuthVault.HoldState.Active,
            "a freshly authorized hold"
        );
        assertEq(
            token.balanceOf(payer),
            payerBefore - _tusd8(200),
            "authorize must move the payer's tUSD8 into escrow, not merely approve it"
        );
        assertEq(token.balanceOf(address(vault)), _tusd8(200), "the vault custodies the escrow");
        assertEq(token.balanceOf(merchant), 0, "authorize must not pay the merchant anything");
        assertEq(vault.remaining(id), _tusd8_128(200), "the whole amount is still capturable");
        assertEq(vault.nextHoldId(), 2, "nextHoldId advances after an authorize");
        _assertHeld(_tusd8(200), "after one authorize");
    }

    function test_authorize_emitsHoldAuthorizedWithTheCreditedAmount() public {
        uint64 expiry = _defaultExpiry();

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldAuthorized(1, payer, merchant, _tusd8_128(200), expiry);

        vm.prank(payer);
        vault.authorize(merchant, _tusd8(200), expiry);
    }

    function test_authorize_idsStartAtOneAndIncrementByOne() public {
        assertEq(_openHold(10), 1, "first id");
        assertEq(_openHold(10), 2, "second id");
        assertEq(_openHold(10), 3, "third id");
        assertEq(vault.nextHoldId(), 4, "nextHoldId is the id the next authorize will use");
    }

    function test_authorize_countsTheHoldInStats() public {
        _openHold(200);
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsOpened, 1, "one authorize opens exactly one hold");
        assertEq(s.totalAuthorized, _tusd8_128(200), "totalAuthorized counts the credited amount");
        assertEq(s.totalCaptured, 0, "authorize captures nothing");
        assertEq(s.totalReturned, 0, "authorize returns nothing");
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_authorize_zeroMerchant_reverts() public {
        vm.expectRevert(IPreAuthVault.ZeroAddress.selector);
        vm.prank(payer);
        vault.authorize(address(0), _tusd8(100), _defaultExpiry());
    }

    function test_authorize_merchantIsPayer_reverts() public {
        vm.expectRevert(IPreAuthVault.MerchantIsPayer.selector);
        vm.prank(payer);
        vault.authorize(payer, _tusd8(100), _defaultExpiry());
    }

    function test_authorize_zeroAmount_reverts() public {
        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vm.prank(payer);
        vault.authorize(merchant, 0, _defaultExpiry());
    }

    function test_authorize_expiryInThePast_reverts() public {
        uint64 expiry = uint64(block.timestamp) - 1;

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExpiryInPast.selector, expiry, uint64(block.timestamp)
            )
        );
        vm.prank(payer);
        vault.authorize(merchant, _tusd8(100), expiry);
    }

    /// @dev Boundary: an expiry of exactly "now" is useless, because a capture
    ///      must happen strictly before expiry. The contract rejects it.
    function test_authorize_expiryExactlyNow_reverts() public {
        uint64 expiry = uint64(block.timestamp);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.ExpiryInPast.selector, expiry, expiry));
        vm.prank(payer);
        vault.authorize(merchant, _tusd8(100), expiry);
    }

    function test_authorize_expiryZero_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExpiryInPast.selector, uint64(0), uint64(block.timestamp)
            )
        );
        vm.prank(payer);
        vault.authorize(merchant, _tusd8(100), 0);
    }

    /// @dev Boundary: the longest hold the vault will open must be openable.
    function test_authorize_expiryExactlyAtMaxHoldDuration_succeeds() public {
        uint64 expiry = uint64(block.timestamp) + vault.MAX_HOLD_DURATION();

        vm.prank(payer);
        uint256 id = vault.authorize(merchant, _tusd8(100), expiry);

        assertEq(
            vault.getHold(id).expiry, expiry, "an expiry exactly MAX_HOLD_DURATION out is allowed"
        );
    }

    /// @dev Boundary: one second past the maximum is not.
    function test_authorize_expiryOneSecondBeyondMaxHoldDuration_reverts() public {
        uint64 maxExpiry = uint64(block.timestamp) + vault.MAX_HOLD_DURATION();
        uint64 expiry = maxExpiry + 1;

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.ExpiryTooFar.selector, expiry, maxExpiry)
        );
        vm.prank(payer);
        vault.authorize(merchant, _tusd8(100), expiry);
    }

    function test_authorize_expiryOneSecondFromNow_succeeds() public {
        uint64 expiry = uint64(block.timestamp) + 1;

        vm.prank(payer);
        uint256 id = vault.authorize(merchant, _tusd8(100), expiry);

        assertEq(vault.getHold(id).expiry, expiry, "the shortest possible hold is still a hold");
    }

    /// @dev The hold stores `uint128`, so an amount that would truncate has to
    ///      surface as a named error rather than a silent wrap.
    function test_authorize_amountAboveUint128_reverts() public {
        uint256 amount = uint256(type(uint128).max) + 1;
        _fund(whale, amount);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AmountTooLarge.selector, amount));
        vm.prank(whale);
        vault.authorize(merchant, amount, _defaultExpiry());
    }

    function test_authorize_amountExactlyUint128Max_succeeds() public {
        uint256 amount = uint256(type(uint128).max);
        _fund(whale, amount);

        vm.prank(whale);
        uint256 id = vault.authorize(merchant, amount, _defaultExpiry());

        assertEq(
            vault.getHold(id).amount, type(uint128).max, "uint128.max is representable, so allowed"
        );
        _assertSolvent("after a uint128.max hold");
    }

    function test_authorize_withoutApproval_reverts() public {
        address unapproved = makeAddr("unapproved");
        token.mint(unapproved, _tusd8(100));

        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(vault), 0, _tusd8(100)
            )
        );
        vm.prank(unapproved);
        vault.authorize(merchant, _tusd8(100), _defaultExpiry());
    }

    function test_authorize_withoutBalance_reverts() public {
        address broke = makeAddr("broke");
        vm.prank(broke);
        token.approve(address(vault), type(uint256).max);

        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientBalance.selector, broke, 0, _tusd8(100)
            )
        );
        vm.prank(broke);
        vault.authorize(merchant, _tusd8(100), _defaultExpiry());
    }

    function test_authorize_twoHoldsFromTheSamePayer_areIndependent() public {
        uint256 first = _openHold(100);
        uint256 second = _openHold(250);

        assertEq(vault.remaining(first), _tusd8_128(100), "the first hold is untouched");
        assertEq(vault.remaining(second), _tusd8_128(250), "the second hold is untouched");
        _assertHeld(_tusd8(350), "two live holds");

        _capture(merchant, first, 100);

        assertEq(vault.remaining(first), 0, "closing one hold empties only that hold");
        assertEq(vault.remaining(second), _tusd8_128(250), "the sibling hold is unaffected");
        _assertHeld(_tusd8(250), "one hold closed, one live");
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                           INCREASE AUTHORIZATION
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultIncreaseAuthorizationTest is VaultFixture {
    function test_increaseAuthorization_growsTheHoldAndEscrowsTheTopUp() public {
        uint256 id = _openHold(200);
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = vault.getHold(id).expiry;

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(50));

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(250),
            0,
            expiry,
            IPreAuthVault.HoldState.Active,
            "after a top-up"
        );
        assertEq(
            token.balanceOf(payer), payerBefore - _tusd8(50), "the top-up is pulled from the payer"
        );
        assertEq(vault.remaining(id), _tusd8_128(250), "the top-up is capturable");
        assertEq(
            vault.getHold(id).expiry, expiry, "a top-up must not quietly extend the hold's expiry"
        );
        _assertHeld(_tusd8(250), "after a top-up");
    }

    function test_increaseAuthorization_emitsAuthorizationIncreased() public {
        uint256 id = _openHold(200);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.AuthorizationIncreased(id, _tusd8_128(50), _tusd8_128(250));

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(50));
    }

    function test_increaseAuthorization_thenCapture_canTakeTheToppedUpTotal() public {
        uint256 id = _openHold(200);

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(50));

        _capture(merchant, id, 250);

        assertEq(
            token.balanceOf(merchant),
            _tusd8(250),
            "the merchant can capture the original amount plus the top-up"
        );
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "capturing the topped-up total closes the hold"
        );
        _assertHeld(0, "after capturing a topped-up hold in full");
    }

    function test_increaseAuthorization_afterAPartialCapture_addsToTheRemainder() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 80);

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(100));

        assertEq(
            vault.remaining(id),
            _tusd8_128(220),
            "remaining is amount + top-up - captured, i.e. 200 + 100 - 80"
        );
        assertEq(
            vault.getHold(id).captured,
            _tusd8_128(80),
            "a top-up must not rewrite what was captured"
        );
        _assertHeld(_tusd8(220), "after a top-up on a partially captured hold");
    }

    function test_increaseAuthorization_countsOnlyTowardsTotalAuthorized() public {
        uint256 id = _openHold(200);

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(50));

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsOpened, 1, "a top-up does not open a new hold");
        assertEq(s.totalAuthorized, _tusd8_128(250), "a top-up adds to totalAuthorized");
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_increaseAuthorization_zeroExtra_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vm.prank(payer);
        vault.increaseAuthorization(id, 0);
    }

    function test_increaseAuthorization_byAStranger_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotPayer.selector, id, stranger));
        vm.prank(stranger);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    /// @dev Only the payer tops up: a merchant that could inflate a hold could
    ///      inflate the amount it is allowed to capture.
    function test_increaseAuthorization_byTheMerchant_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotPayer.selector, id, merchant));
        vm.prank(merchant);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    function test_increaseAuthorization_onAnUnopenedHold_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, 42, IPreAuthVault.HoldState.None
            )
        );
        vm.prank(payer);
        vault.increaseAuthorization(42, _tusd8(10));
    }

    function test_increaseAuthorization_onACapturedHold_reverts() public {
        uint256 id = _capturedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    function test_increaseAuthorization_onAVoidedHold_reverts() public {
        uint256 id = _voidedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    function test_increaseAuthorization_onAReclaimedHold_reverts() public {
        uint256 id = _reclaimedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Reclaimed
            )
        );
        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    /// @dev Boundary: at `block.timestamp == expiry` the hold can only unwind to
    ///      the payer, so topping it up is pointless and rejected.
    function test_increaseAuthorization_atExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    function test_increaseAuthorization_afterExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) + 1 days);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    /// @dev Boundary: one second before expiry a top-up is still legitimate.
    function test_increaseAuthorization_oneSecondBeforeExpiry_succeeds() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) - 1);

        vm.prank(payer);
        vault.increaseAuthorization(id, _tusd8(10));

        assertEq(vault.remaining(id), _tusd8_128(210), "a top-up is legal right up to expiry");
    }

    /// @dev The sum is widened before the downcast so an oversized top-up reads
    ///      as {AmountTooLarge} rather than an arithmetic panic.
    function test_increaseAuthorization_pushingTheHoldPastUint128_reverts() public {
        uint256 id = _openHold(1_000);
        uint256 extra = uint256(type(uint128).max);
        _fund(payer, extra);
        uint256 expectedTotal = _tusd8(1_000) + extra;

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.AmountTooLarge.selector, expectedTotal)
        );
        vm.prank(payer);
        vault.increaseAuthorization(id, extra);
    }
}
