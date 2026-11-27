// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Vm} from "forge-std/Vm.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";
import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {MockFeeToken} from "./mocks/MockFeeToken.sol";
import {ReentrantToken} from "./mocks/ReentrantToken.sol";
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

    /// @dev Identity before timing. Someone who is not the payer is told that,
    ///      rather than being told about an expiry that was never their
    ///      business — even though both rules would refuse them.
    function test_increaseAuthorization_byAStrangerOnAnExpiredHold_reverts() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        vm.warp(uint256(expiry) + 1 days);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotPayer.selector, id, stranger));
        vm.prank(stranger);
        vault.increaseAuthorization(id, _tusd8(10));
    }

    /// @dev But a terminal hold is still reported as terminal first: there is
    ///      nothing to top up, whoever is asking.
    function test_increaseAuthorization_byAStrangerOnAVoidedHold_reverts() public {
        uint256 id = _voidedHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.HoldNotActive.selector, id, IPreAuthVault.HoldState.Voided
            )
        );
        vm.prank(stranger);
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

    /// @dev Identity before amount. An unauthorized caller asking for more than
    ///      the hold holds must be told it is not authorized, not handed a
    ///      reading of the remaining balance: the amount was never the reason
    ///      they were refused.
    function test_capture_byAStranger_askingForMoreThanTheHold_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, stranger)
        );
        vm.prank(stranger);
        vault.capture(id, _tusd8(5_000));
    }

    function test_capture_byThePayer_askingForMoreThanTheHold_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, payer)
        );
        vm.prank(payer);
        vault.capture(id, _tusd8(5_000));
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

    /// @dev The refund rides {RemainderReleased}, not {HoldVoided}: this hold
    ///      ends in `Captured`, so reusing the void event would make an
    ///      indexer's count of voids disagree with `stats().holdsVoided`.
    function test_captureAndClose_emitsHoldCapturedClosedThenRemainderReleased() public {
        uint256 id = _openHold(200);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, merchant, _tusd8_128(140), _tusd8_128(140), false, true
        );
        vm.expectEmit(address(vault));
        emit IPreAuthVault.RemainderReleased(id, payer, _tusd8_128(60));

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

    /// @dev `captureAndClose` is merchant-only, and the merchant test is
    ///      `msg.sender != hold.merchant` — so every non-merchant caller is
    ///      refused as {AgentMayNotClose}, mandate or no mandate. That makes
    ///      {NotAuthorizedToCapture} unreachable through this entrypoint: a
    ///      stranger on the close path is told the close rule, not the capture
    ///      rule. Worth knowing when writing the copy for it.
    function test_captureAndClose_byAStranger_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, stranger)
        );
        vm.prank(stranger);
        vault.captureAndClose(id, _tusd8(1));
    }

    function test_captureAndClose_byThePayer_reverts() public {
        uint256 id = _openHold(200);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, payer));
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

    /// @dev The property that lets `void` and `reclaim` transfer `refund`
    ///      unconditionally: an Active hold always has a positive remainder,
    ///      because the capture that exhausts a hold sets the terminal
    ///      `Captured` state. So a "tidy-up" void after a full capture is
    ///      unreachable — it reverts — and the zero-amount guard those two
    ///      functions used to carry was dead code. This test is what keeps it
    ///      dead: if the state machine ever let a zero-remainder hold stay
    ///      Active, this would be the test that stops passing.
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

