// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";
import {VaultHandler} from "./handlers/VaultHandler.sol";

/// @title PreAuthVault — stateful invariants
/// @notice The six invariants `docs/SPEC-PREAUTH.md` asks to be asserted "as
///         tests, not comments", checked after every call of a random,
///         handler-bounded action sequence.
///
/// @dev The fuzz target is {VaultHandler}, not the vault. Pointing the fuzzer at
///      `PreAuthVault` directly would produce a run that is ~100% reverts —
///      random callers hold no approvals, random ids do not exist and random
///      expiries fall outside the 30-day window — and a 100%-revert run proves
///      nothing at all. The handler bounds every argument into the legal range
///      and draws every caller from a fixed actor set, so calls land; it then
///      records what it *expected* each call to do, and
///      {invariant_handlerExpectationsHeld} fails if reality disagreed. That is
///      how `fail_on_revert = false` is kept honest.
///
///      Invariant 4 ("funds go only to the hold's payer or merchant") cannot be
///      checked by enumerating every other address, so it is proved structurally
///      from two sides: {invariant_noThirdPartyEverHoldsFunds} pins the stranger,
///      the agents, the vault's deployer and the handler itself at exactly zero
///      for the whole run, and {invariant_valueIsConserved} shows that payers
///      plus merchants plus the vault always add up to everything ever minted —
///      so there is no address left for value to have escaped to.
contract PreAuthVaultInvariantTest is StdInvariant, Test {
    MockTUSD8 internal token;
    PreAuthVault internal vault;
    VaultHandler internal handler;

    function setUp() public {
        // `block.timestamp` starts at 1 under Foundry, which makes every expiry
        // calculation hug zero and hides nothing useful. Start somewhere
        // realistic so the 30-day window and the warp action behave like they
        // will on Aevum.
        vm.warp(1_767_225_600); // 2026-01-01T00:00:00Z

        token = new MockTUSD8();
        vault = new PreAuthVault(address(token));
        // This contract deployed the vault, so `address(this)` is the "deployer's
        // address" invariant 4 names explicitly. The handler watches it.
        handler = new VaultHandler(vault, token, address(this));

        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: _actionSelectors()}));

        // Belt and braces: with a single targeted contract these are redundant,
        // but they make it impossible for a future edit to accidentally let the
        // fuzzer poke the token or the vault directly.
        excludeContract(address(token));
        excludeContract(address(vault));
    }

    /// @dev The handler's action surface. Restricting the selector set keeps the
    ///      fuzzer off the handler's view helpers and off anything inherited from
    ///      forge-std.
    function _actionSelectors() internal pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](12);
        selectors[0] = VaultHandler.authorize.selector;
        selectors[1] = VaultHandler.increaseAuthorization.selector;
        selectors[2] = VaultHandler.capture.selector;
        selectors[3] = VaultHandler.captureAndClose.selector;
        selectors[4] = VaultHandler.void.selector;
        selectors[5] = VaultHandler.reclaim.selector;
        selectors[6] = VaultHandler.grantMandate.selector;
        selectors[7] = VaultHandler.revokeMandate.selector;
        selectors[8] = VaultHandler.warp.selector;
        // Repeats are weights: Foundry picks uniformly from this array, so an
        // action listed twice gets roughly twice the call budget. Agent captures
        // and new holds are the two things a run can never have too many of —
        // holds because every other action needs one, agent captures because the
        // mandate caps are the headline safety control and walking `spent` up to
        // `totalCap` takes several captures against the same mandate.
        selectors[9] = VaultHandler.captureAsAgent.selector;
        selectors[10] = VaultHandler.captureAsAgent.selector;
        selectors[11] = VaultHandler.authorize.selector;
    }

    /*//////////////////////////////////////////////////////////////
                    INVARIANT 1 — captured <= amount
    //////////////////////////////////////////////////////////////*/

    /// @notice `captured <= amount` for every hold, always.
    function invariant_capturedNeverExceedsAmount() public view {
        uint256 n = handler.holdIdsLength();
        for (uint256 i; i < n; ++i) {
            IPreAuthVault.Hold memory hold = vault.getHold(handler.holdIdAt(i));
            assertLe(hold.captured, hold.amount, "captured exceeded amount");
        }
    }

    /// @notice Every `Active` hold has something left on it: `captured < amount`.
    /// @dev Stronger than invariant 1, and since commit edc932c the code depends
    ///      on it — `void` and `reclaim` transfer the remainder unconditionally,
    ///      having dropped their `if (refund > 0)` guards on the grounds that a
    ///      capture which exhausts a hold sets the terminal `Captured` state. If
    ///      that reasoning ever stops holding, this is the assertion that says so,
    ///      rather than a zero-value transfer quietly appearing in the logs.
    function invariant_activeHoldsAlwaysHaveARemainder() public view {
        uint256 n = handler.holdIdsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.holdIdAt(i);
            IPreAuthVault.Hold memory hold = vault.getHold(id);
            if (hold.state != IPreAuthVault.HoldState.Active) continue;
            assertLt(hold.captured, hold.amount, "an Active hold had nothing left on it");
            assertGt(vault.remaining(id), 0, "an Active hold reported a zero remainder");
        }
    }

    /*//////////////////////////////////////////////////////////////
          INVARIANT 2 — the vault never holds less than it owes
    //////////////////////////////////////////////////////////////*/

    /// @notice The vault's token balance is always at least the sum of
    ///         `amount - captured` over every `Active` hold.
    /// @dev The one that matters most: it is the difference between an escrow and
    ///      an IOU. The obligation is recomputed here by summing the holds
    ///      themselves rather than reading `totalHeld`, so a bug in the vault's
    ///      own running total cannot hide a shortfall behind matching books.
    function invariant_vaultNeverHoldsLessThanItOwes() public view {
        uint256 owed = _sumActiveRemainders();
        uint256 balance = token.balanceOf(address(vault));
        assertGe(balance, owed, "vault holds less than it owes to open holds");
    }

    /// @notice The vault's running `totalHeld` equals the independently summed
    ///         obligation.
    /// @dev Strictly stronger than the invariant above, and the one that catches a
    ///      missing or doubled `totalHeld` adjustment on a payout path. Kept
    ///      separate so a failure says which of the two properties broke.
    function invariant_totalHeldEqualsSumOfActiveRemainders() public view {
        assertEq(vault.totalHeld(), _sumActiveRemainders(), "totalHeld drifted from reality");
    }

    /// @notice The vault's own `solvency()` view, which the UI surfaces, agrees.
    function invariant_solvencyViewReportsHealthy() public view {
        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        assertTrue(healthy, "solvency() reported unhealthy");
        assertGe(balance, owed, "solvency() balance below owed");
    }

    /// @notice No token is ever stranded in the vault above what it owes beyond
    ///         what somebody actually sent it.
    /// @dev With a plain (non-fee) token the vault's balance should be exactly its
    ///      obligation — nothing accumulates. An inequality passing while equality
    ///      fails would mean a payout path forgot to transfer.
    function invariant_vaultBalanceIsExactlyWhatItOwes() public view {
        assertEq(
            token.balanceOf(address(vault)),
            _sumActiveRemainders(),
            "vault balance diverged from its obligation"
        );
    }

    /*//////////////////////////////////////////////////////////////
             INVARIANT 3 — terminal holds are frozen forever
    //////////////////////////////////////////////////////////////*/

    /// @notice Once a hold reaches `Captured`, `Voided` or `Reclaimed`, not one of
    ///         its fields ever changes again.
    /// @dev The handler freezes a copy of each hold the first time it is seen in a
    ///      terminal state; this compares every later block against that copy.
    function invariant_terminalHoldsAreImmutable() public view {
        uint256 n = handler.terminalIdsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.terminalIdAt(i);
            IPreAuthVault.Hold memory was = handler.terminalSnapshot(id);
            IPreAuthVault.Hold memory is_ = vault.getHold(id);

            assertEq(uint8(is_.state), uint8(was.state), "terminal hold changed state");
            assertEq(is_.payer, was.payer, "terminal hold changed payer");
            assertEq(is_.merchant, was.merchant, "terminal hold changed merchant");
            assertEq(is_.amount, was.amount, "terminal hold changed amount");
            assertEq(is_.captured, was.captured, "terminal hold changed captured");
            assertEq(is_.expiry, was.expiry, "terminal hold changed expiry");

            // A terminal hold owes nothing, by definition.
            assertEq(vault.remaining(id), 0, "terminal hold still reports a remainder");
        }
    }

    /*//////////////////////////////////////////////////////////////
       INVARIANT 4 — only the payer and the merchant are reachable
    //////////////////////////////////////////////////////////////*/

    /// @notice Nobody outside a hold's two parties ever ends up holding the token.
    /// @dev "Every other address" is not enumerable, so this pins the ones that
    ///      could plausibly receive something if the contract were wrong: the
    ///      vault's deployer (there is no admin path, so it must stay at zero),
    ///      the agents (a mandate moves money *to the merchant*, never to the
    ///      agent), the unrelated stranger (who also pays the gas for some
    ///      `reclaim` calls and must still get nothing), the handler, and the zero
    ///      address.
    function invariant_noThirdPartyEverHoldsFunds() public view {
        assertEq(token.balanceOf(address(this)), 0, "vault deployer received funds");
        assertEq(token.balanceOf(address(handler)), 0, "handler received funds");
        assertEq(token.balanceOf(handler.stranger()), 0, "stranger received funds");
        assertEq(token.balanceOf(address(0)), 0, "zero address received funds");

        uint256 agents = handler.agentCount();
        for (uint256 i; i < agents; ++i) {
            assertEq(token.balanceOf(handler.agentAt(i)), 0, "agent received funds");
        }
    }

    /// @notice Payers + merchants + vault always add up to everything ever minted.
    /// @dev The other half of invariant 4. The previous function says the named
    ///      third parties hold nothing; this one says there is no *unnamed* third
    ///      party either, because the accounted addresses already hold the entire
    ///      supply. Value cannot have escaped to an address nobody thought of.
    function invariant_valueIsConserved() public view {
        uint256 total = token.balanceOf(address(vault));

        uint256 payers = handler.payerCount();
        for (uint256 i; i < payers; ++i) {
            total += token.balanceOf(handler.payerAt(i));
        }
        uint256 merchants = handler.merchantCount();
        for (uint256 i; i < merchants; ++i) {
            total += token.balanceOf(handler.merchantAt(i));
        }

        assertEq(total, handler.totalMinted(), "value escaped the accounted addresses");
        assertEq(token.totalSupply(), handler.totalMinted(), "supply changed mid-run");
    }

    /*//////////////////////////////////////////////////////////////
          INVARIANT 5 — nothing is created and nothing is lost
    //////////////////////////////////////////////////////////////*/

    /// @notice For every hold, `paid to merchant + paid back to payer + still held
    ///         == everything the payer ever put in`.
    /// @dev Both sides are measured from `balanceOf` deltas by the handler, so this
    ///      compares real token flow against the vault's own `amount`/`captured`
    ///      counters instead of comparing the counters with themselves.
    function invariant_everyHoldPaysOutExactlyWhatWentIn() public view {
        uint256 n = handler.holdIdsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.holdIdAt(i);
            IPreAuthVault.Hold memory hold = vault.getHold(id);

            uint256 stillHeld =
                hold.state == IPreAuthVault.HoldState.Active ? hold.amount - hold.captured : 0;

            assertEq(
                handler.paidToMerchant(id) + handler.paidToPayer(id) + stillHeld,
                handler.authorizedIn(id),
                "hold payouts do not reconcile with what was put in"
            );
            // The credited amount is what the payer actually transferred.
            assertEq(handler.authorizedIn(id), hold.amount, "credited amount != amount paid in");
            // Measured merchant receipts equal the recorded capture counter.
            assertEq(
                handler.paidToMerchant(id), hold.captured, "merchant receipts != captured counter"
            );
        }
    }

    /// @notice Run-wide flow reconciles with the judge-facing `stats()` counters.
    /// @dev `stats()` is what a reviewer reads with a single `cast call`, so it had
    ///      better not be decorative.
    function invariant_statsReconcileWithMeasuredFlow() public view {
        IPreAuthVault.Stats memory s = vault.stats();
        assertEq(s.totalAuthorized, handler.ghostAuthorized(), "stats.totalAuthorized drifted");
        assertEq(s.totalCaptured, handler.ghostCapturedToMerchants(), "stats.totalCaptured drifted");
        assertEq(s.totalReturned, handler.ghostReturnedToPayers(), "stats.totalReturned drifted");
        assertEq(
            uint256(s.totalAuthorized),
            uint256(s.totalCaptured) + uint256(s.totalReturned) + vault.totalHeld(),
            "stats do not balance"
        );
    }

    /*//////////////////////////////////////////////////////////////
           INVARIANT 6 — mandate spend is monotonic and capped
    //////////////////////////////////////////////////////////////*/

    /// @notice `mandate.spent` never exceeds `totalCap`, and never decreases
    ///         within the life of a single grant.
    /// @dev Monotonicity is watermarked by the handler after every action (a
    ///      re-grant legitimately resets `spent`, so the watermark resets with
    ///      it); the cap is checked here directly as well. `mandateHeadroom` is
    ///      cross-checked because it is the number the UI puts next to the kill
    ///      switch — a headroom that over-reports the cap would be a safety
    ///      control that lies.
    function invariant_mandateSpendIsCappedAndMonotonic() public view {
        uint256 merchants = handler.merchantCount();
        uint256 agents = handler.agentCount();

        for (uint256 m; m < merchants; ++m) {
            address merchant = handler.merchantAt(m);
            for (uint256 a; a < agents; ++a) {
                address agent = handler.agentAt(a);
                IPreAuthVault.Mandate memory mandate = vault.getMandate(merchant, agent);

                assertLe(mandate.spent, mandate.totalCap, "mandate spent exceeded totalCap");
                assertEq(
                    mandate.spent, handler.lastSpent(merchant, agent), "mandate spent moved down"
                );

                uint128 headroom = vault.mandateHeadroom(merchant, agent);
                assertLe(headroom, mandate.perCaptureCap, "headroom above per-capture cap");
                assertLe(
                    uint256(mandate.spent) + headroom,
                    mandate.totalCap,
                    "headroom would breach totalCap"
                );
                if (mandate.revoked || (mandate.expiry != 0 && block.timestamp >= mandate.expiry)) {
                    assertEq(headroom, 0, "revoked or expired mandate still has headroom");
                }
            }
        }
    }

    /// @notice Everything every agent has ever captured, across every mandate and
    ///         every hold, is bounded by the sum of the caps those mandates were
    ///         granted.
    /// @dev The formal version of the submission's central safety claim: *a leaked
    ///      agent key's blast radius is exactly `totalCap`*. Per-mandate
    ///      `spent <= totalCap` is not the same statement — it says nothing about
    ///      an agent that reaches across several holds, or about an agent allowed
    ///      to destroy value it cannot receive. This one is run-wide and
    ///      value-based, and it was **false** before commit edc932c: an agent
    ///      could call `captureAndClose` and release a merchant's whole remaining
    ///      authorization with a one-unit capture, so the damage scaled with the
    ///      merchant's open holds rather than with any cap. Exactly the kind of
    ///      property worth having a fuzzer defend permanently.
    function invariant_agentBlastRadiusIsBoundedByTheGrantedCaps() public view {
        IPreAuthVault.Stats memory s = vault.stats();
        assertLe(
            uint256(s.totalAgentCaptured),
            handler.ghostMandateCapSum(),
            "agents captured more than every mandate ever granted allowed"
        );
        // Agent captures are a subset of all captures, by construction.
        assertLe(s.totalAgentCaptured, s.totalCaptured, "agent captures exceeded all captures");
    }

    /*//////////////////////////////////////////////////////////////
                      THE HANDLER'S OWN EXPECTATIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Every call the handler constructed to be legal succeeded, and every
    ///         call it constructed to be illegal reverted.
    /// @dev This is what stops `fail_on_revert = false` from turning the whole
    ///      suite into theatre. It also covers the per-call half of invariant 4:
    ///      the handler diffs every actor's balance around each action and records
    ///      a violation if an address that is neither the hold's payer nor its
    ///      merchant moved.
    function invariant_handlerExpectationsHeld() public view {
        assertEq(handler.violations(), 0, handler.lastViolation());
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Recompute the vault's obligation from the holds themselves. Used
    ///      instead of `totalHeld()` wherever the point is to check the vault's
    ///      books rather than to trust them.
    function _sumActiveRemainders() internal view returns (uint256 owed) {
        uint256 n = handler.holdIdsLength();
        for (uint256 i; i < n; ++i) {
            IPreAuthVault.Hold memory hold = vault.getHold(handler.holdIdAt(i));
            if (hold.state != IPreAuthVault.HoldState.Active) continue;
            owed += hold.amount - hold.captured;
        }
    }

    /*//////////////////////////////////////////////////////////////
                          DID THE RUN DO ANYTHING?
    //////////////////////////////////////////////////////////////*/

    /// @notice Guard against the worst failure mode of an invariant suite: passing
    ///         because nothing happened.
    /// @dev Checked in `afterInvariant` rather than as an `invariant_` function
    ///      because Foundry evaluates invariants once against the freshly
    ///      constructed state too, where zero calls have been made by definition.
    ///
    ///      Foundry's own `reverts:` column reads zero for this suite, because the
    ///      handler catches vault reverts instead of propagating them — that is
    ///      what lets it compare each revert against a prediction. The real
    ///      landed-vs-rejected ratio is therefore the handler's own counters, and
    ///      the floor is asserted here so a handler that silently stops landing
    ///      calls fails the suite instead of passing it.
    function afterInvariant() public view {
        uint256 landed = handler.expectedSuccesses();
        uint256 rejected = handler.expectedReverts();
        uint256 skipped = handler.skips();
        uint256 attempts = landed + rejected + skipped;

        assertGt(landed, 0, "no successful call in the whole sequence");
        assertGt(attempts, 0, "handler was never called");
        // At least 55% of actions must actually mutate the vault; measured runs
        // land ~80%, the rest being the deliberately illegal calls. The floor is a
        // regression guard, not a description of current behaviour.
        assertGe(landed * 100, attempts * 55, "handler landed too few calls to prove anything");

        // And the mandate layer specifically must have been exercised. It is the
        // submission's headline safety control and also the easiest thing for a
        // handler to leave untouched: before the dedicated `captureAsAgent`
        // action existed, a whole run landed two agent captures and `spent` never
        // left zero, so every assertion about the caps was vacuously true.
        assertGt(handler.callCount("agentCaptureLanded"), 0, "no agent capture ever landed");
    }
}
