// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";
import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";

/// @title Fiducia scenario tests — run with `forge test --match-path "*Scenarios*" -vv`
/// @notice These are not unit tests. The revert matrix and the boundary
///         conditions live in `PreAuthVault.t.sol`; the fuzz and solvency
///         invariants live in `PreAuthVault.invariant.t.sol`. This file exists to
///         be **read**: each test is one real-world flow, it prints the money as
///         money, and every assertion message states the claim it proves.
///
///         The printed lines are quoted in the README. If you change a number
///         here, the README is wrong until you update it.
///
/// @dev Setup, in prose, so the numbers below need no decoding:
///      tUSD8 has **6 decimals** — 1 tUSD8 is 1_000_000 base units. Alice and
///      Bob (payers) each start with 1,000.00 tUSD8. The Grand Hotel and the
///      fuel station are merchants. `bot` is the hotel's deterministic capture
///      agent, mandated for at most 60.00 per capture and 150.00 in total.
///      `passerby` has no relationship to anything and holds no tUSD8 — it is
///      there to prove that a stranger can unwind an expired hold but cannot be
///      paid by one.
contract PreAuthVaultScenariosTest is Test {
    PreAuthVault internal vault;
    MockTUSD8 internal tusd8;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal hotel = makeAddr("grandHotel");
    address internal pump = makeAddr("fuelStation");
    address internal bot = makeAddr("captureAgent");
    address internal passerby = makeAddr("passerby");

    uint256 internal constant STARTING_BALANCE = 1000 * 1e6;

    function setUp() public {
        tusd8 = new MockTUSD8();
        vault = new PreAuthVault(address(tusd8));

        tusd8.mint(alice, STARTING_BALANCE);
        tusd8.mint(bob, STARTING_BALANCE);

        vm.prank(alice);
        tusd8.approve(address(vault), type(uint256).max);
        vm.prank(bob);
        tusd8.approve(address(vault), type(uint256).max);

        // A fixed, human timestamp makes the printed expiries readable and the
        // test deterministic. 1 December 2026, 09:00:00 UTC.
        vm.warp(1_796_634_000);
    }

    /*//////////////////////////////////////////////////////////////
                        THE CANONICAL HOTEL FLOW
    //////////////////////////////////////////////////////////////*/

    /// @notice A hotel holds 200.00, charges 140.00 at checkout, and the guest is
    ///         whole again in the same transaction. One hold, one capture, no
    ///         refund transaction, no waiting for an expiry.
    function test_scenario_hotelHolds200_charges140_andTheRestReturnsAtCheckout() public {
        uint64 checkout = uint64(block.timestamp + 3 days);

        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(200, 0), checkout);
        say(
            "alice checks in: %s held by the hotel until checkout, her spendable balance is now %s",
            usd(200, 0),
            tusd8.balanceOf(alice)
        );

        assertEq(
            tusd8.balanceOf(alice),
            STARTING_BALANCE - usd(200, 0),
            "the hold is escrowed, not merely approved"
        );
        assertEq(vault.totalHeld(), usd(200, 0), "the vault owes the full hold");

        // Checkout: the stay came to 140.00. The hotel takes that and releases
        // the rest in the same call.
        vm.prank(hotel);
        vault.captureAndClose(id, usd(140, 0));

        say(
            "checkout: hotel captured %s, alice got %s back, her balance is %s",
            usd(140, 0),
            usd(60, 0),
            tusd8.balanceOf(alice)
        );

        assertEq(
            tusd8.balanceOf(hotel), usd(140, 0), "the hotel is paid exactly what the stay cost"
        );
        assertEq(
            tusd8.balanceOf(alice),
            STARTING_BALANCE - usd(140, 0),
            "every tUSD8 the hotel did not capture is back with the payer"
        );
        assertEq(vault.totalHeld(), 0, "a closed hold leaves nothing owed");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Captured),
            "the hold is terminal"
        );
        assertSolvent();
    }

    /// @notice The fuel-pump shape: authorize a generous ceiling, then capture
    ///         only what was actually dispensed. The payer never risks the
    ///         difference, because the difference was never spendable by the
    ///         merchant.
    function test_scenario_fuelPumpHolds80_butOnlyChargesWhatFlowed() public {
        vm.prank(bob);
        uint256 id = vault.authorize(pump, usd(80, 0), uint64(block.timestamp + 2 hours));

        // The tank took 47.35 worth.
        vm.prank(pump);
        vault.captureAndClose(id, usd(47, 35));

        say("pump authorized %s, dispensed %s, released %s", usd(80, 0), usd(47, 35), usd(32, 65));

        assertEq(tusd8.balanceOf(pump), usd(47, 35), "the station is paid for the fuel that flowed");
        assertEq(
            tusd8.balanceOf(bob),
            STARTING_BALANCE - usd(47, 35),
            "the unused ceiling never left the payer"
        );
        assertSolvent();
    }

    /// @notice Incremental authorization: the guest extends by a night. The hold
    ///         grows; there is no second hold to reconcile and no second
    ///         settlement path.
    function test_scenario_anExtraNightGrowsTheHoldRatherThanOpeningASecondOne() public {
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(200, 0), uint64(block.timestamp + 3 days));

        vm.prank(alice);
        vault.increaseAuthorization(id, usd(120, 0));

        // The id is a counter, not an amount — printing it through `fmt` would
        // render hold 1 as "0.00".
        console2.log(
            string.concat(
                "alice adds a night: the hold is now ",
                fmt(vault.getHold(id).amount),
                ", still one hold, id ",
                vm.toString(id)
            )
        );

        assertEq(vault.getHold(id).amount, usd(320, 0), "the authorization grew in place");
        assertEq(vault.nextHoldId(), id + 1, "no second hold was opened");
        assertEq(vault.totalHeld(), usd(320, 0), "the vault owes the grown amount");

        vm.prank(hotel);
        vault.captureAndClose(id, usd(295, 50));
        assertEq(
            tusd8.balanceOf(alice),
            STARTING_BALANCE - usd(295, 50),
            "the remainder still returns in full"
        );
        assertSolvent();
    }

    /*//////////////////////////////////////////////////////////////
                      FUNDS COME BACK ON THEIR OWN
    //////////////////////////////////////////////////////////////*/

    /// @notice The guarantee that makes the escrow acceptable: a merchant that
    ///         walks away cannot strand a payer's money. After expiry anyone may
    ///         unwind the hold, and the funds go only to the payer — so the
    ///         caller gains nothing but the gas bill, which is exactly what makes
    ///         it safe to let a keeper do it for everyone.
    function test_scenario_anAbandonedHoldUnwindsOnItsOwnAndPaysOnlyThePayer() public {
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(200, 0), uint64(block.timestamp + 1 days));

        // The merchant never captures and never voids. A day passes.
        vm.warp(block.timestamp + 1 days + 1);

        uint256 passerbyBefore = tusd8.balanceOf(passerby);

        vm.prank(passerby);
        vault.reclaim(id);

        say(
            "hold expired unclaimed: passerby triggered the release, alice is back to %s, passerby got %s",
            tusd8.balanceOf(alice),
            tusd8.balanceOf(passerby)
        );

        assertEq(
            tusd8.balanceOf(alice), STARTING_BALANCE, "an expired hold returns the payer to whole"
        );
        assertEq(
            tusd8.balanceOf(passerby),
            passerbyBefore,
            "a third-party release pays the caller nothing"
        );
        assertEq(tusd8.balanceOf(hotel), 0, "a merchant that let the hold lapse is paid nothing");
        assertEq(
            uint8(vault.getHold(id).state),
            uint8(IPreAuthVault.HoldState.Reclaimed),
            "the hold is terminal"
        );
        assertSolvent();
    }

    /// @notice Once expiry passes, capture is unreachable. This is the line that
    ///         makes the payer's guarantee unconditional rather than a race: the
    ///         merchant cannot sit on a hold and charge it whenever it suits
    ///         them, hoping to beat the reclaim.
    function test_scenario_pastExpiryTheOnlyReachableOutcomeIsTheMoneyGoingBack() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(200, 0), expiry);

        // One second before: capture is still the merchant's right.
        vm.warp(expiry - 1);
        assertTrue(vault.remaining(id) > 0, "the hold is live right up to the last second");

        // At expiry: barred.
        vm.warp(expiry);
        vm.prank(hotel);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.HoldExpired.selector, id, expiry));
        vault.capture(id, usd(1, 0));

        say("at expiry the merchant's capture reverts with HoldExpired; only release remains");

        // And the release still works, from either side.
        vm.prank(passerby);
        vault.reclaim(id);
        assertEq(
            tusd8.balanceOf(alice), STARTING_BALANCE, "the payer is made whole after the expiry bar"
        );
        assertSolvent();
    }

    /*//////////////////////////////////////////////////////////////
                             AGENT MANDATES
    //////////////////////////////////////////////////////////////*/

    /// @notice The guardrail table, in Solidity. An agent proposes six captures;
    ///         the contract allows the ones inside the mandate and reverts the
    ///         rest, each with its own named error. Software policy advises —
    ///         here the chain enforces, which is why this test can assert it.
    function test_scenario_theAgentIsStoppedAtEveryBoundaryByTheContractItself() public {
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(500, 0), uint64(block.timestamp + 7 days));

        uint64 mandateExpiry = uint64(block.timestamp + 1 days);
        vm.prank(hotel);
        vault.grantMandate(bot, uint128(usd(60, 0)), uint128(usd(150, 0)), mandateExpiry);

        say(
            "mandate granted: at most %s per capture, %s in total, hard expiry in 24h",
            usd(60, 0),
            usd(150, 0)
        );

        // ALLOWED — inside both caps.
        vm.prank(bot);
        vault.capture(id, usd(45, 0));
        row(
            "ALLOWED",
            fmt(usd(45, 0)),
            "inside both caps",
            string.concat(
                "captured, spent ",
                fmt(vault.getMandate(hotel, bot).spent),
                " of ",
                fmt(usd(150, 0))
            )
        );
        assertEq(
            tusd8.balanceOf(hotel), usd(45, 0), "a capture inside the mandate pays the merchant"
        );

        // BLOCKED — over the per-capture cap. The hold has 455.00 left, so it is
        // unambiguously the cap that binds here and not the remainder.
        vm.prank(bot);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsPerCaptureCap.selector,
                uint128(usd(90, 0)),
                uint128(usd(60, 0))
            )
        );
        vault.capture(id, usd(90, 0));
        row(
            "BLOCKED",
            fmt(usd(90, 0)),
            "over per-capture cap",
            "revert ExceedsPerCaptureCap(90.00, 60.00)"
        );

        // BLOCKED — would push past the cumulative cap. 45 + 60 + 60 = 165 > 150.
        vm.prank(bot);
        vault.capture(id, usd(60, 0));
        vm.prank(bot);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsTotalCap.selector, uint128(usd(165, 0)), uint128(usd(150, 0))
            )
        );
        vault.capture(id, usd(60, 0));
        row(
            "BLOCKED",
            fmt(usd(60, 0)),
            "over cumulative cap",
            string.concat(
                "revert ExceedsTotalCap(165.00, 150.00), spent stays ",
                fmt(vault.getMandate(hotel, bot).spent)
            )
        );

        // BLOCKED — a stranger has no mandate at all.
        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(IPreAuthVault.NotAuthorizedToCapture.selector, id, bob)
        );
        vault.capture(id, usd(10, 0));
        row("BLOCKED", fmt(usd(10, 0)), "caller holds no mandate", "revert NotAuthorizedToCapture");

        // BLOCKED — the agent cannot void either, so it cannot even move the
        // money back to the payer. Its authority is capture-only.
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.NotMerchant.selector, id, bot));
        vault.void(id);
        row("BLOCKED", "void", "agent is capture-only", "revert NotMerchant");

        // BLOCKED — and it cannot close a hold either. This is the subtle one:
        // captureAndClose returns the whole remainder to the payer, so an agent
        // allowed to call it could destroy a 500.00 authorization with a
        // 0.01 capture. No money would reach the agent, but the merchant would
        // lose the hold, and the damage would scale with the merchant's open
        // holds instead of with the mandate's cumulative cap.
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.AgentMayNotClose.selector, id, bot));
        vault.captureAndClose(id, usd(0, 1));
        row("BLOCKED", fmt(usd(0, 1)), "close would dump the rest", "revert AgentMayNotClose");

        // BLOCKED — the kill switch, which does not wait for the expiry.
        vm.prank(hotel);
        vault.revokeMandate(bot);
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(IPreAuthVault.MandateIsRevoked.selector, hotel, bot));
        vault.capture(id, usd(5, 0));
        row("BLOCKED", fmt(usd(5, 0)), "after revocation", "revert MandateIsRevoked");

        assertEq(
            tusd8.balanceOf(hotel),
            usd(105, 0),
            "the agent moved exactly the two captures the caps allowed"
        );
        assertEq(vault.mandateHeadroom(hotel, bot), 0, "a revoked mandate has no headroom");
        assertSolvent();
    }

    /// @notice The answer to "what if the agent key leaks". The blast radius is
    ///         the cumulative cap, it is enforced on-chain rather than in the
    ///         agent's own software, and the agent can never choose where the
    ///         money goes — only the merchant its mandate names can be paid.
    function test_scenario_aLeakedAgentKeyIsBoundedByTheCumulativeCap() public {
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(900, 0), uint64(block.timestamp + 7 days));

        vm.prank(hotel);
        vault.grantMandate(
            bot, uint128(usd(50, 0)), uint128(usd(100, 0)), uint64(block.timestamp + 1 days)
        );

        // An attacker with the agent key drains everything it possibly can.
        vm.startPrank(bot);
        vault.capture(id, usd(50, 0));
        vault.capture(id, usd(50, 0));
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.ExceedsTotalCap.selector, uint128(usd(150, 0)), uint128(usd(100, 0))
            )
        );
        vault.capture(id, usd(50, 0));
        vm.stopPrank();

        say(
            "agent key fully abused against a %s hold: it extracted %s and stopped",
            usd(900, 0),
            tusd8.balanceOf(hotel)
        );

        assertEq(
            tusd8.balanceOf(hotel),
            usd(100, 0),
            "a leaked agent key cannot exceed the cumulative cap"
        );
        assertEq(tusd8.balanceOf(bot), 0, "the agent itself is never a destination");
        assertEq(
            vault.remaining(id),
            usd(800, 0),
            "the rest of the hold is untouched and still the payer's"
        );
        assertSolvent();
    }

    /// @notice A mandate's hard expiry stops the agent with no action from the
    ///         merchant. Revocation is the fast path; expiry is the default.
    function test_scenario_theMandateStopsOnItsOwnAtTheHardExpiry() public {
        vm.prank(alice);
        uint256 id = vault.authorize(hotel, usd(300, 0), uint64(block.timestamp + 7 days));

        uint64 mandateExpiry = uint64(block.timestamp + 1 hours);
        vm.prank(hotel);
        vault.grantMandate(bot, uint128(usd(50, 0)), uint128(usd(200, 0)), mandateExpiry);

        vm.warp(mandateExpiry);
        vm.prank(bot);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPreAuthVault.MandateHasExpired.selector, hotel, bot, mandateExpiry
            )
        );
        vault.capture(id, usd(10, 0));

        say(
            "mandate expired with no merchant action: the agent is inert, headroom is %s",
            vault.mandateHeadroom(hotel, bot)
        );
        assertEq(vault.mandateHeadroom(hotel, bot), 0, "an expired mandate has no headroom");

        // The merchant itself is unaffected — the mandate bounded the agent, not
        // the merchant's own rights.
        vm.prank(hotel);
        vault.captureAndClose(id, usd(120, 0));
        assertEq(
            tusd8.balanceOf(hotel),
            usd(120, 0),
            "the merchant can still capture after its agent's mandate lapses"
        );
        assertSolvent();
    }

    /*//////////////////////////////////////////////////////////////
                                SOLVENCY
    //////////////////////////////////////////////////////////////*/

    /// @notice The property a reviewer should check first: across a long mixed
    ///         sequence the vault never holds less than it owes, and every unit
    ///         that went in came back out to the payer or the merchant and to
    ///         nobody else.
    function test_scenario_theVaultNeverOwesMoreThanItHoldsAndNothingLeaksOut() public {
        uint64 soon = uint64(block.timestamp + 2 days);

        vm.prank(alice);
        uint256 a = vault.authorize(hotel, usd(200, 0), soon);
        vm.prank(bob);
        uint256 b = vault.authorize(pump, usd(80, 0), soon);
        vm.prank(alice);
        uint256 c = vault.authorize(pump, usd(150, 0), soon);
        assertSolvent();

        vm.prank(hotel);
        vault.capture(a, usd(75, 0));
        assertSolvent();

        vm.prank(pump);
        vault.void(b);
        assertSolvent();

        vm.prank(alice);
        vault.increaseAuthorization(c, usd(50, 0));
        assertSolvent();

        vm.prank(hotel);
        vault.captureAndClose(a, usd(25, 0));
        assertSolvent();

        vm.warp(soon + 1);
        vm.prank(passerby);
        vault.reclaim(c);
        assertSolvent();

        (uint256 balance, uint256 owed,) = vault.solvency();
        IPreAuthVault.Stats memory s = vault.stats();
        say(
            "after 3 holds, 2 captures, 1 void, 1 top-up and 1 reclaim: vault balance %s, owed %s",
            balance,
            owed
        );
        // Counters are counts, not money — they must not go through `fmt`, or a
        // run of 3 holds would print as "0.00".
        console2.log(
            string.concat(
                "stats: ",
                vm.toString(s.holdsOpened),
                " opened, ",
                vm.toString(s.holdsCaptured),
                " captured, ",
                vm.toString(s.holdsVoided),
                " voided, ",
                vm.toString(s.holdsReclaimed),
                " reclaimed"
            )
        );
        say(
            "authorized %s, captured %s, returned %s",
            s.totalAuthorized,
            s.totalCaptured,
            s.totalReturned
        );

        assertEq(balance, 0, "every hold settled, so the vault is empty");
        assertEq(owed, 0, "and it owes nothing");
        assertEq(
            tusd8.balanceOf(alice) + tusd8.balanceOf(bob) + tusd8.balanceOf(hotel)
                + tusd8.balanceOf(pump),
            2 * STARTING_BALANCE,
            "value is conserved: nothing was minted, burned, or sent to a third address"
        );
        assertEq(tusd8.balanceOf(passerby), 0, "the reclaim caller was never paid");
        assertEq(
            uint256(s.totalAuthorized),
            uint256(s.totalCaptured) + uint256(s.totalReturned),
            "every authorized unit is accounted for as captured or returned"
        );
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev `usd(12, 50)` is 12.50 tUSD8 in base units. Writing `12_500_000`
    ///      inline is how a 10^12 error gets into a test suite unnoticed.
    function usd(uint256 whole, uint256 cents) internal pure returns (uint256) {
        require(cents < 100, "cents must be 0-99");
        return whole * 1e6 + cents * 1e4;
    }

    /// @dev Money as money: `47350000` reads as `47.35`.
    function fmt(uint256 units) internal pure returns (string memory) {
        uint256 whole = units / 1e6;
        uint256 cents = (units % 1e6) / 1e4;
        return string.concat(
            vm.toString(whole),
            ".",
            cents < 10 ? string.concat("0", vm.toString(cents)) : vm.toString(cents)
        );
    }

    /// @dev The invariant worth asserting after every single state change.
    function assertSolvent() internal view {
        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        assertTrue(healthy, "the vault must never hold less than it owes");
        assertGe(balance, owed, "vault balance covers every outstanding hold");
    }

    /*//////////////////////////////////////////////////////////////
                        NARRATION (console2 wrappers)
    //////////////////////////////////////////////////////////////*/
    // console2 has no formatter for "a 6-decimal token amount", so these
    // wrappers render every numeric argument through `fmt` before printing. The
    // result is a line a non-engineer can read, which is the whole point: these
    // lines are quoted in the README as the evidence that the state machine
    // behaves as described.

    function say(string memory s) internal pure {
        console2.log(s);
    }

    function say(string memory s, uint256 a) internal pure {
        console2.log(s, fmt(a));
    }

    function say(string memory s, uint256 a, uint256 b) internal pure {
        console2.log(s, fmt(a), fmt(b));
    }

    function say(string memory s, uint256 a, uint256 b, uint256 c) internal pure {
        console2.log(s, fmt(a), fmt(b), fmt(c));
    }

    /// @dev One row of the ALLOWED / BLOCKED table. Columns are padded here
    ///      rather than by hand in the call sites, because hand-aligned columns
    ///      drift the first time an amount changes width — and this table is
    ///      quoted in the README, where a ragged column is the first thing a
    ///      reader notices.
    function row(
        string memory outcome,
        string memory amount,
        string memory scenario,
        string memory result
    ) internal pure {
        console2.log(
            string.concat(
                "  ",
                padRight(outcome, 8),
                padLeft(amount, 8),
                "  ",
                padRight(scenario, 26),
                "-> ",
                result
            )
        );
    }

    function padRight(string memory s, uint256 width) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        if (b.length >= width) return s;
        bytes memory out = new bytes(width);
        for (uint256 i = 0; i < width; i++) {
            out[i] = i < b.length ? b[i] : bytes1(" ");
        }
        return string(out);
    }

    function padLeft(string memory s, uint256 width) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        if (b.length >= width) return s;
        bytes memory out = new bytes(width);
        uint256 offset = width - b.length;
        for (uint256 i = 0; i < width; i++) {
            out[i] = i < offset ? bytes1(" ") : b[i - offset];
        }
        return string(out);
    }
}