/*//////////////////////////////////////////////////////////////////////////////
                              MANDATE LIFECYCLE
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultMandateTest is VaultFixture {
    function test_grantMandate_recordsTheCapsAndStartsUnspent() public {
        uint64 expiry = _defaultExpiry();

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);

        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertEq(m.perCaptureCap, _tusd8_128(50), "the per-capture cap is recorded");
        assertEq(m.totalCap, _tusd8_128(500), "the cumulative cap is recorded");
        assertEq(m.spent, 0, "a new mandate has spent nothing");
        assertEq(m.expiry, expiry, "the hard stop is recorded");
        assertFalse(m.revoked, "a new mandate is live");
        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(50),
            "headroom on a fresh mandate is the per-capture cap"
        );
    }

    function test_grantMandate_emitsMandateGranted() public {
        uint64 expiry = _defaultExpiry();

        vm.expectEmit(address(vault));
        emit IPreAuthVault.MandateGranted(merchant, agent, _tusd8_128(50), _tusd8_128(500), expiry);

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);
    }

    function test_grantMandate_isScopedToTheGrantingMerchant() public {
        _grantMandate(50, 500);

        IPreAuthVault.Mandate memory other = vault.getMandate(rivalMerchant, agent);
        assertEq(other.expiry, 0, "a grant by one merchant must not create one for another");
        assertEq(
            vault.mandateHeadroom(rivalMerchant, agent),
            0,
            "an agent has no headroom on a merchant that never mandated it"
        );
    }

    function test_grantMandate_withEqualCaps_succeeds() public {
        uint64 expiry = _defaultExpiry();

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(100), expiry);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(100),
            "perCaptureCap == totalCap is a single-shot mandate, and is legal"
        );
    }

    /// @dev Boundary: a mandate may run exactly as long as a hold may.
    function test_grantMandate_expiryExactlyAtMaxHoldDuration_succeeds() public {
        uint64 expiry = uint64(block.timestamp) + vault.MAX_HOLD_DURATION();

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);

        assertEq(vault.getMandate(merchant, agent).expiry, expiry, "the longest mandate is allowed");
    }

    /// @dev Re-granting is a fresh mandate, `spent` included.
    function test_grantMandate_reGranting_resetsSpentToZero() public {
        uint256 id = _openHold(500);
        uint64 expiry = _grantMandate(100, 200);
        _capture(agent, id, 100);

        assertEq(
            vault.getMandate(merchant, agent).spent,
            _tusd8_128(100),
            "the first capture is charged to the mandate"
        );

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(200), expiry);

        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertEq(m.spent, 0, "a re-grant resets spent to zero");
        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(100),
            "headroom after a re-grant is the full per-capture cap again"
        );
    }

    /// @dev A re-grant is also the way back from a revocation.
    function test_grantMandate_afterRevocation_revivesTheAgent() public {
        uint256 id = _openHold(500);
        uint64 expiry = _grantMandate(100, 200);

        vm.prank(merchant);
        vault.revokeMandate(agent);
        assertEq(vault.mandateHeadroom(merchant, agent), 0, "a revoked agent has no headroom");

        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(200), expiry);

        assertFalse(vault.getMandate(merchant, agent).revoked, "a re-grant clears the revocation");
        _capture(agent, id, 100);
        assertEq(token.balanceOf(merchant), _tusd8(100), "the re-mandated agent can capture again");
    }

    function test_revokeMandate_killsTheMandateAndReportsSpentAtRevocation() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 200);
        _capture(agent, id, 60);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.MandateRevoked(merchant, agent, _tusd8_128(60));

        vm.prank(merchant);
        vault.revokeMandate(agent);

        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertTrue(m.revoked, "the kill switch is recorded");
        assertEq(m.spent, _tusd8_128(60), "revocation preserves the spend record for a post-mortem");
        assertEq(m.totalCap, _tusd8_128(200), "revocation does not rewrite the caps");
        assertEq(vault.mandateHeadroom(merchant, agent), 0, "a revoked mandate has no headroom");
    }

    /// @dev Revocation is scoped: it must not disarm the merchant's other agents.
    function test_revokeMandate_leavesOtherAgentsAlone() public {
        address secondAgent = makeAddr("secondAgent");
        uint64 expiry = _defaultExpiry();
        _grantMandate(100, 200);
        vm.prank(merchant);
        vault.grantMandate(secondAgent, _tusd8_128(10), _tusd8_128(20), expiry);

        vm.prank(merchant);
        vault.revokeMandate(agent);

        assertFalse(
            vault.getMandate(merchant, secondAgent).revoked,
            "revoking one agent must not revoke another"
        );
        assertEq(
            vault.mandateHeadroom(merchant, secondAgent),
            _tusd8_128(10),
            "the other agent keeps its headroom"
        );
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_grantMandate_zeroAgent_reverts() public {
        vm.expectRevert(IPreAuthVault.ZeroAddress.selector);
        vm.prank(merchant);
        vault.grantMandate(address(0), _tusd8_128(50), _tusd8_128(500), _defaultExpiry());
    }

    function test_grantMandate_toItself_reverts() public {
        vm.expectRevert(IPreAuthVault.AgentIsMerchant.selector);
        vm.prank(merchant);
        vault.grantMandate(merchant, _tusd8_128(50), _tusd8_128(500), _defaultExpiry());
    }

    function test_grantMandate_zeroPerCaptureCap_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.InvalidMandateCaps.selector, uint128(0), _tusd8_128(500)
            )
        );
        vm.prank(merchant);
        vault.grantMandate(agent, 0, _tusd8_128(500), _defaultExpiry());
    }

    function test_grantMandate_zeroTotalCap_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.InvalidMandateCaps.selector, _tusd8_128(50), uint128(0)
            )
        );
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), 0, _defaultExpiry());
    }

    function test_grantMandate_bothCapsZero_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.InvalidMandateCaps.selector, uint128(0), uint128(0)
            )
        );
        vm.prank(merchant);
        vault.grantMandate(agent, 0, 0, _defaultExpiry());
    }

    /// @dev A per-capture cap above the total cap is incoherent: the smaller
    ///      number would silently govern and the merchant would believe the
    ///      larger one.
    function test_grantMandate_perCaptureCapAboveTotalCap_reverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.InvalidMandateCaps.selector, _tusd8_128(501), _tusd8_128(500)
            )
        );
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(501), _tusd8_128(500), _defaultExpiry());
    }

    function test_grantMandate_expiryInThePast_reverts() public {
        uint64 expiry = uint64(block.timestamp) - 1;

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExpiryInPast.selector, expiry, uint64(block.timestamp)
            )
        );
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);
    }

    function test_grantMandate_expiryExactlyNow_reverts() public {
        uint64 expiry = uint64(block.timestamp);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.ExpiryInPast.selector, expiry, expiry));
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);
    }

    function test_grantMandate_expiryOneSecondBeyondMaxHoldDuration_reverts() public {
        uint64 maxExpiry = uint64(block.timestamp) + vault.MAX_HOLD_DURATION();
        uint64 expiry = maxExpiry + 1;

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.ExpiryTooFar.selector, expiry, maxExpiry)
        );
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(50), _tusd8_128(500), expiry);
    }

    /// @dev A revocation that silently did nothing would be the worst possible
    ///      behaviour for a kill switch, so an unknown agent is an error.
    function test_revokeMandate_withoutAMandate_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NoMandate.selector, merchant, agent));
        vm.prank(merchant);
        vault.revokeMandate(agent);
    }

    function test_revokeMandate_byAMerchantThatNeverGrantedIt_reverts() public {
        _grantMandate(50, 500);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NoMandate.selector, rivalMerchant, agent)
        );
        vm.prank(rivalMerchant);
        vault.revokeMandate(agent);
    }

    function test_revokeMandate_twice_reverts() public {
        _grantMandate(50, 500);
        vm.prank(merchant);
        vault.revokeMandate(agent);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.MandateIsRevoked.selector, merchant, agent)
        );
        vm.prank(merchant);
        vault.revokeMandate(agent);
    }

    /*//////////////////////////////////////////////////////////////
                             MANDATE HEADROOM
    //////////////////////////////////////////////////////////////*/

    function test_mandateHeadroom_isZeroWithoutAMandate() public view {
        assertEq(
            vault.mandateHeadroom(merchant, agent),
            0,
            "an agent with no mandate may capture nothing"
        );
    }

    function test_mandateHeadroom_isZeroWhenRevoked() public {
        _grantMandate(50, 500);
        vm.prank(merchant);
        vault.revokeMandate(agent);

        assertEq(vault.mandateHeadroom(merchant, agent), 0, "revocation zeroes the headroom");
    }

    function test_mandateHeadroom_isZeroWhenExpired() public {
        uint64 expiry = _grantMandate(50, 500);
        vm.warp(expiry);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            0,
            "a mandate is dead from its expiry second onwards"
        );
    }

    function test_mandateHeadroom_isZeroWhenTheTotalCapIsExhausted() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 200);
        _capture(agent, id, 100);
        _capture(agent, id, 100);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            0,
            "an agent that spent its cumulative cap has no headroom left"
        );
    }

    function test_mandateHeadroom_isThePerCaptureCapWhileTheTotalIsAmple() public {
        _grantMandate(50, 500);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(50),
            "headroom is min(perCaptureCap, totalCap - spent) == perCaptureCap here"
        );
    }

    function test_mandateHeadroom_isTheRemainingTotalCapWhenThatIsSmaller() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 150);
        _capture(agent, id, 100);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(50),
            "headroom is min(perCaptureCap, totalCap - spent) == totalCap - spent here"
        );
    }

    /// @dev Boundary: the last second of a mandate's life still has headroom.
    function test_mandateHeadroom_oneSecondBeforeExpiry_isStillTheCap() public {
        uint64 expiry = _grantMandate(50, 500);
        vm.warp(uint256(expiry) - 1);

        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(50),
            "a mandate is live right up to its expiry"
        );
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                                AGENT CAPTURE
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultAgentCaptureTest is VaultFixture {
    function test_capture_byAMandatedAgent_paysTheMerchantAndNotTheAgent() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);

        _capture(agent, id, 100);

        assertEq(token.balanceOf(merchant), _tusd8(100), "an agent capture pays the merchant");
        assertEq(
            token.balanceOf(agent),
            0,
            "an agent can never be the destination: it moves money, it does not receive it"
        );
        assertEq(
            vault.getMandate(merchant, agent).spent,
            _tusd8_128(100),
            "the capture is charged against the mandate"
        );
        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(100),
            "200 of the 300 cumulative cap is still available, capped per-capture at 100"
        );
        _assertHeld(_tusd8(400), "after an agent capture");
    }

    function test_capture_byAnAgent_emitsHoldCapturedFlaggedAsAgentAndOpen() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, agent, _tusd8_128(100), _tusd8_128(100), true, false
        );

        vm.prank(agent);
        vault.capture(id, _tusd8(100));
    }

    /// @dev The fourth {HoldCaptured} flag combination — `isAgent` and `closed`
    ///      both true — is still reachable, but only the honest way: an agent
    ///      capturing the exact remainder closes the hold without discarding
    ///      anything. `captureAndClose` is barred to agents, so this is the path
    ///      an agent that should settle a hold in full has to take.
    function test_capture_byAnAgent_ofTheExactRemainder_closesTheHold() public {
        uint256 id = _openHold(500);
        _grantMandate(500, 500);
        _capture(agent, id, 200);
        uint256 payerBefore = token.balanceOf(payer);
        uint128 left = vault.remaining(id);

        vm.expectEmit(address(vault));
        emit IPreAuthVault.HoldCaptured(
            id, merchant, agent, _tusd8_128(300), _tusd8_128(500), true, true
        );

        vm.prank(agent);
        vault.capture(id, left);

        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "an agent capturing the exact remainder closes the hold"
        );
        assertEq(vault.remaining(id), 0, "nothing is left on a closed hold");
        assertEq(token.balanceOf(merchant), _tusd8(500), "the merchant received the whole hold");
        assertEq(
            token.balanceOf(payer),
            payerBefore,
            "settling in full discards nothing, so the payer gets no refund"
        );
        assertEq(
            vault.getMandate(merchant, agent).spent,
            _tusd8_128(500),
            "the full amount is charged against the mandate, unlike a close"
        );
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsCaptured, 1, "the hold is counted as captured exactly once");
        assertEq(s.totalReturned, 0, "nothing was returned: the merchant took all of it");
        _assertHeld(0, "after an agent settled a hold in full");
    }

    function test_capture_byAnAgent_countsSeparatelyInStats() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);

        _capture(merchant, id, 40);
        _capture(agent, id, 100);

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.totalCaptured, _tusd8_128(140), "totalCaptured counts both captures");
        assertEq(
            s.totalAgentCaptured,
            _tusd8_128(100),
            "totalAgentCaptured counts only the delegated one"
        );
    }

    /// @dev Boundary: a capture of exactly the per-capture cap is allowed.
    function test_capture_byAnAgent_ofExactlyThePerCaptureCap_succeeds() public {
        uint256 id = _openHold(500);
        _grantMandate(60, 300);

        _capture(agent, id, 60);

        assertEq(token.balanceOf(merchant), _tusd8(60), "a capture at the cap exactly is allowed");
        assertEq(
            vault.getMandate(merchant, agent).spent, _tusd8_128(60), "spent tracks the cap hit"
        );
    }

    /// @dev Boundary: cumulative captures may land exactly on the total cap.
    function test_capture_byAnAgent_landingExactlyOnTheTotalCap_succeeds() public {
        uint256 id = _openHold(500);
        _grantMandate(60, 100);

        _capture(agent, id, 60);
        _capture(agent, id, 40);

        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertEq(m.spent, _tusd8_128(100), "spent may equal totalCap exactly");
        assertEq(m.totalCap, _tusd8_128(100), "the cap itself is unchanged");
        assertEq(
            vault.mandateHeadroom(merchant, agent), 0, "an exhausted mandate reports no headroom"
        );
        assertEq(token.balanceOf(merchant), _tusd8(100), "the merchant received both slices");
    }

    /// @dev The cumulative cap is the whole point: one more base unit is refused.
    function test_capture_byAnAgent_oneBaseUnitPastTheTotalCap_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(60, 100);
        _capture(agent, id, 60);
        _capture(agent, id, 40);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsTotalCap.selector, _tusd8_128(100) + 1, _tusd8_128(100)
            )
        );
        vm.prank(agent);
        vault.capture(id, ONE_BASE_UNIT);
    }

    /// @dev A mandate spans holds, so the cap has to be cumulative across them.
    function test_capture_byAnAgent_countsSpendAcrossHolds() public {
        uint256 first = _openHold(100);
        uint256 second = _openHold(100);
        _grantMandate(80, 120);

        _capture(agent, first, 80);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsTotalCap.selector, _tusd8_128(160), _tusd8_128(120)
            )
        );
        vm.prank(agent);
        vault.capture(second, _tusd8(80));
    }

    /*//////////////////////////////////////////////////////////////
                                 REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_capture_byAnAgentWithoutAMandate_reverts() public {
        uint256 id = _openHold(500);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, agent)
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));
    }

    /// @dev A mandate from another merchant grants nothing here. This is the
    ///      "least privilege" claim: an agent can only move money from a hold its
    ///      own merchant owns.
    function test_capture_byAnAgentMandatedByADifferentMerchant_reverts() public {
        uint256 id = _openHold(500);
        vm.prank(rivalMerchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(300), _defaultExpiry());

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, agent)
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));
    }

    function test_capture_byARevokedAgent_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);
        vm.prank(merchant);
        vault.revokeMandate(agent);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.MandateIsRevoked.selector, merchant, agent)
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));
    }

    /// @dev The close bar sits in front of the mandate checks, so a revoked
    ///      agent on the close path is told it may not close rather than that it
    ///      was revoked. Both are refusals; this pins which one the UI will see.
    function test_captureAndClose_byARevokedAgent_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);
        vm.prank(merchant);
        vault.revokeMandate(agent);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, agent));
        vm.prank(agent);
        vault.captureAndClose(id, _tusd8(10));
    }

    /// @dev The kill switch is immediate: a capture that would have been legal a
    ///      second earlier is refused.
    function test_capture_byAnAgent_immediatelyAfterRevocation_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);
        _capture(agent, id, 10);

        vm.prank(merchant);
        vault.revokeMandate(agent);

        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.MandateIsRevoked.selector, merchant, agent)
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));
    }

    /// @dev Boundary: the mandate dies at `block.timestamp == expiry`, not after.
    ///      The hold outlives the mandate by weeks, so the mandate's own clock is
    ///      unambiguously the thing being tested.
    function test_capture_byAnAgent_atTheMandateExpiry_reverts() public {
        uint256 id = _openHold(500, uint64(block.timestamp) + 20 days);
        uint64 mandateExpiry = uint64(block.timestamp) + 1 days;
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(300), mandateExpiry);
        vm.warp(mandateExpiry);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.MandateHasExpired.selector, merchant, agent, mandateExpiry
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));
    }

    /// @dev A mandate that outlives nothing: the hold still has a day to run, so
    ///      the only thing stopping the agent is the mandate's own clock.
    function test_capture_byAnAgent_afterTheMandateExpiry_reverts() public {
        uint64 holdExpiry = uint64(block.timestamp) + 20 days;
        uint256 id = _openHold(500, holdExpiry);
        uint64 mandateExpiry = uint64(block.timestamp) + 1 days;
        vm.prank(merchant);
        vault.grantMandate(agent, _tusd8_128(100), _tusd8_128(300), mandateExpiry);

        vm.warp(uint256(mandateExpiry) + 1 hours);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.MandateHasExpired.selector, merchant, agent, mandateExpiry
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(10));

        // The merchant itself is unaffected by its agent's expired mandate.
        _capture(merchant, id, 10);
        assertEq(
            token.balanceOf(merchant),
            _tusd8(10),
            "an expired mandate restricts the agent, not the merchant"
        );
    }

    function test_capture_byAnAgent_abovethePerCaptureCap_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(60, 300);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsPerCaptureCap.selector, _tusd8_128(60) + 1, _tusd8_128(60)
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(60) + ONE_BASE_UNIT);
    }

    /// @dev The mandate is consumed before the remaining-amount check, so an
    ///      agent asking for more than both its cap and the hold is told about
    ///      its cap. The mandate is the agent's problem; the hold's balance is
    ///      the merchant's.
    function test_capture_byAnAgent_aboveBothItsCapAndTheRemainder_reportsTheCapFirst() public {
        uint256 id = _openHold(100);
        _grantMandate(60, 300);
        _capture(merchant, id, 80); // 20 tUSD8 left on the hold

        assertEq(vault.remaining(id), _tusd8_128(20), "the hold has less left than the cap");

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsPerCaptureCap.selector, _tusd8_128(90), _tusd8_128(60)
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(90));
    }

    /// @dev And within its cap but over the remainder, the agent does get
    ///      {CaptureExceedsRemaining} — the check still runs, it is just last.
    function test_capture_byAnAgent_withinItsCapButOverTheRemainder_reverts() public {
        uint256 id = _openHold(100);
        _grantMandate(60, 300);
        _capture(merchant, id, 80); // 20 tUSD8 left on the hold

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.CaptureExceedsRemaining.selector, id, _tusd8_128(50), _tusd8_128(20)
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(50));
    }

    function test_capture_byAnAgent_pastTheTotalCap_reverts() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 150);
        _capture(agent, id, 100);

        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsTotalCap.selector, _tusd8_128(200), _tusd8_128(150)
            )
        );
        vm.prank(agent);
        vault.capture(id, _tusd8(100));
    }

    /// @dev Caps bound the agent only. The merchant can take the rest itself.
    function test_capture_byTheMerchant_ignoresTheAgentCaps() public {
        uint256 id = _openHold(500);
        _grantMandate(10, 20);

        _capture(merchant, id, 500);

        assertEq(
            token.balanceOf(merchant),
            _tusd8(500),
            "the merchant's own authority is not limited by a mandate it issued"
        );
        assertEq(
            vault.getMandate(merchant, agent).spent,
            0,
            "a merchant capture must not be charged to the agent's budget"
        );
    }

    /// @dev The rule that makes the mandate's blast radius equal to `totalCap`
    ///      rather than "every live hold this merchant has". Closing a hold
    ///      discards the merchant's remaining authorization, and a mandate capped
    ///      at 1 tUSD8 per capture must not be able to destroy a 500 tUSD8
    ///      authorization with a one-unit capture. No money would have reached
    ///      the agent either way — which is exactly why this needs a test and not
    ///      just a balance check.
    function test_captureAndClose_byAnAgent_reverts() public {
        uint256 id = _openHold(500);
        uint256 payerBefore = token.balanceOf(payer);
        // Caps of 1 and 2 tUSD8: comfortably above the amount being attempted,
        // so the refusal is about closing and nothing else.
        _grantMandate(1, 2);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, agent));
        vm.prank(agent);
        vault.captureAndClose(id, ONE_BASE_UNIT);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(500),
            0,
            vault.getHold(id).expiry,
            IPreAuthVault.HoldState.Active,
            "a refused close must leave the hold untouched"
        );
        assertEq(
            vault.remaining(id),
            _tusd8_128(500),
            "the merchant's authorization survives its agent's attempt to close it"
        );
        assertEq(token.balanceOf(merchant), 0, "nothing was captured");
        assertEq(token.balanceOf(payer), payerBefore, "nothing was released to the payer");
        _assertHeld(_tusd8(500), "after a refused agent close");
    }

    /// @dev Ordering, and easy to regress: the close bar has to fire before the
    ///      mandate is charged, or a refused close would still burn the agent's
    ///      budget. The amount here is inside both caps, so only the ordering
    ///      can keep `spent` at zero.
    function test_captureAndClose_byAnAgent_doesNotConsumeTheMandateCaps() public {
        uint256 id = _openHold(500);
        _grantMandate(100, 300);

        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, agent));
        vm.prank(agent);
        vault.captureAndClose(id, _tusd8(50));

        IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
        assertEq(m.spent, 0, "a refused close must not be charged against the mandate");
        assertEq(
            vault.mandateHeadroom(merchant, agent),
            _tusd8_128(100),
            "the agent's headroom is untouched by its refused close"
        );
        assertEq(vault.stats().totalAgentCaptured, 0, "a refused close captured nothing for anyone");

        // And the budget is still there to be spent the legitimate way.
        _capture(agent, id, 100);
        assertEq(
            vault.getMandate(merchant, agent).spent,
            _tusd8_128(100),
            "the first charge against the mandate is the capture, not the refused close"
        );
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                      ACCOUNTING: totalHeld, solvency, stats
//////////////////////////////////////////////////////////////////////////////*/

