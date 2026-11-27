// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";

/// @title PreAuthVault — stateless fuzz suite
/// @notice Property tests over the arguments the spec says to fuzz: amounts,
///         capture sequences, mandate caps and the expiry boundary.
///
/// @dev Two conventions this file sticks to, both of them about not fooling
///      ourselves:
///
///      **`bound()`, not `vm.assume()`.** A `vm.assume` that rejects most inputs
///      turns a 256-run fuzz test into a handful of real executions and a lot of
///      green ticks. Every argument here is folded into its legal range instead,
///      so every run exercises the contract. `vm.assume` appears only where a
///      value needs to be *different* from another and no range can express it.
///
///      **tUSD8 has 6 decimals.** Amounts are written `1_000e6`, never
///      `1_000 ether`. Bounds are chosen around the real token: supply is roughly
///      3.2e6 whole tokens, so a few million base units per hold is realistic and
///      a `uint128` is never close to overflowing.
contract PreAuthVaultFuzzTest is Test {
    MockTUSD8 internal token;
    PreAuthVault internal vault;

    address internal payer = makeAddr("payer");
    address internal merchant = makeAddr("merchant");
    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");

    /// @dev Upper bound for a single hold. ~1e6 whole tUSD8, i.e. a third of the
    ///      live supply — generous but not absurd, and far below `uint128`.
    uint256 internal constant MAX_AMOUNT = 1_000_000e6;

    /// @dev Matches `PreAuthVault.MAX_HOLD_DURATION`.
    uint64 internal constant MAX_DURATION = 30 days;

    function setUp() public {
        // A realistic starting timestamp: Foundry's default of 1 would let an
        // off-by-a-lot in expiry arithmetic pass unnoticed.
        vm.warp(1_767_225_600); // 2026-01-01T00:00:00Z

        token = new MockTUSD8();
        vault = new PreAuthVault(address(token));
    }

    /*//////////////////////////////////////////////////////////////
                      AUTHORIZE → CAPTURE SEQUENCE
    //////////////////////////////////////////////////////////////*/

    /// @notice A hold survives an arbitrary sequence of partial captures with
    ///         invariants 1, 2 and 5 holding after every single one.
    /// @dev The capture sequence is supplied as eight bytes, each read as a
    ///      fraction `n/256` of whatever is still on the hold. That shape reaches
    ///      the interesting cases on its own: a 0 byte is a zero-amount capture
    ///      (which must revert), a 255 byte takes almost everything, and a run of
    ///      large bytes exhausts the hold and closes it — after which every
    ///      further capture must revert with {HoldNotActive}.
    function testFuzz_authorize_thenCaptureSequence(
        uint128 amount,
        uint64 duration,
        uint8[8] memory captures
    ) public {
        uint256 held = bound(uint256(amount), 1, MAX_AMOUNT);
        uint64 expiry = uint64(block.timestamp) + uint64(bound(uint256(duration), 1, MAX_DURATION));

        uint256 id = _openHold(payer, merchant, held, expiry);

        uint256 toMerchant;
        uint256 toPayer;

        for (uint256 i; i < captures.length; ++i) {
            IPreAuthVault.Hold memory hold = vault.getHold(id);
            bool active = hold.state == IPreAuthVault.HoldState.Active;
            uint256 left = active ? hold.amount - hold.captured : 0;

            // A fraction of the remainder, so the sequence walks the hold down
            // instead of immediately overshooting and reverting eight times.
            uint256 want = left == 0 ? 0 : (left * captures[i]) / 256;

            vm.prank(merchant);
            if (!active) {
                vm.expectRevert(
                    abi.encodeWithSelector(
                        IPreAuthVault.HoldNotActive.selector, id, uint8(hold.state)
                    )
                );
                vault.capture(id, want == 0 ? 1 : want);
            } else if (want == 0) {
                // An active hold always has a positive remainder, so a zero
                // request here is a zero request, not an exhausted hold.
                vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
                vault.capture(id, 0);
            } else {
                vault.capture(id, want);
                toMerchant += want;
            }

            _assertHoldIsSound(id, held, toMerchant, toPayer);
        }

        // Close the hold whichever way is still open, then assert invariant 5 at
        // its strongest: every base unit that went in came back out, to exactly
        // one of the two parties.
        IPreAuthVault.Hold memory finalHold = vault.getHold(id);
        if (finalHold.state == IPreAuthVault.HoldState.Active) {
            uint256 left = finalHold.amount - finalHold.captured;
            vm.prank(merchant);
            vault.void(id);
            toPayer += left;
        }

        assertEq(toMerchant + toPayer, held, "invariant 5: payouts != amount in");
        assertEq(token.balanceOf(merchant), toMerchant, "merchant received the wrong total");
        assertEq(token.balanceOf(payer), toPayer, "payer was not made whole");
        assertEq(token.balanceOf(address(vault)), 0, "vault kept something");
        assertEq(vault.totalHeld(), 0, "totalHeld not unwound");
        assertEq(vault.remaining(id), 0, "terminal hold still reports a remainder");
    }

    /*//////////////////////////////////////////////////////////////
                             MANDATE CAPS
    //////////////////////////////////////////////////////////////*/

    /// @notice An agent can never spend past either cap, for any caps at all.
    /// @dev Caps are bounded only by validity (`0 < perCaptureCap <= totalCap`),
    ///      so the degenerate shapes are in scope: `perCaptureCap == totalCap == 1`
    ///      (one single base unit, ever) and `perCaptureCap == totalCap` (one
    ///      capture and done). For each requested amount the test derives which
    ///      rule should stop it, asserts that exact error, and re-checks
    ///      `spent <= totalCap` afterwards either way.
    function testFuzz_mandateCapsAreNeverExceeded(
        uint128 perCapture,
        uint128 total,
        uint128[6] memory amounts
    ) public {
        uint128 totalCap = uint128(bound(uint256(total), 1, MAX_AMOUNT));
        uint128 perCaptureCap = uint128(bound(uint256(perCapture), 1, totalCap));

        uint64 expiry = uint64(block.timestamp) + 10 days;
        vm.prank(merchant);
        vault.grantMandate(agent, perCaptureCap, totalCap, expiry);

        // Fund the hold well above `totalCap` so the mandate, not the hold's
        // remainder, is what binds.
        uint256 held = uint256(totalCap) * 3;
        uint256 id = _openHold(payer, merchant, held, expiry);

        for (uint256 i; i < amounts.length; ++i) {
            IPreAuthVault.Mandate memory m = vault.getMandate(merchant, agent);
            uint128 spentBefore = m.spent;

            // Spread requests across the whole interesting range: below the
            // per-capture cap, exactly on it, and above it.
            uint256 raw = bound(uint256(amounts[i]), 1, uint256(perCaptureCap) * 2);
            // casting to 'uint128' is safe because `raw` is bounded above by
            // 2 * perCaptureCap, and perCaptureCap is itself bounded by
            // MAX_AMOUNT (1e12) — twelve orders of magnitude below uint128.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 want = uint128(raw);
            uint128 left = vault.remaining(id);

            // The branch order mirrors `_capture`'s own precedence: authority
            // before amount, so the mandate's two caps are checked before the
            // hold's remainder is even looked at. An unauthorised caller must
            // always be told they are unauthorised — if the remainder check came
            // first, an agent asking for too much would get
            // CaptureExceedsRemaining and learn nothing about its real limit.
            // Asserting the exact error, not just "it reverted", is what proves
            // which rule fired.
            vm.prank(agent);
            if (want > perCaptureCap) {
                vm.expectRevert(
                    abi.encodeWithSelector(
                        IPreAuthVault.ExceedsPerCaptureCap.selector, want, perCaptureCap
                    )
                );
                vault.capture(id, want);
            } else if (spentBefore + want > totalCap) {
                vm.expectRevert(
                    abi.encodeWithSelector(
                        IPreAuthVault.ExceedsTotalCap.selector, spentBefore + want, totalCap
                    )
                );
                vault.capture(id, want);
            } else if (want > left) {
                vm.expectRevert(
                    abi.encodeWithSelector(
                        IPreAuthVault.CaptureExceedsRemaining.selector, id, want, left
                    )
                );
                vault.capture(id, want);
            } else {
                vault.capture(id, want);
            }

            IPreAuthVault.Mandate memory after_ = vault.getMandate(merchant, agent);
            assertLe(after_.spent, totalCap, "invariant 6: spent exceeded totalCap");
            assertGe(after_.spent, spentBefore, "invariant 6: spent went backwards");
            assertLe(after_.spent - spentBefore, perCaptureCap, "a single capture exceeded its cap");
            // The agent is a signer, never a recipient.
            assertEq(token.balanceOf(agent), 0, "invariant 4: agent received funds");
        }

        // Whatever happened, the merchant got exactly what the mandate allowed and
        // the agent's own ceiling still holds.
        IPreAuthVault.Mandate memory end = vault.getMandate(merchant, agent);
        assertEq(token.balanceOf(merchant), end.spent, "merchant receipts != mandate spend");
        assertLe(end.spent, totalCap, "invariant 6: spent exceeded totalCap");
        assertLe(vault.mandateHeadroom(merchant, agent), perCaptureCap, "headroom above cap");
        assertLe(
            uint256(end.spent) + vault.mandateHeadroom(merchant, agent),
            totalCap,
            "headroom would breach totalCap"
        );
    }

    /// @notice Revocation is immediate and total, whatever the caps were.
    function testFuzz_revokedMandateCapturesNothing(uint128 perCapture, uint128 total) public {
        uint128 totalCap = uint128(bound(uint256(total), 1, MAX_AMOUNT));
        uint128 perCaptureCap = uint128(bound(uint256(perCapture), 1, totalCap));
        uint64 expiry = uint64(block.timestamp) + 10 days;

        vm.prank(merchant);
        vault.grantMandate(agent, perCaptureCap, totalCap, expiry);
        uint256 id = _openHold(payer, merchant, uint256(totalCap) * 2, expiry);

        vm.prank(merchant);
        vault.revokeMandate(agent);

        assertEq(vault.mandateHeadroom(merchant, agent), 0, "revoked mandate kept headroom");

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.MandateIsRevoked.selector, merchant, agent)
        );
        vault.capture(id, 1);

        // The merchant itself is unaffected — revoking an agent is not a freeze.
        vm.prank(merchant);
        vault.capture(id, 1);
        assertEq(token.balanceOf(merchant), 1, "merchant lost its own capture rights");
    }

    /// @notice A mandated agent may capture but may never close, for any caps and
    ///         any amount — including the amount that would be a perfectly legal
    ///         `capture`.
    /// @dev The rule exists because closing a hold destroys the merchant's
    ///      remaining authorization. An agent capped at one base unit per capture
    ///      could otherwise wipe out a 500 tUSD8 hold with a one-unit
    ///      `captureAndClose`: no money would reach the agent, so every balance
    ///      assertion in this suite would pass, and the merchant would still have
    ///      lost the hold. The blast radius of a leaked key would scale with the
    ///      merchant's open holds instead of with `totalCap`. Hence this test
    ///      asserts the *authority* outcome, which no amount of value accounting
    ///      can see.
    function testFuzz_agentMayCaptureButNeverClose(
        uint128 perCapture,
        uint128 total,
        uint128 amount
    ) public {
        uint128 totalCap = uint128(bound(uint256(total), 1, MAX_AMOUNT));
        uint128 perCaptureCap = uint128(bound(uint256(perCapture), 1, totalCap));
        uint64 expiry = uint64(block.timestamp) + 10 days;

        vm.prank(merchant);
        vault.grantMandate(agent, perCaptureCap, totalCap, expiry);

        uint256 held = uint256(totalCap) * 4;
        uint256 id = _openHold(payer, merchant, held, expiry);

        // An amount the agent is unambiguously allowed to *capture*.
        uint256 legal = bound(uint256(amount), 1, perCaptureCap);

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, agent));
        vault.captureAndClose(id, legal);

        // Nothing moved, and in particular the hold is still open with its full
        // authorization intact. That is the property being defended.
        assertEq(uint8(vault.getHold(id).state), uint8(IPreAuthVault.HoldState.Active));
        assertEq(vault.remaining(id), held, "the agent destroyed the authorization");
        assertEq(token.balanceOf(merchant), 0, "merchant was paid by a reverted call");
        assertEq(token.balanceOf(payer), 0, "payer was refunded by a reverted call");
        assertEq(vault.getMandate(merchant, agent).spent, 0, "a reverted close spent the mandate");

        // The same amount through `capture` is fine — the agent is capture-only,
        // not powerless.
        vm.prank(agent);
        vault.capture(id, legal);
        assertEq(token.balanceOf(merchant), legal, "agent capture did not pay the merchant");

        // And the merchant may still close it itself.
        vm.prank(merchant);
        vault.captureAndClose(id, 1);
        assertEq(uint8(vault.getHold(id).state), uint8(IPreAuthVault.HoldState.Captured));
        assertEq(token.balanceOf(address(vault)), 0, "vault kept something");
    }

    /*//////////////////////////////////////////////////////////////
                            EXPIRY BOUNDARY
    //////////////////////////////////////////////////////////////*/

    /// @notice `capture` and `reclaim` partition the timeline exactly at `expiry`:
    ///         capture works strictly before, reclaim works at or after, and there
    ///         is no instant where both or neither is possible.
    /// @dev Two identical holds are opened so the two operations can be tried at
    ///      the same `block.timestamp` without one consuming the other. The final
    ///      assertion is the point of the test: `captureWorked != reclaimWorked`.
    ///      An off-by-one in either direction — `<=` where `<` belongs — breaks it,
    ///      and the bound deliberately lands on `expiry - 1`, `expiry` and
    ///      `expiry + 1` often.
    function testFuzz_expiryBoundary(uint64 expiry, uint64 at) public {
        uint64 start = uint64(block.timestamp);
        uint64 expiryTs = start + uint64(bound(uint256(expiry), 2, MAX_DURATION));

        uint256 holdA = _openHold(payer, merchant, 1_000e6, expiryTs);
        uint256 holdB = _openHold(payer, merchant, 1_000e6, expiryTs);

        // Cluster the probe tightly around the boundary — two seconds either side
        // dominate, which is where every off-by-one lives.
        uint64 window = 2;
        uint64 lo = expiryTs - window > start ? expiryTs - window : start;
        uint64 probe = uint64(bound(uint256(at), lo, uint256(expiryTs) + window));
        vm.warp(probe);

        bool captureWorked;
        vm.prank(merchant);
        try vault.capture(holdA, 500e6) {
            captureWorked = true;
        } catch {}

        bool reclaimWorked;
        vm.prank(stranger);
        try vault.reclaim(holdB) {
            reclaimWorked = true;
        } catch {}

        if (probe < expiryTs) {
            assertTrue(captureWorked, "capture failed strictly before expiry");
            assertFalse(reclaimWorked, "reclaim succeeded before expiry");
        } else {
            assertFalse(captureWorked, "capture succeeded at or after expiry");
            assertTrue(reclaimWorked, "reclaim failed at or after expiry");
        }

        // The partition itself: exactly one of the two is reachable at any instant.
        assertTrue(captureWorked != reclaimWorked, "capture/reclaim windows overlap or leave a gap");

        // A reclaim pays the payer, never the caller who paid the gas.
        assertEq(token.balanceOf(stranger), 0, "invariant 4: reclaim caller was paid");
    }

    /// @notice `void` is the one release that works on both sides of expiry,
    ///         because its destination is the payer either way.
    function testFuzz_voidWorksOnBothSidesOfExpiry(uint64 at) public {
        uint64 start = uint64(block.timestamp);
        uint64 expiryTs = start + 5 days;
        uint256 id = _openHold(payer, merchant, 1_000e6, expiryTs);

        vm.warp(bound(uint256(at), start, uint256(expiryTs) + 30 days));

        vm.prank(merchant);
        vault.void(id);

        assertEq(token.balanceOf(payer), 1_000e6, "void did not return everything");
        assertEq(vault.totalHeld(), 0, "void left an obligation behind");
    }

    /*//////////////////////////////////////////////////////////////
                    VOID / RECLAIM RETURN EVERYTHING
    //////////////////////////////////////////////////////////////*/

    /// @notice Whatever was not captured comes back to the payer, down to the base
    ///         unit, whether the hold is released by the merchant or unwound after
    ///         expiry by a passing stranger.
    function testFuzz_voidAndReclaimAlwaysReturnEverythingUncaptured(
        uint128 amount,
        uint8 captureFrac,
        uint64 duration,
        bool viaReclaim
    ) public {
        uint256 held = bound(uint256(amount), 1, MAX_AMOUNT);
        uint64 expiry = uint64(block.timestamp) + uint64(bound(uint256(duration), 1, MAX_DURATION));
        uint256 id = _openHold(payer, merchant, held, expiry);

        // Bound rather than scale by 255/256, so "the merchant took everything"
        // is reachable and the closed-hold branch below is live code.
        uint256 taken = bound(uint256(captureFrac), 0, held);
        if (taken > 0) {
            vm.prank(merchant);
            vault.capture(id, taken);
        }

        uint256 expectedBack = held - taken;
        // A capture that happened to exhaust the hold closes it, and a closed hold
        // can be neither voided nor reclaimed — assert that instead.
        if (expectedBack == 0) {
            vm.prank(merchant);
            vm.expectRevert(
                abi.encodeWithSelector(
                    IPreAuthVault.HoldNotActive.selector,
                    id,
                    uint8(IPreAuthVault.HoldState.Captured)
                )
            );
            vault.void(id);
            assertEq(token.balanceOf(merchant), held, "merchant did not get the full amount");
            assertEq(token.balanceOf(address(vault)), 0, "vault kept something");
            return;
        }

        if (viaReclaim) {
            vm.warp(expiry);
            vm.prank(stranger); // permissionless, and pays the payer not the caller
            vault.reclaim(id);
            assertEq(
                uint8(vault.getHold(id).state),
                uint8(IPreAuthVault.HoldState.Reclaimed),
                "state should be Reclaimed"
            );
        } else {
            vm.prank(merchant);
            vault.void(id);
            assertEq(
                uint8(vault.getHold(id).state),
                uint8(IPreAuthVault.HoldState.Voided),
                "state should be Voided"
            );
        }

        assertEq(token.balanceOf(payer), expectedBack, "payer did not get the uncaptured remainder");
        assertEq(token.balanceOf(merchant), taken, "merchant total changed on release");
        assertEq(token.balanceOf(stranger), 0, "invariant 4: third party was paid");
        assertEq(token.balanceOf(address(vault)), 0, "vault kept something");
        assertEq(vault.totalHeld(), 0, "totalHeld not unwound");
        assertEq(vault.remaining(id), 0, "terminal hold still reports a remainder");
        assertEq(taken + expectedBack, held, "invariant 5: payouts != amount in");

        // Invariant 3: the second release attempt cannot move anything.
        IPreAuthVault.HoldState terminal = vault.getHold(id).state;
        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.HoldNotActive.selector, id, uint8(terminal))
        );
        vault.void(id);
        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.HoldNotActive.selector, id, uint8(terminal))
        );
        vault.reclaim(id);
    }

    /*//////////////////////////////////////////////////////////////
                         INCREMENTAL AUTHORIZATION
    //////////////////////////////////////////////////////////////*/

    /// @notice Top-ups accumulate exactly, are capturable, and respect the same
    ///         payer-only / active-only / unexpired-only rules as everything else.
    function testFuzz_increaseAuthorization(
        uint128 base,
        uint8[4] memory tops,
        uint64 duration,
        uint64 warpBy
    ) public {
        uint256 held = bound(uint256(base), 1, MAX_AMOUNT);
        uint64 expiry = uint64(block.timestamp) + uint64(bound(uint256(duration), 2, MAX_DURATION));
        uint256 id = _openHold(payer, merchant, held, expiry);

        uint256 total = held;
        for (uint256 i; i < tops.length; ++i) {
            uint256 extra = bound(uint256(tops[i]), 1, MAX_AMOUNT);

            token.mint(payer, extra);
            vm.startPrank(payer);
            token.approve(address(vault), extra);
            vault.increaseAuthorization(id, extra);
            vm.stopPrank();
            total += extra;

            IPreAuthVault.Hold memory hold = vault.getHold(id);
            assertEq(hold.amount, total, "amount did not accumulate");
            assertEq(hold.captured, 0, "top-up moved the capture counter");
            assertEq(vault.remaining(id), total, "remaining did not grow with the top-up");
            assertEq(vault.totalHeld(), total, "totalHeld did not grow with the top-up");
            assertEq(token.balanceOf(address(vault)), total, "escrow does not match the hold");
        }

        // Only the payer may top up.
        token.mint(stranger, 1e6);
        vm.startPrank(stranger);
        token.approve(address(vault), 1e6);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotPayer.selector, id, stranger));
        vault.increaseAuthorization(id, 1e6);
        vm.stopPrank();

        // A zero top-up is rejected rather than emitting a meaningless event.
        vm.prank(payer);
        vm.expectRevert(IPreAuthVault.ZeroAmount.selector);
        vault.increaseAuthorization(id, 0);

        // The whole topped-up amount — not just the original — is capturable, and
        // capturing it all closes the hold.
        vm.prank(merchant);
        vault.capture(id, total);
        assertEq(token.balanceOf(merchant), total, "could not capture the topped-up total");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "exhausted hold did not close"
        );
        assertEq(vault.totalHeld(), 0, "totalHeld not unwound");
        assertEq(token.balanceOf(address(vault)), 0, "vault kept something");

        // And a top-up after expiry is refused: the hold can only unwind now.
        uint64 expiry2 = uint64(block.timestamp) + 3 days;
        uint256 id2 = _openHold(payer, merchant, 1_000e6, expiry2);
        vm.warp(uint256(expiry2) + bound(uint256(warpBy), 0, 30 days));

        token.mint(payer, 1e6);
        vm.startPrank(payer);
        token.approve(address(vault), 1e6);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id2, expiry2));
        vault.increaseAuthorization(id2, 1e6);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
                        CAPTURE-AND-CLOSE / SOLVENCY
    //////////////////////////////////////////////////////////////*/

    /// @notice `captureAndClose` settles both legs in one transaction and leaves
    ///         nothing behind, for any split.
    function testFuzz_captureAndCloseSettlesBothLegs(uint128 amount, uint8 frac, uint64 duration)
        public
    {
        uint256 held = bound(uint256(amount), 2, MAX_AMOUNT);
        uint64 expiry = uint64(block.timestamp) + uint64(bound(uint256(duration), 1, MAX_DURATION));
        uint256 id = _openHold(payer, merchant, held, expiry);

        uint256 take = bound(uint256(frac), 1, held);

        vm.prank(merchant);
        vault.captureAndClose(id, take);

        assertEq(token.balanceOf(merchant), take, "merchant leg wrong");
        assertEq(token.balanceOf(payer), held - take, "payer leg wrong");
        assertEq(take + (held - take), held, "invariant 5: payouts != amount in");
        assertEq(token.balanceOf(address(vault)), 0, "vault kept something");
        assertEq(vault.totalHeld(), 0, "totalHeld not unwound");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "captureAndClose must close the hold"
        );

        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        assertEq(balance, 0, "balance should be zero");
        assertEq(owed, 0, "owed should be zero");
        assertTrue(healthy, "solvency broke");
    }

    /// @notice Concurrent holds never cross-contaminate: the vault stays solvent
    ///         and every hold keeps its own remainder, for any interleaving.
    function testFuzz_manyConcurrentHoldsStaySolvent(
        uint128[5] memory amounts,
        uint8[5] memory fracs,
        uint64 duration
    ) public {
        uint64 expiry = uint64(block.timestamp) + uint64(bound(uint256(duration), 1, MAX_DURATION));
        uint256[5] memory ids;
        uint256 owed;

        for (uint256 i; i < amounts.length; ++i) {
            uint256 held = bound(uint256(amounts[i]), 1, MAX_AMOUNT);
            ids[i] = _openHold(payer, merchant, held, expiry);
            owed += held;
            assertEq(vault.totalHeld(), owed, "totalHeld wrong after authorize");
            assertGe(token.balanceOf(address(vault)), owed, "invariant 2 broken after authorize");
        }

        for (uint256 i; i < ids.length; ++i) {
            uint128 left = vault.remaining(ids[i]);
            // casting to 'uint128' is safe because the product is divided by 256
            // and `fracs[i]` is a uint8, so the result is at most `left`.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 take = uint128((uint256(left) * fracs[i]) / 256);
            if (take == 0) continue;

            vm.prank(merchant);
            vault.capture(ids[i], take);
            owed -= take;

            assertEq(vault.totalHeld(), owed, "totalHeld wrong after capture");
            assertGe(token.balanceOf(address(vault)), owed, "invariant 2 broken after capture");
            assertEq(vault.remaining(ids[i]), left - take, "remaining wrong after capture");
        }

        // Other holds are untouched by one hold closing.
        for (uint256 i; i < ids.length; ++i) {
            IPreAuthVault.Hold memory hold = vault.getHold(ids[i]);
            assertLe(hold.captured, hold.amount, "invariant 1 broken");
        }
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Mint, approve and authorize in one step. Mints exactly what the hold
    ///      needs so that a payer balance left over at the end of a test would
    ///      itself be a signal.
    function _openHold(address from, address to, uint256 amount, uint64 expiry)
        internal
        returns (uint256 id)
    {
        token.mint(from, amount);
        vm.startPrank(from);
        token.approve(address(vault), amount);
        id = vault.authorize(to, amount, expiry);
        vm.stopPrank();
    }

    /// @dev Invariants 1, 2 and 5 for a single hold, checked mid-sequence.
    function _assertHoldIsSound(
        uint256 id,
        uint256 authorizedIn,
        uint256 paidMerchant,
        uint256 paidPayer
    ) internal view {
        IPreAuthVault.Hold memory hold = vault.getHold(id);

        // Invariant 1.
        assertLe(hold.captured, hold.amount, "invariant 1: captured > amount");

        // Invariant 2, recomputed from the hold rather than read from totalHeld.
        uint256 stillHeld =
            hold.state == IPreAuthVault.HoldState.Active ? hold.amount - hold.captured : 0;
        assertGe(
            token.balanceOf(address(vault)), stillHeld, "invariant 2: vault owes more than it holds"
        );
        assertEq(vault.totalHeld(), stillHeld, "totalHeld drifted");

        // Invariant 5.
        assertEq(
            paidMerchant + paidPayer + stillHeld, authorizedIn, "invariant 5: flow not conserved"
        );
        assertEq(token.balanceOf(merchant), paidMerchant, "merchant receipts drifted");
        assertEq(uint256(hold.captured), paidMerchant, "captured counter != merchant receipts");
    }
}
