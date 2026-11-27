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

/*//////////////////////////////////////////////////////////////////////////////
                                   CAPTURE
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultCaptureTest is VaultFixture {
    function test_capture_theFullAmount_paysTheMerchantAndClosesTheHold() public {
        uint256 id = _openHold(200);
        uint64 expiry = vault.getHold(id).expiry;

        _capture(merchant, id, 200);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            _tusd8_128(200),
            expiry,
            IPreAuthVault.HoldState.Captured,
            "a hold exhausted by a single capture"
        );
        assertEq(token.balanceOf(merchant), _tusd8(200), "the merchant received the full amount");
        assertEq(token.balanceOf(address(vault)), 0, "the vault kept nothing");
        assertEq(vault.remaining(id), 0, "a terminal hold has nothing remaining");
        _assertHeld(0, "after a full capture");
    }

    /// @dev The claim in the brief: an exact capture is terminal on its own. No
    ///      `captureAndClose`, no second transaction, no waiting for expiry.
    function test_capture_exhaustingTheHold_becomesCapturedWithoutCaptureAndClose() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 120);

        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Active),
            "a partial capture leaves the hold active"
        );

        _capture(merchant, id, 80);

        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "the capture that exhausts the hold closes it by itself"
        );
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsCaptured, 1, "the hold is counted as captured exactly once");
        assertEq(s.totalReturned, 0, "nothing was returned: the merchant took all of it");
    }

    function test_capture_partialAmount_leavesTheHoldActive() public {
        uint256 id = _openHold(200);

        _capture(merchant, id, 75);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            _tusd8_128(75),
            vault.getHold(id).expiry,
            IPreAuthVault.HoldState.Active,
            "after a partial capture"
        );
        assertEq(token.balanceOf(merchant), _tusd8(75), "the merchant got exactly what it took");
        assertEq(vault.remaining(id), _tusd8_128(125), "the remainder stays capturable");
        _assertHeld(_tusd8(125), "after a partial capture");
    }

    function test_capture_twoPartialsThenCaptureAndClose_returnsTheRemainder() public {
        uint256 id = _openHold(200);
        uint256 payerBefore = token.balanceOf(payer);

        _capture(merchant, id, 50);
        _capture(merchant, id, 30);
        _captureAndClose(merchant, id, 20);

        assertEq(token.balanceOf(merchant), _tusd8(100), "the merchant captured 50 + 30 + 20");
        assertEq(
            token.balanceOf(payer),
            payerBefore + _tusd8(100),
            "every un-captured base unit went back to the payer"
        );
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "captureAndClose leaves the hold Captured"
        );
        _assertHeld(0, "after a three-step capture and close");
    }

    /// @dev Boundary: capturing exactly what is left is the common last slice.
    function test_capture_exactlyTheRemainingAmount_succeeds() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 140);

        uint128 left = vault.remaining(id);
        vm.prank(merchant);
        vault.capture(id, left);

        assertEq(token.balanceOf(merchant), _tusd8(200), "the two captures sum to the hold");
        assertEq(vault.remaining(id), 0, "nothing is left");
        _assertHeld(0, "after capturing exactly the remainder");
    }

    /// @dev Boundary: a capture is legal right up to, but not including, expiry.
    function test_capture_oneSecondBeforeExpiry_succeeds() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) - 1);

        _capture(merchant, id, 200);

        assertEq(
            token.balanceOf(merchant), _tusd8(200), "a capture at expiry - 1 second is still valid"
        );
    }

    function test_capture_ofTheSmallestUnit_succeeds() public {
        uint256 id = _openHold(200);

        vm.prank(merchant);
        vault.capture(id, ONE_BASE_UNIT);

        assertEq(
            token.balanceOf(merchant), ONE_BASE_UNIT, "a one-base-unit capture is representable"
        );
        assertEq(
            vault.remaining(id), _tusd8_128(200) - 1, "the remainder drops by exactly one base unit"
        );
    }

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    function test_capture_byTheMerchant_emitsHoldCapturedOpenAndNotAgent() public {
        uint256 id = _openHold(200);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, merchant, _tusd8_128(60), _tusd8_128(60), false, false
        );

        vm.prank(merchant);
        vault.capture(id, _tusd8(60));
    }

    function test_capture_byTheMerchant_exhausting_emitsHoldCapturedClosedAndNotAgent() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 60);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, merchant, _tusd8_128(140), _tusd8_128(200), false, true
        );

        vm.prank(merchant);
        vault.capture(id, _tusd8(140));
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_capture_zeroAmount_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vm.prank(merchant);
        vault.capture(id, 0);
    }

    function test_capture_onAnUnopenedHold_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, 42, IPreAuthVault.HoldState.None
            )
        );
        vm.prank(merchant);
        vault.capture(42, _tusd8(1));
    }

    function test_capture_onACapturedHold_reverts() public {
        uint256 id = _capturedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(merchant);
        vault.capture(id, _tusd8(1));
    }

    function test_capture_onAVoidedHold_reverts() public {
        uint256 id = _voidedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(merchant);
        vault.capture(id, _tusd8(1));
    }

    function test_capture_onAReclaimedHold_reverts() public {
        uint256 id = _reclaimedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Reclaimed
            )
        );
        vm.prank(merchant);
        vault.capture(id, _tusd8(1));
    }

    /// @dev Boundary, and the payer's whole guarantee: at `block.timestamp ==
    ///      expiry` the merchant can no longer take the money.
    function test_capture_atExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vm.prank(merchant);
        vault.capture(id, _tusd8(1));
    }

    function test_capture_afterExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) + 30 days);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vm.prank(merchant);
        vault.capture(id, _tusd8(1));
    }

    function test_capture_moreThanTheHold_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.CaptureExceedsRemaining.selector, id, _tusd8_128(201), _tusd8_128(200)
            )
        );
        vm.prank(merchant);
        vault.capture(id, _tusd8(201));
    }

    function test_capture_oneBaseUnitMoreThanTheRemainder_reverts() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 150);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.CaptureExceedsRemaining.selector,
                id,
                _tusd8_128(50) + 1,
                _tusd8_128(50)
            )
        );
        vm.prank(merchant);
        vault.capture(id, _tusd8(50) + ONE_BASE_UNIT);
    }

    function test_capture_byAStranger_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, stranger)
        );
        vm.prank(stranger);
        vault.capture(id, _tusd8(1));
    }

    /// @dev The payer escrowed the money but cannot pay themselves out of it:
    ///      the only non-merchant destination for a hold is a release.
    function test_capture_byThePayerOnTheirOwnHold_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, payer)
        );
        vm.prank(payer);
        vault.capture(id, _tusd8(1));
    }

    function test_capture_amountAboveUint128_reverts() public {
        uint256 id = _openHold(200);
        uint256 amount = uint256(type(uint128).max) + 1;

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AmountTooLarge.selector, amount));
        vm.prank(merchant);
        vault.capture(id, amount);
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                              CAPTURE AND CLOSE
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultCaptureAndCloseTest is VaultFixture {
    function test_captureAndClose_paysTheMerchantAndRefundsThePayerInOneTx() public {
        uint256 id = _openHold(200);
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = vault.getHold(id).expiry;

        _captureAndClose(merchant, id, 140);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            _tusd8_128(140),
            expiry,
            IPreAuthVault.HoldState.Captured,
            "after captureAndClose"
        );
        assertEq(token.balanceOf(merchant), _tusd8(140), "the merchant took 140 of the 200 held");
        assertEq(
            token.balanceOf(payer), payerBefore + _tusd8(60), "the payer got the other 60 back"
        );
        assertEq(token.balanceOf(address(vault)), 0, "the vault kept nothing");
        assertEq(vault.remaining(id), 0, "a closed hold has nothing remaining");
        _assertHeld(0, "after captureAndClose");
    }

    function test_captureAndClose_emitsHoldCapturedClosedThenHoldVoidedForTheRefund() public {
        uint256 id = _openHold(200);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, merchant, _tusd8_128(140), _tusd8_128(140), false, true
        );
        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldVoided(id, payer, _tusd8_128(60));

        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(140));
    }

    /// @dev Boundary: closing with exactly the remainder refunds nothing, so no
    ///      {HoldVoided} is emitted and `totalReturned` does not move.
    function test_captureAndClose_withExactlyTheRemainder_refundsNothing() public {
        uint256 id = _openHold(200);
        uint256 payerBefore = token.balanceOf(payer);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, merchant, _tusd8_128(200), _tusd8_128(200), false, true
        );

        _captureAndClose(merchant, id, 200);

        assertEq(token.balanceOf(payer), payerBefore, "there was nothing to refund");
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.totalReturned, 0, "an exact close returns nothing");
        assertEq(s.holdsCaptured, 1, "the hold is still counted as captured");
        _assertHeld(0, "after an exact captureAndClose");
    }

    function test_captureAndClose_afterPartialCaptures_refundsOnlyWhatIsLeft() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 90);
        uint256 payerBefore = token.balanceOf(payer);

        _captureAndClose(merchant, id, 10);

        assertEq(token.balanceOf(merchant), _tusd8(100), "90 + 10 captured");
        assertEq(token.balanceOf(payer), payerBefore + _tusd8(100), "the other 100 went home");
        assertEq(
            vault.getHold(id).captured, _tusd8_128(100), "captured is cumulative across both calls"
        );
    }

    function test_captureAndClose_ofTheSmallestUnit_returnsAlmostEverything() public {
        uint256 id = _openHold(200);
        uint256 payerBefore = token.balanceOf(payer);

        vm.prank(merchant);
        vault.captureAndClose(id, ONE_BASE_UNIT);

        assertEq(token.balanceOf(merchant), ONE_BASE_UNIT, "the merchant took one base unit");
        assertEq(
            token.balanceOf(payer),
            payerBefore + _tusd8(200) - ONE_BASE_UNIT,
            "the payer got everything bar the one base unit captured"
        );
        _assertHeld(0, "after a one-base-unit captureAndClose");
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_captureAndClose_zeroAmount_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vm.prank(merchant);
        vault.captureAndClose(id, 0);
    }

    function test_captureAndClose_onAnUnopenedHold_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, 42, IPreAuthVault.HoldState.None
            )
        );
        vm.prank(merchant);
        vault.captureAndClose(42, _tusd8(1));
    }

    function test_captureAndClose_onACapturedHold_reverts() public {
        uint256 id = _capturedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_onAVoidedHold_reverts() public {
        uint256 id = _voidedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_onAReclaimedHold_reverts() public {
        uint256 id = _reclaimedHold(100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Reclaimed
            )
        );
        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_atExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_moreThanTheRemainder_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.CaptureExceedsRemaining.selector,
                id,
                _tusd8_128(200) + 1,
                _tusd8_128(200)
            )
        );
        vm.prank(merchant);
        vault.captureAndClose(id, _tusd8(200) + ONE_BASE_UNIT);
    }

    function test_captureAndClose_byAStranger_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, stranger)
        );
        vm.prank(stranger);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_byThePayer_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, payer)
        );
        vm.prank(payer);
        vault.captureAndClose(id, _tusd8(1));
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                                     VOID
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultVoidTest is VaultFixture {
    function test_void_returnsTheWholeRemainderAndMakesThePayerWhole() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint256 id = _openHold(200);
        uint64 expiry = vault.getHold(id).expiry;

        vm.prank(merchant);
        vault.void(id);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            0,
            expiry,
            IPreAuthVault.HoldState.Voided,
            "after a void"
        );
        assertEq(
            token.balanceOf(payer), payerBefore, "a void with no captures makes the payer whole"
        );
        assertEq(token.balanceOf(merchant), 0, "a void pays the merchant nothing");
        assertEq(vault.remaining(id), 0, "a voided hold has nothing remaining");
        _assertHeld(0, "after a void");
    }

    function test_void_emitsHoldVoidedWithTheReturnedAmount() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 50);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldVoided(id, payer, _tusd8_128(150));

        vm.prank(merchant);
        vault.void(id);
    }

    function test_void_afterAPartialCapture_returnsOnlyTheRemainder() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint256 id = _openHold(200);
        _capture(merchant, id, 50);

        vm.prank(merchant);
        vault.void(id);

        assertEq(token.balanceOf(merchant), _tusd8(50), "the merchant keeps what it captured");
        assertEq(
            token.balanceOf(payer),
            payerBefore - _tusd8(50),
            "the payer is out exactly the captured amount and no more"
        );
        _assertHeld(0, "after a void following a partial capture");
    }

    /// @dev A void after expiry is allowed on purpose: the destination is the
    ///      payer either way, so there is nothing to protect against.
    function test_void_afterExpiry_isStillAllowedForTheMerchant() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) + 1 days);

        vm.prank(merchant);
        vault.void(id);

        assertEq(token.balanceOf(payer), payerBefore, "an expired hold can still be voided home");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Voided),
            "the hold records a void, not a reclaim"
        );
    }

    function test_void_countsOneVoidedHoldAndTheReturnedAmount() public {
        uint256 id = _openHold(200);
        _capture(merchant, id, 50);

        vm.prank(merchant);
        vault.void(id);

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsVoided, 1, "one void counts exactly one voided hold");
        assertEq(s.totalReturned, _tusd8_128(150), "totalReturned counts the refunded remainder");
        assertEq(s.totalCaptured, _tusd8_128(50), "the earlier capture is still counted");
        assertEq(s.holdsCaptured, 0, "a voided hold is not a captured hold");
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    /// @dev The payer cannot void. A payer who could cancel a live hold could
    ///      walk out of the hotel mid-stay, which is the thing an authorization
    ///      exists to prevent. The payer's escape hatch is expiry, not a void.
    function test_void_byThePayer_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotMerchant.selector, id, payer));
        vm.prank(payer);
        vault.void(id);
    }

    function test_void_byAStranger_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotMerchant.selector, id, stranger));
        vm.prank(stranger);
        vault.void(id);
    }

    /// @dev A mandate grants capture authority and nothing else. An agent key
    ///      that leaked must not be able to cancel its merchant's holds outright.
    function test_void_byAMandatedAgent_reverts() public {
        uint256 id = _openHold(200);
        _grantMandate(100, 200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotMerchant.selector, id, agent));
        vm.prank(agent);
        vault.void(id);
    }

    function test_void_onAnUnopenedHold_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, 42, IPreAuthVault.HoldState.None
            )
        );
        vm.prank(merchant);
        vault.void(42);
    }

    function test_void_twice_reverts() public {
        uint256 id = _voidedHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(merchant);
        vault.void(id);
    }

    function test_void_onAReclaimedHold_reverts() public {
        uint256 id = _reclaimedHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Reclaimed
            )
        );
        vm.prank(merchant);
        vault.void(id);
    }

    /// @dev Property. `PreAuthVault.void` carries a comment describing a void
    ///      with nothing left to return as "legitimate: the merchant captured the
    ///      full amount with `capture` and is tidying up". That state is in fact
    ///      unreachable: the capture that exhausts a hold sets it to `Captured`,
    ///      which is terminal, so the tidy-up void reverts. The `refund == 0`
    ///      branch inside `void` is dead code. Pinned here so the next person to
    ///      read that comment has a test telling them what really happens.
    function test_void_afterTheFullAmountWasCaptured_reverts() public {
        uint256 id = _capturedHold(200);

        assertEq(vault.remaining(id), 0, "a fully captured hold has nothing left to return");

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(merchant);
        vault.void(id);

        assertEq(vault.remaining(id), 0, "the failed void changed nothing");
        _assertHeld(0, "after a rejected tidy-up void");
    }

    function test_void_onACaptureAndClosedHold_reverts() public {
        uint256 id = _openHold(200);
        _captureAndClose(merchant, id, 140);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(merchant);
        vault.void(id);
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                                   RECLAIM
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultReclaimTest is VaultFixture {
    function test_reclaim_afterExpiry_returnsTheRemainderToThePayer() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) + 1);

        vm.prank(keeper);
        vault.reclaim(id);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            0,
            expiry,
            IPreAuthVault.HoldState.Reclaimed,
            "after a reclaim"
        );
        assertEq(
            token.balanceOf(payer), payerBefore, "an expired hold unwinds to the payer in full"
        );
        assertEq(vault.remaining(id), 0, "a reclaimed hold has nothing remaining");
        _assertHeld(0, "after a reclaim");
    }

    function test_reclaim_emitsHoldReclaimedNamingTheCaller() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldReclaimed(id, payer, keeper, _tusd8_128(200));

        vm.prank(keeper);
        vault.reclaim(id);
    }

    /// @dev The property that makes a permissionless release safe: the caller is
    ///      not a beneficiary. A keeper sweeping expired holds earns nothing but
    ///      the gas bill, which is exactly why it can be allowed to do it at all.
    function test_reclaim_byStranger_paysOnlyThePayer() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        _capture(merchant, id, 50);
        uint256 strangerBefore = token.balanceOf(stranger);
        uint256 merchantBefore = token.balanceOf(merchant);
        vm.warp(uint256(expiry) + 1);

        vm.prank(stranger);
        vault.reclaim(id);

        assertEq(
            token.balanceOf(stranger),
            strangerBefore,
            "a third-party reclaim must not pay the caller"
        );
        assertEq(
            token.balanceOf(merchant),
            merchantBefore,
            "a reclaim must not pay the merchant either, only the payer"
        );
        assertEq(
            token.balanceOf(payer),
            payerBefore - _tusd8(50),
            "the payer gets back everything the merchant did not capture"
        );
        _assertHeld(0, "after a third-party reclaim");
    }

    /// @dev Boundary: `block.timestamp == expiry` is the first instant a reclaim
    ///      is allowed, and the same instant a capture stops being allowed. The
    ///      two windows meet exactly, with no gap and no overlap.
    function test_reclaim_atExactlyExpiry_succeeds() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.prank(keeper);
        vault.reclaim(id);

        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Reclaimed),
            "a reclaim at exactly expiry is allowed"
        );
    }

    function test_reclaim_countsOneReclaimedHoldAndTheReturnedAmount() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(expiry);

        vm.prank(keeper);
        vault.reclaim(id);

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsReclaimed, 1, "one reclaim counts exactly one reclaimed hold");
        assertEq(s.holdsVoided, 0, "a reclaim is not a void");
        assertEq(s.totalReturned, _tusd8_128(200), "totalReturned counts the reclaimed remainder");
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_reclaim_beforeExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.HoldNotYetExpired.selector, id, expiry)
        );
        vm.prank(keeper);
        vault.reclaim(id);
    }

    /// @dev Boundary: one second before expiry the merchant's window is still
    ///      open, so no one may unwind the hold.
    function test_reclaim_oneSecondBeforeExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) - 1);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.HoldNotYetExpired.selector, id, expiry)
        );
        vm.prank(keeper);
        vault.reclaim(id);
    }

    /// @dev Not even the payer may jump the queue.
    function test_reclaim_byThePayerBeforeExpiry_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.HoldNotYetExpired.selector, id, expiry)
        );
        vm.prank(payer);
        vault.reclaim(id);
    }

    function test_reclaim_twice_reverts() public {
        uint256 id = _reclaimedHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Reclaimed
            )
        );
        vm.prank(keeper);
        vault.reclaim(id);
    }

    function test_reclaim_onAnUnopenedHold_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, 42, IPreAuthVault.HoldState.None
            )
        );
        vm.prank(keeper);
        vault.reclaim(42);
    }

    function test_reclaim_onACapturedHold_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        _capture(merchant, id, 200);
        vm.warp(uint256(expiry) + 1);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Captured
            )
        );
        vm.prank(keeper);
        vault.reclaim(id);
    }

    function test_reclaim_onAVoidedHold_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.prank(merchant);
        vault.void(id);
        vm.warp(uint256(expiry) + 1);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(keeper);
        vault.reclaim(id);
    }
}