contract PreAuthVaultAccountingTest is VaultFixture {
    function test_totalHeld_andSolvency_trackEveryOperation() public {
        _assertHeld(0, "nothing opened yet");

        uint64 expiry = _defaultExpiry();
        uint256 first = _openHold(100, expiry);
        _assertHeld(_tusd8(100), "one hold open");

        uint256 second = _openHold(200, expiry);
        _assertHeld(_tusd8(300), "two holds open");

        vm.prank(payer);
        vault.increaseAuthorization(first, _tusd8(50));
        _assertHeld(_tusd8(350), "after a top-up");

        _capture(merchant, first, 40);
        _assertHeld(_tusd8(310), "after a partial capture");

        _captureAndClose(merchant, first, 10);
        _assertHeld(_tusd8(200), "after closing the first hold");

        uint256 third = _openHold(300, expiry);
        _assertHeld(_tusd8(500), "after opening a third hold");

        vm.prank(merchant);
        vault.void(second);
        _assertHeld(_tusd8(300), "after voiding the second hold");

        vm.warp(expiry);
        vm.prank(keeper);
        vault.reclaim(third);
        _assertHeld(0, "after reclaiming the last hold");

        assertEq(token.balanceOf(address(vault)), 0, "an idle vault holds no tokens at all");
    }

    /// @dev Invariant 5 from the spec, on a single hold: everything paid out of a
    ///      hold sums to exactly what went in. Nothing is created or lost.
    function test_everyBaseUnitAuthorizedIsEitherCapturedOrReturned() public {
        uint256 payerBefore = token.balanceOf(payer);
        uint64 expiry = _defaultExpiry();

        uint256 captured = _openHold(100, expiry);
        _capture(merchant, captured, 100);

        uint256 closed = _openHold(200, expiry);
        _captureAndClose(merchant, closed, 120);

        uint256 voided = _openHold(300, expiry);
        _capture(merchant, voided, 30);
        vm.prank(merchant);
        vault.void(voided);

        uint256 reclaimed = _openHold(400, expiry);
        vm.warp(expiry);
        vm.prank(keeper);
        vault.reclaim(reclaimed);

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.totalAuthorized, _tusd8_128(1_000), "100 + 200 + 300 + 400 authorized");
        assertEq(
            uint256(s.totalCaptured) + uint256(s.totalReturned),
            s.totalAuthorized,
            "every authorized base unit was either captured or returned"
        );
        assertEq(
            token.balanceOf(merchant),
            s.totalCaptured,
            "the merchant's balance is exactly what the stats say it captured"
        );
        assertEq(
            token.balanceOf(payer),
            payerBefore - s.totalCaptured,
            "the payer is out exactly what the merchant took"
        );
        _assertHeld(0, "every hold settled");
    }

    function test_stats_countEachEventExactlyOnce() public {
        uint64 expiry = _defaultExpiry();

        uint256 first = _openHold(100, expiry);
        uint256 second = _openHold(200, expiry);

        vm.prank(payer);
        vault.increaseAuthorization(first, _tusd8(50));

        _capture(merchant, first, 40);
        _captureAndClose(merchant, first, 10);

        uint256 third = _openHold(300, expiry);

        vm.prank(merchant);
        vault.void(second);

        _grantMandate(100, 100);
        _capture(agent, third, 60);

        vm.warp(expiry);
        vm.prank(keeper);
        vault.reclaim(third);

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsOpened, 3, "three authorize calls opened three holds");
        assertEq(s.holdsCaptured, 1, "only the first hold reached Captured");
        assertEq(s.holdsVoided, 1, "only the second hold was voided");
        assertEq(s.holdsReclaimed, 1, "only the third hold was reclaimed");
        assertEq(s.totalAuthorized, _tusd8_128(650), "100 + 200 + 50 top-up + 300");
        assertEq(s.totalCaptured, _tusd8_128(110), "40 + 10 by the merchant, 60 by the agent");
        assertEq(s.totalReturned, _tusd8_128(540), "100 closed + 200 voided + 240 reclaimed");
        assertEq(s.totalAgentCaptured, _tusd8_128(60), "only the agent's 60 was delegated");
        assertEq(
            uint256(s.totalCaptured) + uint256(s.totalReturned),
            s.totalAuthorized,
            "the counters balance: captured + returned == authorized"
        );
        _assertHeld(0, "every hold settled");
    }

    /// @dev The indexer-reconciliation property, pinned by counting real logs
    ///      rather than by a comment. `captureAndClose` ends in `Captured`, so
    ///      its refund must not ride {HoldVoided}: an indexer counting those
    ///      logs would then report one more void than `stats().holdsVoided`.
    ///      {RemainderReleased} carries it instead, and `totalReturned` is what
    ///      reconciles the released amount across all three paths.
    function test_stats_captureAndCloseCountsAsCapturedNotVoided() public {
        uint256 id = _openHold(200);

        vm.recordLogs();
        _captureAndClose(merchant, id, 140);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        (uint256 voided, uint256 released, uint256 reclaimed, uint128 amount) =
            _countReleaseLogs(logs);
        assertEq(voided, 0, "captureAndClose must not emit HoldVoided: the hold ends Captured");
        assertEq(released, 1, "captureAndClose emits exactly one RemainderReleased");
        assertEq(reclaimed, 0, "no reclaim happened");
        assertEq(amount, _tusd8_128(60), "RemainderReleased carries the refunded remainder");

        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.holdsCaptured, 1, "a closed hold counts as captured");
        assertEq(s.holdsVoided, 0, "holdsVoided counts holds in the Voided state");
        assertEq(s.totalReturned, _tusd8_128(60), "the refund is still counted in totalReturned");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "the hold's own state agrees with holdsCaptured"
        );
    }

    /// @dev The same reconciliation over all three release paths at once: one
    ///      log each, and the counters match the log counts exactly.
    function test_stats_eachReleasePathEmitsExactlyOneEventOfItsOwnKind() public {
        uint64 expiry = _defaultExpiry();
        uint256 closed = _openHold(200, expiry);
        uint256 voidedHold = _openHold(300, expiry);
        uint256 reclaimedHold = _openHold(400, expiry);

        vm.recordLogs();

        _captureAndClose(merchant, closed, 140);
        vm.prank(merchant);
        vault.void(voidedHold);
        vm.warp(expiry);
        vm.prank(keeper);
        vault.reclaim(reclaimedHold);

        (uint256 voided, uint256 released, uint256 reclaimed,) =
            _countReleaseLogs(vm.getRecordedLogs());
        IPreAuthVault.Stats memory s = vault.stats();

        assertEq(released, 1, "one RemainderReleased, from the close");
        assertEq(voided, 1, "one HoldVoided, from the void");
        assertEq(reclaimed, 1, "one HoldReclaimed, from the reclaim");
        assertEq(s.holdsVoided, voided, "HoldVoided logs reconcile with holdsVoided");
        assertEq(s.holdsReclaimed, reclaimed, "HoldReclaimed logs reconcile with holdsReclaimed");
        assertEq(s.holdsCaptured, 1, "the closed hold is the only captured one");
        assertEq(
            s.totalReturned,
            _tusd8_128(60) + _tusd8_128(300) + _tusd8_128(400),
            "totalReturned is the sum of all three releases"
        );
        _assertHeld(0, "every hold released");
    }

    /// @dev Counts the three release events by topic0 and returns the amount
    ///      carried by the last {RemainderReleased} seen.
    function _countReleaseLogs(Vm.Log[] memory logs)
        private
        pure
        returns (uint256 voided, uint256 released, uint256 reclaimed, uint128 releasedAmount)
    {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length == 0) continue;
            bytes32 topic = logs[i].topics[0];
            if (topic == IPreAuthVault.HoldVoided.selector) {
                voided++;
            } else if (topic == IPreAuthVault.RemainderReleased.selector) {
                released++;
                releasedAmount = abi.decode(logs[i].data, (uint128));
            } else if (topic == IPreAuthVault.HoldReclaimed.selector) {
                reclaimed++;
            }
        }
    }

    function test_solvency_reportsTheLiveBalanceAndTheObligation() public {
        _openHold(100);
        _openHold(250);

        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        assertEq(balance, _tusd8(350), "balance is the vault's token balance");
        assertEq(owed, _tusd8(350), "owed is the sum of every live hold's remainder");
        assertTrue(healthy, "a vault that holds what it owes is healthy");
    }

    /// @dev A donation can only ever make the vault over-collateralised. It must
    ///      not be creditable to any hold, and it must not break the invariant.
    function test_solvency_survivesAnUnsolicitedDonation() public {
        uint256 id = _openHold(100);

        vm.prank(stranger);
        assertTrue(token.transfer(address(vault), _tusd8(500)), "the donation transfer succeeded");

        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        assertEq(balance, _tusd8(600), "the donation shows up in the balance");
        assertEq(owed, _tusd8(100), "the donation is credited to no hold");
        assertTrue(healthy, "a surplus is not an insolvency");
        assertEq(vault.remaining(id), _tusd8_128(100), "the hold is unchanged by a donation");

        vm.prank(merchant);
        vault.void(id);
        assertEq(
            token.balanceOf(address(vault)),
            _tusd8(500),
            "voiding returns the hold's amount and leaves the donation stranded, not stolen"
        );
        _assertSolvent("after a donation and a void");
    }

    function test_remaining_isZeroInEveryTerminalState() public {
        assertEq(vault.remaining(_capturedHold(100)), 0, "a captured hold has nothing remaining");
        assertEq(vault.remaining(_voidedHold(100)), 0, "a voided hold has nothing remaining");
        assertEq(vault.remaining(_reclaimedHold(100)), 0, "a reclaimed hold has nothing remaining");
    }

    /// @dev `getHold` keeps the full record after settlement — the audit trail is
    ///      the point — while `remaining` reports the live obligation, which is 0.
    function test_getHold_keepsTheRecordAfterSettlement() public {
        uint64 expiry = _defaultExpiry();
        uint256 id = _openHold(200, expiry);
        _captureAndClose(merchant, id, 140);

        _assertHold(
            id,
            payer,
            merchant,
            _tusd8_128(200),
            _tusd8_128(140),
            expiry,
            IPreAuthVault.HoldState.Captured,
            "a settled hold keeps its history"
        );
    }

    function test_nextHoldId_doesNotAdvanceOnAFailedAuthorize() public {
        assertEq(vault.nextHoldId(), 1, "nothing opened yet");

        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vm.prank(payer);
        vault.authorize(merchant, 0, _defaultExpiry());

        assertEq(vault.nextHoldId(), 1, "a rejected authorize must not consume an id");
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                              FEE-ON-TRANSFER ASSET
//////////////////////////////////////////////////////////////////////////////*/

/// @dev tUSD8 is not fee-on-transfer. These tests exist to prove a property of
///      the vault rather than of the asset: a hold is credited with what the
///      vault *received*, so no token's arithmetic can put the vault's solvency
///      invariant into deficit.
contract PreAuthVaultFeeOnTransferTest is VaultFixture {
    /// @dev 1% burned on every transfer.
    uint256 internal constant FEE_BPS = 100;

    MockFeeToken internal feeToken;
    PreAuthVault internal feeVault;

    function setUp() public override {
        super.setUp();
        feeToken = new MockFeeToken(FEE_BPS);
        feeVault = new PreAuthVault(address(feeToken));
        vm.label(address(feeToken), "fUSD8");
        vm.label(address(feeVault), "FeeVault");

        feeToken.mint(payer, _tusd8(10_000));
        vm.prank(payer);
        feeToken.approve(address(feeVault), type(uint256).max);
    }

    function test_authorize_creditsTheAmountReceivedNotTheAmountRequested() public {
        uint256 payerBefore = feeToken.balanceOf(payer);

        vm.prank(payer);
        uint256 id = feeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());

        IPreAuthVault.Hold memory hold = feeVault.getHold(id);
        assertEq(
            hold.amount,
            _tusd8_128(990),
            "a 1% fee means the hold is credited with the 990 that arrived, not the 1000 asked for"
        );
        assertEq(
            feeToken.balanceOf(payer),
            payerBefore - _tusd8(1_000),
            "the payer still parted with the full 1000"
        );
        assertEq(
            feeToken.balanceOf(address(feeVault)),
            _tusd8(990),
            "the vault holds exactly what it credited"
        );
        assertEq(feeVault.totalHeld(), _tusd8(990), "totalHeld matches the credited amount");
        _assertSolvent(feeVault, IERC20(address(feeToken)), "after a fee-on-transfer authorize");
    }

    function test_authorize_emitsTheCreditedAmountNotTheRequestedOne() public {
        uint64 expiry = _defaultExpiry();

        vm.expectEmit(address(feeVault));
        emit IPreAuthVault.HoldAuthorized(1, payer, merchant, _tusd8_128(990), expiry);

        vm.prank(payer);
        feeVault.authorize(merchant, _tusd8(1_000), expiry);
    }

    function test_increaseAuthorization_creditsOnlyWhatArrived() public {
        vm.prank(payer);
        uint256 id = feeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());

        vm.expectEmit(address(feeVault));
        emit IPreAuthVault.AuthorizationIncreased(id, _tusd8_128(99), _tusd8_128(1_089));

        vm.prank(payer);
        feeVault.increaseAuthorization(id, _tusd8(100));

        assertEq(
            feeVault.getHold(id).amount,
            _tusd8_128(1_089),
            "990 credited plus 99 credited, not 1100 requested"
        );
        _assertSolvent(feeVault, IERC20(address(feeToken)), "after a fee-on-transfer top-up");
    }

    /// @dev The whole hold can still be captured, and the vault stays solvent:
    ///      the shortfall is borne by the payer at deposit time and by the
    ///      merchant at payout time, never by the vault's accounting.
    function test_capture_ofAFeeTokenHold_keepsTheVaultSolvent() public {
        vm.prank(payer);
        uint256 id = feeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());

        vm.prank(merchant);
        feeVault.capture(id, _tusd8(990));

        assertEq(
            feeToken.balanceOf(merchant),
            _tusd8(990) - (_tusd8(990) * FEE_BPS) / 10_000,
            "the merchant receives the captured amount less the token's own fee"
        );
        assertEq(feeToken.balanceOf(address(feeVault)), 0, "the vault paid out everything it held");
        assertEq(feeVault.totalHeld(), 0, "the vault owes nothing");
        _assertSolvent(feeVault, IERC20(address(feeToken)), "after a fee-on-transfer capture");
    }

    function test_void_ofAFeeTokenHold_keepsTheVaultSolvent() public {
        vm.prank(payer);
        uint256 id = feeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());
        uint256 payerBefore = feeToken.balanceOf(payer);

        vm.prank(merchant);
        feeVault.void(id);

        assertEq(
            feeToken.balanceOf(payer),
            payerBefore + _tusd8(990) - (_tusd8(990) * FEE_BPS) / 10_000,
            "the refund is also taxed by the token, and the payer eats that too"
        );
        assertEq(feeVault.totalHeld(), 0, "the vault owes nothing after the void");
        _assertSolvent(feeVault, IERC20(address(feeToken)), "after a fee-on-transfer void");
    }

    /// @dev A token that takes the entire transfer delivers nothing, so there is
    ///      no hold to open. Crediting a zero-amount hold would be worse than
    ///      refusing: the payer would have paid for an empty escrow.
    function test_authorize_whenTheTokenDeliversNothing_reverts() public {
        MockFeeToken allFee = new MockFeeToken(10_000);
        PreAuthVault allFeeVault = new PreAuthVault(address(allFee));
        allFee.mint(payer, _tusd8(1_000));
        vm.prank(payer);
        allFee.approve(address(allFeeVault), type(uint256).max);

        vm.expectRevert(IPreAuthVault.NoTokensReceived.selector);
        vm.prank(payer);
        allFeeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());

        assertEq(allFeeVault.nextHoldId(), 1, "no id was consumed");
        assertEq(allFeeVault.totalHeld(), 0, "nothing was credited");
    }

    /// @dev The same guard on the top-up path. A token that reports success while
    ///      moving nothing is simulated with `vm.mockCall`: {MockFeeToken}'s fee
    ///      is immutable, and the hold has to be opened by a token that does
    ///      deliver before the top-up can be attacked.
    function test_increaseAuthorization_whenTheTokenDeliversNothing_reverts() public {
        vm.prank(payer);
        uint256 id = feeVault.authorize(merchant, _tusd8(1_000), _defaultExpiry());

        vm.mockCall(
            address(feeToken),
            abi.encodeWithSelector(IERC20.transferFrom.selector),
            abi.encode(true)
        );

        vm.expectRevert(IPreAuthVault.NoTokensReceived.selector);
        vm.prank(payer);
        feeVault.increaseAuthorization(id, _tusd8(100));

        vm.clearMockedCalls();
        assertEq(
            feeVault.getHold(id).amount, _tusd8_128(990), "the rejected top-up changed nothing"
        );
        assertEq(feeVault.totalHeld(), _tusd8(990), "the rejected top-up credited nothing");
    }
}

