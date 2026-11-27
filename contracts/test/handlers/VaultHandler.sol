// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";

import {IPreAuthVault} from "../../src/interfaces/IPreAuthVault.sol";
import {PreAuthVault} from "../../src/PreAuthVault.sol";
import {MockTUSD8} from "../mocks/MockTUSD8.sol";

/// @title VaultHandler — the fuzz target for {PreAuthVault}'s stateful invariants
/// @notice Wraps every mutating entrypoint of the vault in a bounded, actor-aware
///         action so the invariant fuzzer only ever makes *reachable* calls, and
///         records enough ghost state that the spec's invariants can be checked
///         from measured token movements rather than from the vault's own books.
///
/// @dev Why a handler at all, instead of pointing the fuzzer at the vault?
///
///      Open fuzzing of `PreAuthVault` is nearly all noise: `authorize` needs an
///      approval from `msg.sender`, an expiry inside a 30-day window and a
///      merchant that is neither zero nor the caller, and `capture` needs an id
///      that exists plus the merchant's own key. A raw fuzzer satisfies none of
///      that, so it would report 100% reverts and prove nothing. Every input here
///      is `bound()` into the legal range and every caller is drawn from a fixed
///      actor set, so the overwhelming majority of calls land.
///
///      **Reverts are not swallowed.** `fail_on_revert = false` is set for the
///      invariant profile — it has to be, because some actions are deliberately
///      illegal (a stranger capturing, a reclaim before expiry) and those must be
///      allowed to revert. But a handler that ignores every revert is a handler
///      that proves nothing, so each action computes up-front whether the call it
///      is about to make *should* succeed and compares that against what actually
///      happened. A mismatch in either direction increments {violations}, which
///      `invariant_handlerExpectationsHeld` then fails on. Note that the
///      bookkeeping cannot be an `assert` inside the handler: with
///      `fail_on_revert = false` a reverting handler call is simply discarded by
///      the fuzzer, taking the assertion with it. It must be recorded in storage
///      and asserted from an invariant function.
///
///      **Ghost state is measured, not mirrored.** `paidToMerchant` and
///      `paidToPayer` come from before/after `balanceOf` deltas, so invariant 5
///      ("the sum of all payouts for a hold equals the amount put in") is checked
///      against real token flow. If the vault's internal `captured` counter and
///      its transfers ever disagree, the ghosts catch it.
contract VaultHandler is CommonBase, StdCheats, StdUtils {
    /*//////////////////////////////////////////////////////////////
                              SYSTEM UNDER TEST
    //////////////////////////////////////////////////////////////*/

    PreAuthVault public immutable vault;
    MockTUSD8 public immutable token;

    /// @notice The address that deployed the vault. Invariant 4 says no third
    ///         address is reachable, "including the deployer's" — so its balance
    ///         is tracked explicitly and must never move.
    address public immutable deployer;

    /*//////////////////////////////////////////////////////////////
                                   ACTORS
    //////////////////////////////////////////////////////////////*/

    uint256 internal constant N_PAYERS = 3;
    uint256 internal constant N_MERCHANTS = 2;
    uint256 internal constant N_AGENTS = 2;

    /// @notice tUSD8 has 6 decimals. 1 tUSD8 == 1e6, never 1 ether.
    uint256 public constant FUNDING_PER_PAYER = 500_000e6;

    /// @notice Largest single hold or top-up the handler will open. Keeps amounts
    ///         inside a plausible tUSD8 range (supply is ~3.2e6 whole tokens)
    ///         while leaving each payer room for many concurrent holds.
    uint256 public constant MAX_ACTION_AMOUNT = 25_000e6;

    /// @notice Longest hold the handler opens. Well inside MAX_HOLD_DURATION, and
    ///         short enough relative to {MAX_WARP} that expiry is reached often.
    uint64 public constant MAX_HOLD_SECONDS = 7 days;

    /// @notice Largest single jump the `warp` action takes.
    uint64 public constant MAX_WARP = 3 days;

    address[N_PAYERS] internal _payers;
    address[N_MERCHANTS] internal _merchants;
    address[N_AGENTS] internal _agents;

    /// @notice An address with no role whatsoever. Used to prove that a stranger
    ///         can neither capture nor receive, and that a permissionless
    ///         `reclaim` pays the payer rather than its caller.
    address public immutable stranger;

    /// @notice Everything minted during construction. Nothing is minted later, so
    ///         this is the conserved quantity for invariant 4.
    uint256 public immutable totalMinted;

    /*//////////////////////////////////////////////////////////////
                                GHOST STATE
    //////////////////////////////////////////////////////////////*/

    /// @notice Every hold id ever opened, in order.
    uint256[] internal _holdIds;

    /// @notice Cumulative tokens the payer actually paid into a hold, measured as
    ///         a balance delta (so `authorize` plus every `increaseAuthorization`).
    mapping(uint256 => uint256) public authorizedIn;

    /// @notice Cumulative tokens a hold paid out to its merchant, measured.
    mapping(uint256 => uint256) public paidToMerchant;

    /// @notice Cumulative tokens a hold paid back to its payer, measured.
    mapping(uint256 => uint256) public paidToPayer;

    /// @notice Sum of `totalCap` over every mandate ever granted, re-grants
    ///         included.
    /// @dev The submission's central safety claim is that a leaked agent key's
    ///      blast radius is exactly `totalCap`. This is the figure that makes it
    ///      checkable: no matter how the agents are driven, the vault's own
    ///      `stats().totalAgentCaptured` must never exceed it.
    uint256 public ghostMandateCapSum;

    /// @notice Run-wide totals, for cross-checking {PreAuthVault-stats}.
    uint256 public ghostAuthorized;
    uint256 public ghostCapturedToMerchants;
    uint256 public ghostReturnedToPayers;

    /// @dev Frozen copy of a hold taken the first time it is observed in a
    ///      terminal state. Invariant 3 is checked by comparing against it.
    mapping(uint256 => IPreAuthVault.Hold) internal _terminalSnapshot;
    mapping(uint256 => bool) public snapshotted;
    uint256[] internal _terminalIds;

    /// @dev Last observed `spent` per (merchant, agent), reset to zero when a
    ///      mandate is re-granted — a re-grant is a new mandate, so monotonicity
    ///      of `spent` is a per-grant property, not a per-pair one.
    mapping(address => mapping(address => uint128)) public lastSpent;

    /*//////////////////////////////////////////////////////////////
                           EXPECTATION BOOKKEEPING
    //////////////////////////////////////////////////////////////*/

    /// @notice Non-zero means the suite has caught something. Asserted by
    ///         `invariant_handlerExpectationsHeld`.
    uint256 public violations;

    /// @notice Human-readable description of the most recent violation.
    string public lastViolation;

    /// @notice Raw revert data from the most recent unexpected revert.
    bytes public lastRevertData;

    /// @notice Calls the handler predicted would succeed, and did.
    uint256 public expectedSuccesses;

    /// @notice Calls the handler predicted would revert, and did.
    uint256 public expectedReverts;

    /// @notice Calls skipped because no legal target existed yet (e.g. a capture
    ///         before any hold has been opened). Reported so a run that is mostly
    ///         skips is visible rather than passing quietly.
    uint256 public skips;

    /// @dev Per-action call counters, for the coverage line in the report.
    mapping(bytes32 => uint256) public callCount;

    /*//////////////////////////////////////////////////////////////
                                CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    constructor(PreAuthVault vault_, MockTUSD8 token_, address deployer_) {
        vault = vault_;
        token = token_;
        deployer = deployer_;

        for (uint256 i; i < N_PAYERS; ++i) {
            _payers[i] = makeAddr(string.concat("payer", vm.toString(i)));
        }
        for (uint256 i; i < N_MERCHANTS; ++i) {
            _merchants[i] = makeAddr(string.concat("merchant", vm.toString(i)));
        }
        for (uint256 i; i < N_AGENTS; ++i) {
            _agents[i] = makeAddr(string.concat("agent", vm.toString(i)));
        }
        stranger = makeAddr("stranger");

        for (uint256 i; i < N_PAYERS; ++i) {
            token_.mint(_payers[i], FUNDING_PER_PAYER);
        }
        totalMinted = FUNDING_PER_PAYER * N_PAYERS;
    }

    /*//////////////////////////////////////////////////////////////
                                  ACTIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Open a hold. Constructed to always be legal, so a revert here is a
    ///         bug: the merchant is never zero and never the payer, the amount is
    ///         bounded by the payer's balance, and the expiry is inside the
    ///         vault's 30-day window.
    function authorize(uint256 payerSeed, uint256 merchantSeed, uint256 amountSeed, uint256 durSeed)
        external
        countCall("authorize")
    {
        address payer = _payerWithBalance(payerSeed);
        if (payer == address(0)) {
            skips += 1;
            return;
        }
        _open(payer, _merchant(merchantSeed), amountSeed, durSeed);
    }

    /// @notice Top up a live hold. Targets an active, unexpired hold owned by a
    ///         payer who still has balance, so this too should always land.
    function increaseAuthorization(uint256 idSeed, uint256 amountSeed)
        external
        countCall("increaseAuthorization")
    {
        (uint256 id, bool found) = _capturableHold(idSeed, amountSeed);
        if (!found) {
            skips += 1;
            return;
        }
        IPreAuthVault.Hold memory hold = vault.getHold(id);
        uint256 balance = token.balanceOf(hold.payer);
        if (balance == 0) {
            skips += 1;
            return;
        }
        uint256 extra = bound(amountSeed, 1, _min(balance, MAX_ACTION_AMOUNT));

        // An oversized top-up would trip AmountTooLarge; the bound above keeps us
        // many orders of magnitude below uint128, so success is the expectation.
        Snapshot memory pre = _snapshot();

        vm.startPrank(hold.payer);
        token.approve(address(vault), extra);
        bool ok;
        bytes memory err;
        try vault.increaseAuthorization(id, extra) {
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }
        vm.stopPrank();

        _settle(true, ok, err, "increaseAuthorization");
        if (!ok) return;

        _account(pre, id, hold.payer, hold.merchant);
        _sync();
    }

    /// @notice Capture from a hold, as the merchant, as a mandated agent, or as a
    ///         stranger. The caller mix is what makes invariant 4 and the mandate
    ///         caps meaningful: a stranger capture must always revert, and an
    ///         agent capture must revert exactly when it leaves its mandate.
    function capture(uint256 idSeed, uint256 amountSeed, uint256 callerSeed, uint256 modeSeed)
        external
        countCall("capture")
    {
        _doCapture(idSeed, amountSeed, callerSeed, modeSeed, false, false);
    }

    /// @notice Capture and hand the remainder back to the payer in one call.
    function captureAndClose(
        uint256 idSeed,
        uint256 amountSeed,
        uint256 callerSeed,
        uint256 modeSeed
    ) external countCall("captureAndClose") {
        _doCapture(idSeed, amountSeed, callerSeed, modeSeed, true, false);
    }

    /// @notice Capture specifically as a mandated agent.
    ///
    /// @dev A dedicated action rather than a mode of the two above, because the
    ///      mandate layer is the safety control this project is built around and
    ///      it needs its own slice of the call budget. Reached only through the
    ///      generic capture path, agents pick up a sixth of a fifth of the
    ///      sequence — measured at two landed agent captures per run, nowhere
    ///      near enough to walk a mandate up to its cumulative ceiling and prove
    ///      the ceiling holds. With this action `spent` actually approaches
    ///      `totalCap` from below instead of starting and ending at zero, and
    ///      deleting the `ExceedsTotalCap` check from the vault becomes
    ///      detectable rather than theoretical.
    function captureAsAgent(uint256 idSeed, uint256 amountSeed, uint256 agentSeed, uint256 modeSeed)
        external
        countCall("captureAsAgent")
    {
        // Never `close`. A mandated agent calling `captureAndClose` reverts
        // {AgentMayNotClose}, so routing this action through it would produce
        // nothing but a guaranteed revert. The rule itself is still probed, from
        // the `captureAndClose` action's authority mix.
        _doCapture(idSeed, amountSeed, agentSeed, modeSeed, false, true);
    }

    /// @notice Release the remainder to the payer. Legal for the merchant whether
    ///         or not the hold has expired; illegal for anyone else, which is the
    ///         branch the `callerSeed` occasionally takes.
    function void(uint256 idSeed, uint256 callerSeed) external countCall("void") {
        (uint256 id, bool terminalProbe) = _maybeTerminalHold(idSeed);
        bool found = terminalProbe;
        if (!found) (id, found) = _activeHold(idSeed, callerSeed);
        if (!found) {
            skips += 1;
            return;
        }
        IPreAuthVault.Hold memory hold = vault.getHold(id);

        // Three calls in four use the merchant, so voids actually happen; the
        // remainder probe the authority check from the payer and from a stranger.
        uint256 who = _roll(callerSeed, "voidCaller", 8);
        address caller = who == 6 ? hold.payer : who == 7 ? stranger : hold.merchant;
        bool shouldSucceed = !terminalProbe && caller == hold.merchant;

        Snapshot memory pre = _snapshot();

        vm.prank(caller);
        bool ok;
        bytes memory err;
        try vault.void(id) {
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }

        _settle(shouldSucceed, ok, err, "void");
        if (!ok) return;

        _account(pre, id, hold.payer, hold.merchant);
        _sync();
    }

    /// @notice Unwind an expired hold. Permissionless by design, so the caller is
    ///         drawn from the whole actor set including the stranger — and the
    ///         balance accounting then proves the money went to the payer and not
    ///         to whoever paid the gas.
    /// @dev Prefers a hold that has actually expired when one exists, so the happy
    ///      path is exercised; when none has, it still tries, which is how the
    ///      `HoldNotYetExpired` guard gets probed.
    function reclaim(uint256 idSeed, uint256 callerSeed) external countCall("reclaim") {
        (uint256 id, bool terminalProbe) = _maybeTerminalHold(idSeed);
        bool found = terminalProbe;
        if (!found) (id, found) = _expiredHold(idSeed);
        if (!found) (id, found) = _activeHold(idSeed, callerSeed);
        if (!found) {
            skips += 1;
            return;
        }
        IPreAuthVault.Hold memory hold = vault.getHold(id);
        address caller = _anyone(callerSeed);
        bool shouldSucceed = !terminalProbe && block.timestamp >= hold.expiry;

        Snapshot memory pre = _snapshot();

        vm.prank(caller);
        bool ok;
        bytes memory err;
        try vault.reclaim(id) {
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }

        _settle(shouldSucceed, ok, err, "reclaim");
        if (!ok) return;

        _account(pre, id, hold.payer, hold.merchant);
        _sync();
    }

    /// @notice Grant an agent a scoped mandate. Caps are bounded so they are
    ///         always valid (`0 < perCaptureCap <= totalCap`), including the
    ///         degenerate `perCaptureCap == totalCap` case.
    function grantMandate(
        uint256 merchantSeed,
        uint256 agentSeed,
        uint256 perSeed,
        uint256 totalSeed,
        uint256 durSeed
    ) external countCall("grantMandate") {
        _grant(_merchant(merchantSeed), _agent(agentSeed), perSeed, durSeed);
    }

    /// @dev The one code path that grants a mandate, shared with the bootstrap in
    ///      {_mandatedAgent}. Caps are bounded so they are always valid
    ///      (`0 < perCaptureCap <= totalCap`), the degenerate
    ///      `perCaptureCap == totalCap` included.
    function _grant(address merchant, address agent, uint256 capSeed, uint256 durSeed) private {
        uint128 totalCap = uint128(bound(capSeed, 1, MAX_ACTION_AMOUNT));
        // Half the mandates get a per-capture cap well below the cumulative one.
        // Without that shaping a single capture usually exhausts `totalCap` in one
        // go, `spent` only ever takes the values 0 and totalCap, the cumulative
        // ceiling is never the binding constraint, and the code path that enforces
        // it is never the one that fires.
        uint128 perCaptureCap = _roll(capSeed, "capShape", 2) == 0
            ? uint128(bound(capSeed, 1, totalCap / 4 + 1))
            : uint128(bound(capSeed, 1, totalCap));
        uint64 expiry = uint64(block.timestamp) + uint64(bound(durSeed, 1, MAX_HOLD_SECONDS));

        vm.prank(merchant);
        bool ok;
        bytes memory err;
        try vault.grantMandate(agent, perCaptureCap, totalCap, expiry) {
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }

        _settle(true, ok, err, "grantMandate");
        if (!ok) return;

        // A re-grant resets `spent`, so the monotonicity baseline resets with it.
        lastSpent[merchant][agent] = 0;
        // Every grant widens the agents' total blast radius by its own `totalCap`.
        // The sum is the ceiling that `stats().totalAgentCaptured` must respect.
        ghostMandateCapSum += totalCap;
        _sync();
    }

    /// @notice Pull the kill switch. Succeeds iff a live, un-revoked mandate
    ///         exists — the vault reverts rather than silently doing nothing, and
    ///         that distinction is asserted here.
    /// @dev Prefers a pair that still has a live mandate so the kill switch is
    ///      actually pulled; falls back to an arbitrary pair, which is how
    ///      double-revocation and `NoMandate` get probed.
    function revokeMandate(uint256 merchantSeed, uint256 agentSeed)
        external
        countCall("revokeMandate")
    {
        (address merchant, address agent) = _roll(merchantSeed, "revokeTarget", 2) == 0
            ? _revocablePair(merchantSeed, agentSeed)
            : (_merchant(merchantSeed), _agent(agentSeed));

        IPreAuthVault.Mandate memory mandate = vault.getMandate(merchant, agent);
        bool shouldSucceed = mandate.expiry != 0 && !mandate.revoked;

        vm.prank(merchant);
        bool ok;
        bytes memory err;
        try vault.revokeMandate(agent) {
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }

        _settle(shouldSucceed, ok, err, "revokeMandate");
        _sync();
    }

    /// @notice Advance `block.timestamp`.
    ///
    /// @dev This action is not optional garnish — without it the whole
    ///      time-dependent half of the state machine is unreachable. A fuzz run
    ///      executes in a single block, so with no warp action every hold stays
    ///      unexpired forever: `reclaim` can never succeed, `HoldExpired` and
    ///      `MandateHasExpired` can never fire, and the `Reclaimed` terminal state
    ///      is never entered. The suite would pass while testing roughly half the
    ///      contract. The jump is bounded by {MAX_WARP}, which is deliberately of
    ///      the same order as {MAX_HOLD_SECONDS} so that expiry is crossed often
    ///      instead of either never or always.
    function warp(uint256 secondsSeed) external countCall("warp") {
        uint256 jump = bound(secondsSeed, 1, MAX_WARP);
        vm.warp(block.timestamp + jump);
        _sync();
    }

    /*//////////////////////////////////////////////////////////////
                             CAPTURE INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _doCapture(
        uint256 idSeed,
        uint256 amountSeed,
        uint256 callerSeed,
        uint256 modeSeed,
        bool close,
        bool forceAgent
    ) private {
        CapturePlan memory plan = _planCapture(idSeed, amountSeed, callerSeed, close, forceAgent);
        if (!plan.found) {
            skips += 1;
            return;
        }
        IPreAuthVault.Hold memory hold = vault.getHold(plan.id);
        Snapshot memory pre = _snapshot();

        vm.prank(plan.caller);
        bool ok;
        bytes memory err;
        if (close) {
            try vault.captureAndClose(plan.id, plan.amount) {
                ok = true;
            } catch (bytes memory reason) {
                err = reason;
            }
        } else {
            try vault.capture(plan.id, plan.amount) {
                ok = true;
            } catch (bytes memory reason) {
                err = reason;
            }
        }

        _settle(plan.shouldSucceed, ok, err, close ? "captureAndClose" : "capture");
        if (!ok) return;

        if (plan.caller != hold.merchant && plan.caller != stranger) {
            callCount["agentCaptureLanded"] += 1;
        }
        _account(pre, plan.id, hold.payer, hold.merchant);
        _sync();
    }

    /// @dev Who captures how much from which hold, and whether the vault should
    ///      accept it. Split out of {_doCapture} purely so each frame fits on the
    ///      EVM stack; the decision logic reads better in one piece anyway.
    struct CapturePlan {
        uint256 id;
        address caller;
        uint256 amount;
        bool shouldSucceed;
        bool found;
    }

    function _planCapture(
        uint256 idSeed,
        uint256 amountSeed,
        uint256 callerSeed,
        bool close,
        bool forceAgent
    ) private returns (CapturePlan memory plan) {
        bool terminalProbe;
        (plan.id, terminalProbe) = _maybeTerminalHold(idSeed);
        plan.found = terminalProbe;
        if (!plan.found) (plan.id, plan.found) = _capturableHold(idSeed, amountSeed);
        if (!plan.found) return plan;

        address merchant = vault.getHold(plan.id).merchant;
        // `remaining` is zero for a terminal hold, so give `bound` a usable range;
        // such a call is expected to revert on the state check long before the
        // amount is ever looked at.
        uint128 left = vault.remaining(plan.id);
        if (left == 0) left = 1;

        plan.caller = _captureCaller(merchant, callerSeed, close, forceAgent);

        if (plan.caller == merchant) {
            plan.amount = bound(amountSeed, 1, left);
            plan.shouldSucceed = !terminalProbe;
        } else if (plan.caller == stranger) {
            plan.amount = bound(amountSeed, 1, left);
            // AgentMayNotClose when closing, NotAuthorizedToCapture otherwise.
            plan.shouldSucceed = false;
        } else {
            // Agent. `mandateHeadroom` is exactly min(perCaptureCap, totalCap -
            // spent), or zero when the mandate is missing, revoked, expired or
            // exhausted — so "amount <= headroom && headroom > 0" is precisely the
            // mandate's own acceptance condition. `close` is fatal for an agent
            // whatever its caps say.
            uint128 headroom = vault.mandateHeadroom(merchant, plan.caller);
            plan.amount = _agentAmount(merchant, plan.caller, headroom, left, amountSeed);
            plan.shouldSucceed =
                !terminalProbe && !close && headroom != 0 && plan.amount <= headroom;
            callCount["agentCapture"] += 1;
            if (plan.shouldSucceed) callCount["agentCaptureLegal"] += 1;
        }
    }

    /// @dev Who makes the call.
    ///
    ///      `capture` uses the wide mix — three in six the merchant, two an
    ///      agent, one a stranger — because an agent capture is legitimate there.
    ///      `captureAndClose` is merchant-only since commit edc932c: closing a
    ///      hold discards the merchant's remaining authorization, so an agent
    ///      allowed to do it would have a blast radius of every live hold of that
    ///      merchant rather than its own `totalCap`. That action therefore stays
    ///      on the merchant six times in eight and spends the other two proving
    ///      the rule — once as an agent, which must revert {AgentMayNotClose},
    ///      and once as a stranger.
    function _captureCaller(address merchant, uint256 seed, bool close, bool forceAgent)
        private
        returns (address)
    {
        uint256 who;
        if (forceAgent) {
            who = 3;
        } else if (close) {
            uint256 roll = _roll(seed, "closeCaller", 8);
            who = roll == 6 ? 3 : roll == 7 ? 5 : 0;
        } else {
            who = _roll(seed, "captureCaller", 6);
        }
        if (who < 3) return merchant;
        if (who < 5) return _mandatedAgent(merchant, seed);
        return stranger;
    }

    /// @dev How much an agent asks for. One request in four deliberately breaches
    ///      the mandate, aimed at whichever of the two caps is currently binding.
    ///
    ///      That aim matters. A mandate has two ceilings and the vault checks them
    ///      in order, so an overshoot that sails past `perCaptureCap` always
    ///      reverts {ExceedsPerCaptureCap} and the cumulative check is never
    ///      reached — deleting the `totalCap` check from the vault would go
    ///      unnoticed. When the cumulative headroom is the tighter of the two, the
    ///      amount is therefore aimed *between* the two caps, the only window in
    ///      which {ExceedsTotalCap} is the error that fires.
    function _agentAmount(
        address merchant,
        address agent,
        uint128 headroom,
        uint128 left,
        uint256 seed
    ) private view returns (uint256) {
        if (headroom == 0) return bound(seed, 1, left);
        if (_roll(seed, "overshoot", 4) != 0) return bound(seed, 1, _min(left, headroom));

        uint128 perCaptureCap = vault.getMandate(merchant, agent).perCaptureCap;
        uint256 hi = headroom < perCaptureCap ? _min(left, perCaptureCap) : left;
        if (hi <= headroom) return bound(seed, 1, left);
        return bound(seed, uint256(headroom) + 1, hi);
    }

    /*//////////////////////////////////////////////////////////////
                             HOLD PROVISIONING
    //////////////////////////////////////////////////////////////*/

    /// @dev Open a hold and fold the result into the ghost state. Shared by the
    ///      `authorize` action and by the bootstrap below so there is exactly one
    ///      code path that creates a hold.
    function _open(address payer, address merchant, uint256 amountSeed, uint256 durSeed)
        private
        returns (uint256, bool)
    {
        uint256 amount = bound(amountSeed, 1, _min(token.balanceOf(payer), MAX_ACTION_AMOUNT));
        uint64 expiry = uint64(block.timestamp) + uint64(bound(durSeed, 1, MAX_HOLD_SECONDS));

        Snapshot memory pre = _snapshot();

        vm.startPrank(payer);
        token.approve(address(vault), amount);
        uint256 id;
        bool ok;
        bytes memory err;
        try vault.authorize(merchant, amount, expiry) returns (uint256 newId) {
            id = newId;
            ok = true;
        } catch (bytes memory reason) {
            err = reason;
        }
        vm.stopPrank();

        _settle(true, ok, err, "authorize");
        if (!ok) return (0, false);

        _holdIds.push(id);
        _account(pre, id, payer, merchant);
        _sync();
        return (id, true);
    }

    /// @dev An active, unexpired hold — opening one first if none is left.
    ///
    ///      The bootstrap matters more than it looks. Holds are consumed quickly
    ///      (a `captureAndClose` ends one in a single call) and the `warp` action
    ///      expires the survivors, so without it a long sequence spends most of
    ///      its calls skipping, and a sequence that mostly skips is a sequence
    ///      that mostly proves nothing. Topping the pool back up keeps the
    ///      interesting actions reachable for the whole depth.
    function _capturableHold(uint256 seed, uint256 altSeed) private returns (uint256, bool) {
        (uint256 id, bool found) = _pickHold(seed, true);
        if (found) return (id, true);
        return _bootstrap(seed, altSeed);
    }

    /// @dev Any active hold, expired or not — opening one first if none is left.
    function _activeHold(uint256 seed, uint256 altSeed) private returns (uint256, bool) {
        (uint256 id, bool found) = _pickHold(seed, false);
        if (found) return (id, true);
        return _bootstrap(seed, altSeed);
    }

    /// @dev An active hold that has passed its expiry, if one exists.
    function _expiredHold(uint256 seed) private view returns (uint256, bool) {
        uint256 n = _holdIds.length;
        if (n == 0) return (0, false);
        uint256 start = bound(seed, 0, n - 1);
        for (uint256 i; i < n; ++i) {
            uint256 id = _holdIds[(start + i) % n];
            IPreAuthVault.Hold memory hold = vault.getHold(id);
            if (hold.state != IPreAuthVault.HoldState.Active) continue;
            if (block.timestamp < hold.expiry) continue;
            return (id, true);
        }
        return (0, false);
    }

    /// @dev One call in eight to `capture`, `void` and `reclaim` is aimed at a
    ///      hold that is already terminal, and is expected to revert.
    ///
    ///      Without this, invariant 3 is decoration. Every other action in the
    ///      handler is constructed to be legal, and a legal call by definition
    ///      targets an `Active` hold — so nothing would ever knock on a closed
    ///      hold's door, `_requireActive` would never be exercised, and
    ///      `invariant_terminalHoldsAreImmutable` would be comparing snapshots
    ///      that nothing had any opportunity to change. Deleting `_requireActive`
    ///      from the vault has to make this suite fail, and it only does because
    ///      of this probe.
    function _maybeTerminalHold(uint256 seed) private view returns (uint256, bool) {
        if (_roll(seed, "terminal", 8) != 0) return (0, false);
        uint256 n = _terminalIds.length;
        if (n == 0) return (0, false);
        return (_terminalIds[bound(seed, 0, n - 1)], true);
    }

    function _bootstrap(uint256 seed, uint256 altSeed) private returns (uint256, bool) {
        address payer = _payerWithBalance(seed);
        if (payer == address(0)) return (0, false);
        callCount["bootstrap"] += 1;
        return _open(payer, _merchant(altSeed), altSeed, seed);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Pick a hold to act on. `onlyCapturable` additionally requires the hold
    ///      to be unexpired, which is what `capture` and `increaseAuthorization`
    ///      need; `void` and `reclaim` are happy with any active hold.
    function _pickHold(uint256 seed, bool onlyCapturable) private view returns (uint256, bool) {
        uint256 n = _holdIds.length;
        if (n == 0) return (0, false);
        uint256 start = bound(seed, 0, n - 1);
        for (uint256 i; i < n; ++i) {
            uint256 id = _holdIds[(start + i) % n];
            IPreAuthVault.Hold memory hold = vault.getHold(id);
            if (hold.state != IPreAuthVault.HoldState.Active) continue;
            if (onlyCapturable && block.timestamp >= hold.expiry) continue;
            return (id, true);
        }
        return (0, false);
    }

    /// @dev A (merchant, agent) pair whose mandate can still be revoked, falling
    ///      back to an arbitrary pair so the revert paths stay reachable.
    function _revocablePair(uint256 merchantSeed, uint256 agentSeed)
        private
        view
        returns (address, address)
    {
        uint256 mStart = bound(merchantSeed, 0, N_MERCHANTS - 1);
        uint256 aStart = bound(agentSeed, 0, N_AGENTS - 1);
        for (uint256 m; m < N_MERCHANTS; ++m) {
            for (uint256 a; a < N_AGENTS; ++a) {
                address merchant = _merchants[(mStart + m) % N_MERCHANTS];
                address agent = _agents[(aStart + a) % N_AGENTS];
                IPreAuthVault.Mandate memory mandate = vault.getMandate(merchant, agent);
                if (mandate.expiry != 0 && !mandate.revoked) return (merchant, agent);
            }
        }
        return (_merchants[mStart], _agents[aStart]);
    }

    /// @dev A payer that can still fund a hold, or the zero address if every payer
    ///      has their whole balance locked up in open holds.
    function _payerWithBalance(uint256 seed) private view returns (address) {
        uint256 start = bound(seed, 0, N_PAYERS - 1);
        for (uint256 i; i < N_PAYERS; ++i) {
            address payer = _payers[(start + i) % N_PAYERS];
            if (token.balanceOf(payer) > 0) return payer;
        }
        return address(0);
    }

    function _merchant(uint256 seed) private view returns (address) {
        return _merchants[bound(seed, 0, N_MERCHANTS - 1)];
    }

    function _agent(uint256 seed) private view returns (address) {
        return _agents[bound(seed, 0, N_AGENTS - 1)];
    }

    /// @dev Any actor at all, used for the permissionless `reclaim`.
    function _anyone(uint256 seed) private view returns (address) {
        uint256 i = bound(seed, 0, N_PAYERS + N_MERCHANTS + N_AGENTS);
        if (i < N_PAYERS) return _payers[i];
        if (i < N_PAYERS + N_MERCHANTS) return _merchants[i - N_PAYERS];
        if (i < N_PAYERS + N_MERCHANTS + N_AGENTS) return _agents[i - N_PAYERS - N_MERCHANTS];
        return stranger;
    }

    /// @dev An agent that can still capture against `merchant` — granting it a
    ///      mandate if none of them can.
    ///
    ///      Reusing a live mandate is the point: `spent` only ever climbs toward
    ///      `totalCap` across *successive* captures under the *same* grant, and
    ///      the cumulative ceiling is only the binding constraint once
    ///      `totalCap - spent < perCaptureCap`. Picking an arbitrary agent
    ///      instead left 19 of every 21 agent captures bouncing off a revoked or
    ///      expired mandate, `spent` pinned at zero, and the `ExceedsTotalCap`
    ///      branch never reached — deleting it from the vault changed nothing
    ///      this suite could see. One call in four still skips the grant so that
    ///      {NotAuthorizedToCapture} and {MandateIsRevoked} stay reachable.
    function _mandatedAgent(address merchant, uint256 seed) private returns (address) {
        uint256 start = bound(seed, 0, N_AGENTS - 1);
        for (uint256 i; i < N_AGENTS; ++i) {
            address agent = _agents[(start + i) % N_AGENTS];
            if (vault.mandateHeadroom(merchant, agent) > 0) return agent;
        }

        address fallbackAgent = _agents[start];
        if (_roll(seed, "mandateBootstrap", 4) == 0) return fallbackAgent;

        callCount["mandateBootstrap"] += 1;
        _grant(merchant, fallbackAgent, seed, seed);
        return fallbackAgent;
    }

    /// @dev A decorrelated die roll in `[0, buckets)`.
    ///
    ///      `bound()` is right for amounts, ids and actor indices — it lets the
    ///      fuzzer steer toward interesting values, which is the whole point. It
    ///      is wrong for the branches that choose whether to make a *deliberately
    ///      illegal* call, because Foundry's fuzz dictionary is heavily weighted
    ///      toward 0 and other small literals, so `bound(seed, 0, 7) == 0` fires
    ///      far more often than one call in eight. Left as a plain bound, the
    ///      illegal branches swamped the run: the landed-call ratio fell from ~77%
    ///      to ~50%. Hashing the seed first restores the intended mix while
    ///      leaving everything the fuzzer *should* steer alone.
    function _roll(uint256 seed, bytes32 salt, uint256 buckets) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, salt))) % buckets;
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    function _check(bool ok, string memory reason) private {
        if (!ok) {
            violations += 1;
            lastViolation = reason;
        }
    }

    /// @dev Compare the handler's prediction against reality. Recorded rather than
    ///      asserted — see the contract-level note on `fail_on_revert`.
    function _settle(bool shouldSucceed, bool didSucceed, bytes memory err, string memory what)
        private
    {
        if (shouldSucceed && !didSucceed) {
            violations += 1;
            lastViolation = string.concat("legal call reverted: ", what);
            lastRevertData = err;
        } else if (!shouldSucceed && didSucceed) {
            violations += 1;
            lastViolation = string.concat("illegal call succeeded: ", what);
        } else if (shouldSucceed) {
            expectedSuccesses += 1;
        } else {
            expectedReverts += 1;
        }
    }

    modifier countCall(bytes32 name) {
        callCount[name] += 1;
        _;
    }

    /*//////////////////////////////////////////////////////////////
                           BALANCE ACCOUNTING
    //////////////////////////////////////////////////////////////*/

    /// @dev Every address that could conceivably hold the token during a run.
    struct Snapshot {
        uint256[N_PAYERS] payerBal;
        uint256[N_MERCHANTS] merchantBal;
        uint256[N_AGENTS] agentBal;
        uint256 strangerBal;
        uint256 deployerBal;
        uint256 handlerBal;
        uint256 vaultBal;
    }

    function _snapshot() private view returns (Snapshot memory s) {
        for (uint256 i; i < N_PAYERS; ++i) {
            s.payerBal[i] = token.balanceOf(_payers[i]);
        }
        for (uint256 i; i < N_MERCHANTS; ++i) {
            s.merchantBal[i] = token.balanceOf(_merchants[i]);
        }
        for (uint256 i; i < N_AGENTS; ++i) {
            s.agentBal[i] = token.balanceOf(_agents[i]);
        }
        s.strangerBal = token.balanceOf(stranger);
        s.deployerBal = token.balanceOf(deployer);
        s.handlerBal = token.balanceOf(address(this));
        s.vaultBal = token.balanceOf(address(vault));
    }

    /// @dev Attribute the token movement caused by the call that just succeeded.
    ///      Only the hold's payer and merchant may move; everyone else moving is
    ///      invariant 4 broken, recorded on the spot rather than inferred later.
    ///      A negative payer delta is money going in (authorize / increase), a
    ///      positive one is money coming back (void / reclaim / close refund).
    function _account(Snapshot memory pre, uint256 id, address payer, address merchant) private {
        Snapshot memory post = _snapshot();

        for (uint256 i; i < N_PAYERS; ++i) {
            if (_payers[i] == payer) continue;
            _check(post.payerBal[i] == pre.payerBal[i], "uninvolved payer balance moved");
        }
        for (uint256 i; i < N_MERCHANTS; ++i) {
            if (_merchants[i] == merchant) continue;
            _check(post.merchantBal[i] == pre.merchantBal[i], "uninvolved merchant balance moved");
        }
        for (uint256 i; i < N_AGENTS; ++i) {
            _check(post.agentBal[i] == pre.agentBal[i], "agent received funds");
        }
        _check(post.strangerBal == pre.strangerBal, "stranger received funds");
        _check(post.deployerBal == pre.deployerBal, "deployer received funds");
        _check(post.handlerBal == pre.handlerBal, "handler received funds");

        uint256 payerPre = _balanceOfPayer(pre, payer);
        uint256 payerPost = _balanceOfPayer(post, payer);
        if (payerPost > payerPre) {
            uint256 back = payerPost - payerPre;
            paidToPayer[id] += back;
            ghostReturnedToPayers += back;
        } else if (payerPre > payerPost) {
            uint256 inn = payerPre - payerPost;
            authorizedIn[id] += inn;
            ghostAuthorized += inn;
        }

        uint256 mPre = _balanceOfMerchant(pre, merchant);
        uint256 mPost = _balanceOfMerchant(post, merchant);
        _check(mPost >= mPre, "merchant balance decreased");
        if (mPost > mPre) {
            uint256 paid = mPost - mPre;
            paidToMerchant[id] += paid;
            ghostCapturedToMerchants += paid;
        }
    }

    function _balanceOfPayer(Snapshot memory s, address payer) private view returns (uint256) {
        for (uint256 i; i < N_PAYERS; ++i) {
            if (_payers[i] == payer) return s.payerBal[i];
        }
        revert("unknown payer");
    }

    function _balanceOfMerchant(Snapshot memory s, address merchant)
        private
        view
        returns (uint256)
    {
        for (uint256 i; i < N_MERCHANTS; ++i) {
            if (_merchants[i] == merchant) return s.merchantBal[i];
        }
        revert("unknown merchant");
    }

    /*//////////////////////////////////////////////////////////////
                              GHOST SYNC
    //////////////////////////////////////////////////////////////*/

    /// @dev Run after every successful action. Freezes a copy of any hold that has
    ///      just become terminal (invariant 3's reference point) and advances the
    ///      mandate `spent` watermark (invariant 6's monotonicity check).
    function _sync() private {
        uint256 n = _holdIds.length;
        for (uint256 i; i < n; ++i) {
            uint256 id = _holdIds[i];
            if (snapshotted[id]) continue;
            IPreAuthVault.Hold memory hold = vault.getHold(id);
            if (hold.state == IPreAuthVault.HoldState.Active) continue;
            snapshotted[id] = true;
            _terminalSnapshot[id] = hold;
            _terminalIds.push(id);
        }

        for (uint256 m; m < N_MERCHANTS; ++m) {
            for (uint256 a; a < N_AGENTS; ++a) {
                IPreAuthVault.Mandate memory mandate = vault.getMandate(_merchants[m], _agents[a]);
                _check(
                    mandate.spent >= lastSpent[_merchants[m]][_agents[a]], "mandate spent decreased"
                );
                _check(mandate.spent <= mandate.totalCap, "mandate spent exceeded totalCap");
                lastSpent[_merchants[m]][_agents[a]] = mandate.spent;
            }
        }
    }

    /*//////////////////////////////////////////////////////////////
                           VIEWS FOR THE INVARIANTS
    //////////////////////////////////////////////////////////////*/

    function holdIdsLength() external view returns (uint256) {
        return _holdIds.length;
    }

    function holdIdAt(uint256 i) external view returns (uint256) {
        return _holdIds[i];
    }

    function terminalIdsLength() external view returns (uint256) {
        return _terminalIds.length;
    }

    function terminalIdAt(uint256 i) external view returns (uint256) {
        return _terminalIds[i];
    }

    function terminalSnapshot(uint256 id) external view returns (IPreAuthVault.Hold memory) {
        return _terminalSnapshot[id];
    }

    function payerAt(uint256 i) external view returns (address) {
        return _payers[i];
    }

    function merchantAt(uint256 i) external view returns (address) {
        return _merchants[i];
    }

    function agentAt(uint256 i) external view returns (address) {
        return _agents[i];
    }

    function payerCount() external pure returns (uint256) {
        return N_PAYERS;
    }

    function merchantCount() external pure returns (uint256) {
        return N_MERCHANTS;
    }

    function agentCount() external pure returns (uint256) {
        return N_AGENTS;
    }
}