/*//////////////////////////////////////////////////////////////////////////////
                                  REENTRANCY
//////////////////////////////////////////////////////////////////////////////*/

/// @dev The vault hands control to the token on every payout, so "the guard
///      protects us" is only worth something if something tried to break it.
///      {ReentrantToken} plays the part of the hold's `merchant` or `payer`, so
///      the nested call arrives from an address the vault *does* authorise. When
///      such a call still fails, the `nonReentrant` guard is the only thing that
///      can have stopped it.
contract PreAuthVaultReentrancyTest is VaultFixture {
    ReentrantToken internal hostile;
    PreAuthVault internal hostileVault;

    function setUp() public override {
        super.setUp();
        hostile = new ReentrantToken();
        hostileVault = new PreAuthVault(address(hostile));
        vm.label(address(hostile), "ReentrantToken");
        vm.label(address(hostileVault), "HostileVault");

        hostile.mint(payer, _tusd8(10_000));
        vm.prank(payer);
        hostile.approve(address(hostileVault), type(uint256).max);

        // The token also plays the part of a payer, so it needs its own funds.
        hostile.mint(address(hostile), _tusd8(10_000));
        hostile.selfApprove(address(hostileVault), type(uint256).max);
    }

    /// @dev Merchant == the token. The nested capture is authorised, inside the
    ///      remaining balance and before expiry: without the guard it would
    ///      succeed.
    function test_capture_cannotBeReenteredByTheMerchantToken_reverts() public {
        vm.prank(payer);
        uint256 id = hostileVault.authorize(address(hostile), _tusd8(100), _defaultExpiry());
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Capture, id, _tusd8(40), false);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(address(hostile));
        hostileVault.capture(id, _tusd8(50));
    }

    /// @dev Same shape, but the nested call tries to void the hold the outer
    ///      capture is still working on. Also authorised, also refused.
    function test_capture_cannotBeReenteredIntoVoid_reverts() public {
        vm.prank(payer);
        uint256 id = hostileVault.authorize(address(hostile), _tusd8(100), _defaultExpiry());
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Void, id, 0, false);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(address(hostile));
        hostileVault.capture(id, _tusd8(50));
    }

    function test_captureAndClose_cannotBeReentered_reverts() public {
        vm.prank(payer);
        uint256 id = hostileVault.authorize(address(hostile), _tusd8(100), _defaultExpiry());
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Capture, id, _tusd8(10), false);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(address(hostile));
        hostileVault.captureAndClose(id, _tusd8(50));
    }

    /// @dev The guard's error is the one recorded, which is the proof that the
    ///      guard — not an authority check, not the state machine — is what
    ///      rejected the nested call. The outer capture then settles exactly once.
    function test_capture_theNestedCallIsRejectedByTheGuardAndTheOuterCaptureStillSettles() public {
        vm.prank(payer);
        uint256 id = hostileVault.authorize(address(hostile), _tusd8(100), _defaultExpiry());
        uint256 tokenBefore = hostile.balanceOf(address(hostile));
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Capture, id, _tusd8(40), true);

        vm.prank(address(hostile));
        hostileVault.capture(id, _tusd8(50));

        assertTrue(hostile.didReenter(), "the callback must actually have fired");
        assertEq(
            hostile.lastRevert(),
            abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector),
            "the nested capture must be rejected by the reentrancy guard"
        );

        IPreAuthVault.Hold memory hold = hostileVault.getHold(id);
        assertEq(hold.captured, _tusd8_128(50), "the outer capture settled exactly once");
        assertEq(
            uint8(hold.state),
            uint8(IPreAuthVault.HoldState.Active),
            "50 of 100 leaves the hold active"
        );
        assertEq(
            hostile.balanceOf(address(hostile)) - tokenBefore,
            _tusd8(50),
            "the merchant was paid once, for the amount it asked for"
        );
        assertEq(hostileVault.totalHeld(), _tusd8(50), "the remainder is still owed");
        _assertSolvent(hostileVault, IERC20(address(hostile)), "after a blocked reentrancy");
    }

    /// @dev Payer == the token, so the refund hands it control mid-void.
    function test_void_cannotBeReenteredByThePayerToken_reverts() public {
        vm.prank(address(hostile));
        uint256 id = hostileVault.authorize(merchant, _tusd8(100), _defaultExpiry());
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Void, id, 0, false);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(merchant);
        hostileVault.void(id);
    }

    /// @dev The nested call here is `increaseAuthorization`, which the token is
    ///      the authorised caller for: it is the hold's payer. The guard refuses
    ///      it before the state machine ever gets a look.
    function test_void_cannotBeReenteredIntoIncreaseAuthorization_reverts() public {
        vm.prank(address(hostile));
        uint256 id = hostileVault.authorize(merchant, _tusd8(100), _defaultExpiry());
        hostile.arm(
            address(hostileVault),
            ReentrantToken.Attack.IncreaseAuthorization,
            id,
            _tusd8(10),
            false
        );

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(merchant);
        hostileVault.void(id);
    }

    function test_void_theNestedCallIsRejectedByTheGuardAndTheVoidStillSettles() public {
        vm.prank(address(hostile));
        uint256 id = hostileVault.authorize(merchant, _tusd8(100), _defaultExpiry());
        uint256 tokenBefore = hostile.balanceOf(address(hostile));
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Void, id, 0, true);

        vm.prank(merchant);
        hostileVault.void(id);

        assertTrue(hostile.didReenter(), "the callback must actually have fired");
        assertEq(
            hostile.lastRevert(),
            abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector),
            "the nested void must be rejected by the reentrancy guard"
        );
        assertEq(
            uint8(hostileVault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Voided),
            "the outer void completed"
        );
        assertEq(
            hostile.balanceOf(address(hostile)) - tokenBefore,
            _tusd8(100),
            "the refund was paid exactly once"
        );
        assertEq(hostileVault.totalHeld(), 0, "the vault owes nothing after the void");
        _assertSolvent(hostileVault, IERC20(address(hostile)), "after a blocked reentrancy on void");
    }

    /// @dev And the same for the permissionless release, which is the path a
    ///      keeper calls on arbitrary holds it did not create.
    function test_reclaim_cannotBeReentered_reverts() public {
        uint64 expiry = _defaultExpiry();
        vm.prank(address(hostile));
        uint256 id = hostileVault.authorize(merchant, _tusd8(100), expiry);
        hostile.arm(address(hostileVault), ReentrantToken.Attack.Reclaim, id, 0, false);
        vm.warp(expiry);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(keeper);
        hostileVault.reclaim(id);
    }
}
