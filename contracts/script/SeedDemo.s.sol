// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumConstants} from "../src/AevumConstants.sol";
import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";

/// @title SeedDemo — put one hold in every state a reviewer can render
/// @notice An empty dashboard is indistinguishable from a broken one. This
///         script opens seven holds so the app, the agent worker and the
///         explorer all have something real to show on first load.
///
///         ```
///         forge script contracts/script/SeedDemo.s.sol --rpc-url aevum --broadcast
///         # ... wait SEED_RECLAIM_DELAY_SECS ...
///         forge script contracts/script/SweepExpired.s.sol --rpc-url aevum --broadcast
///         ```
///
/// @dev ## Required keys, and what you lose without them
///
///      `authorize` reverts with `MerchantIsPayer` when `merchant == msg.sender`,
///      and `grantMandate` reverts with `AgentIsMerchant` when
///      `agent == msg.sender`. Those are deliberate invariants, not obstacles to
///      route around, so this script's reach is bounded by how many *distinct*
///      keys it is given:
///
///      | env var                 | falls back to  | what is unreachable if it equals the others |
///      |-------------------------|----------------|---------------------------------------------|
///      | `PAYER_PRIVATE_KEY`     | `PRIVATE_KEY`  | —                                           |
///      | `MERCHANT_PRIVATE_KEY`  | `PRIVATE_KEY`  | **everything** — no hold can be opened      |
///      | `AGENT_PRIVATE_KEY`     | `PRIVATE_KEY`  | the two mandate scenarios                   |
///
///      So: **payer and merchant must be two different funded keys** or the
///      script refuses to start, with a message naming the variable to set. A
///      third key for the agent is optional — without it the script seeds the
///      five lifecycle states and skips the mandate pair, loudly, rather than
///      failing. An incomplete seed is still a working demo.
///
///      The *revoked* mandate needs a second agent **address** but no key: the
///      merchant does both the granting and the revoking, and a revoked agent
///      by definition never transacts. If `REVOKED_AGENT_ADDRESS` is unset a
///      deterministic burner is derived from a fixed label, so the seeded state
///      is reproducible across runs.
///
///      ## Amounts
///
///      Every figure goes through {AevumConstants.toUnits}, which is the only
///      reason these are tUSD8's 6 decimals and not accidentally 18. Two
///      profiles exist because the Discord faucet hands out 5 tUSD8 at a time:
///      `small` (4.37 tUSD8 total) always fits one grant, `demo` (897.64 tUSD8)
///      reads better on a screenshot. The script picks the richest profile the
///      payer can actually afford unless `SEED_PROFILE` forces one.
contract SeedDemoScript is Script {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    /// @notice `PREAUTH_VAULT_ADDRESS` is unset or holds no contract.
    error NoVaultConfigured(address vault);

    /// @notice The vault is bound to a different token than `TUSD8_ADDRESS`.
    error VaultTokenMismatch(address vaultToken, address configured);

    /// @notice Payer and merchant resolved to the same address, so `authorize`
    ///         would revert on every hold. Set `MERCHANT_PRIVATE_KEY` (or
    ///         `PAYER_PRIVATE_KEY`) to a second funded testnet key.
    error PayerIsMerchant(address who);

    /// @notice An actor has no native tQDAY and cannot pay for gas.
    ///         Faucet: https://faucet.qday.info/en
    error ActorHasNoGas(string role, address who);

    /// @notice The payer cannot fund the chosen profile. Amounts are tUSD8 base
    ///         units (6 decimals). Discord `/faucet <address>` gives 5 tUSD8.
    error NotEnoughTokens(address payer, uint256 have, uint256 need);

    /// @notice `SEED_PROFILE` was neither `small` nor `demo`.
    error UnknownProfile(string profile);

    /// @notice A seeded hold did not land in the state it was supposed to.
    error UnexpectedState(uint256 id, IPreAuthVault.HoldState got, IPreAuthVault.HoldState want);

    /// @notice The vault owes more than it holds. Should be impossible; if it
    ///         ever fires, stop and read the invariant suite.
    error VaultInsolvent(uint256 balance, uint256 owed);

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/

    string internal constant DEFAULT_EXPLORER = "https://explorer-test.qday.info";

    /// @dev Label the deterministic revoked-agent burner is derived from.
    ///      Fixed so re-seeding reuses the same address and the explorer shows
    ///      one coherent history rather than a new stranger each run.
    ///
    ///      It keeps the project's former name on purpose. The address is
    ///      `vm.addr(keccak256(label))`, so editing this string silently moves
    ///      the burner — every mandate already granted to it on chain would be
    ///      orphaned and the seeded history would split across two agents. A
    ///      stale word in a constant is a far smaller cost than that.
    string internal constant REVOKED_AGENT_LABEL = "hold8.seed.revoked-agent.v1";

    uint64 internal constant DEFAULT_HOLD_DURATION = 7 days;
    uint64 internal constant DEFAULT_RECLAIM_DELAY = 120;

    /*//////////////////////////////////////////////////////////////
                                  TYPES
    //////////////////////////////////////////////////////////////*/

    struct Actors {
        uint256 payerKey;
        address payer;
        uint256 merchantKey;
        address merchant;
        uint256 agentKey;
        address agent;
        address revokedAgent;
        /// @dev False when no distinct agent key was supplied; the two mandate
        ///      scenarios are then skipped instead of reverting.
        bool agentUsable;
    }

    /// @dev One figure per seeded hold, in base units. `*Take` is what the
    ///      merchant or agent captures out of the hold above it.
    struct Plan {
        string label;
        uint256 untouched;
        uint256 partHold;
        uint256 partTake;
        uint256 captured;
        uint256 capturedTake;
        uint256 voided;
        uint256 reclaimable;
        uint256 agentHold;
        uint256 agentTake;
        uint256 revoked;
    }

    struct Seeded {
        uint256 untouched;
        uint256 partHold;
        uint256 captured;
        uint256 voided;
        uint256 reclaimable;
        uint256 agentHold;
        uint256 revoked;
    }

    /*//////////////////////////////////////////////////////////////
                               ENTRYPOINT
    //////////////////////////////////////////////////////////////*/

    function run() external {
        PreAuthVault vault = _vault();
        IERC20 token = IERC20(vault.token());
        Actors memory a = _actors();
        Plan memory p = _plan(a, token);

        uint64 expiry = uint64(block.timestamp)
            + uint64(vm.envOr("SEED_HOLD_DURATION_SECS", uint256(DEFAULT_HOLD_DURATION)));
        uint64 shortExpiry = uint64(block.timestamp)
            + uint64(vm.envOr("SEED_RECLAIM_DELAY_SECS", uint256(DEFAULT_RECLAIM_DELAY)));

        console2.log("");
        console2.log("=== Fiducia demo seed ===");
        console2.log("  vault   ", address(vault));
        console2.log("  profile ", p.label);
        console2.log("  payer   ", a.payer);
        console2.log("  merchant", a.merchant);
        if (a.agentUsable) {
            console2.log("  agent   ", a.agent);
        } else {
            console2.log("  agent    (none - set AGENT_PRIVATE_KEY to seed mandate states)");
        }
        console2.log("");

        // One approval for the whole run, sized exactly to the plan. Approving
        // `type(uint256).max` would be one transaction cheaper and is the habit
        // this project is arguing against.
        vm.startBroadcast(a.payerKey);
        token.approve(address(vault), _total(p, a.agentUsable));
        vm.stopBroadcast();
        console2.log("  approved", _total(p, a.agentUsable));

        Seeded memory ids = _openHolds(vault, a, p, expiry, shortExpiry);
        _settleHolds(vault, a, p, ids);
        _verify(vault, ids, a.agentUsable);
        _summarise(vault, ids, a);
    }

    /*//////////////////////////////////////////////////////////////
                              SEED PHASES
    //////////////////////////////////////////////////////////////*/

    /// @dev Every `authorize` the payer makes, in one broadcast window. Ids come
    ///      back from the call itself rather than being guessed from
    ///      `nextHoldId()`, so a concurrent hold opened by someone else between
    ///      two of our transactions cannot mislabel the summary.
    function _openHolds(
        PreAuthVault vault,
        Actors memory a,
        Plan memory p,
        uint64 expiry,
        uint64 shortExpiry
    ) internal returns (Seeded memory ids) {
        vm.startBroadcast(a.payerKey);
        ids.untouched = vault.authorize(a.merchant, p.untouched, expiry);
        ids.partHold = vault.authorize(a.merchant, p.partHold, expiry);
        ids.captured = vault.authorize(a.merchant, p.captured, expiry);
        ids.voided = vault.authorize(a.merchant, p.voided, expiry);
        // Deliberately short: this is the one that {SweepExpired} reclaims, and
        // `Reclaimed` is unreachable until wall-clock time has actually passed.
        ids.reclaimable = vault.authorize(a.merchant, p.reclaimable, shortExpiry);
        if (a.agentUsable) {
            ids.agentHold = vault.authorize(a.merchant, p.agentHold, expiry);
            ids.revoked = vault.authorize(a.merchant, p.revoked, expiry);
        }
        vm.stopBroadcast();

        console2.log("  hold", ids.untouched, "opened -> Active, untouched");
        console2.log("  hold", ids.partHold, "opened -> will be partially captured");
        console2.log("  hold", ids.captured, "opened -> will be captured and closed");
        console2.log("  hold", ids.voided, "opened -> will be voided");
        console2.log("  hold", ids.reclaimable, "opened -> short expiry, for SweepExpired");
        if (a.agentUsable) {
            console2.log("  hold", ids.agentHold, "opened -> will be captured by the agent");
            console2.log("  hold", ids.revoked, "opened -> guarded by a revoked mandate");
        }
    }

    /// @dev Merchant-side and agent-side settlement. Ordering matters: the agent
    ///      must capture under a live mandate *before* the merchant grants and
    ///      revokes the mandate for the second agent, because a mandate is keyed
    ///      `(merchant, agent)` — revoking the working agent's own mandate would
    ///      destroy the "granted and in use" state we just created.
    function _settleHolds(PreAuthVault vault, Actors memory a, Plan memory p, Seeded memory ids)
        internal
    {
        vm.startBroadcast(a.merchantKey);
        // Active with a capture against it: the hotel charged the minibar and
        // the rest of the deposit is still held.
        vault.capture(ids.partHold, p.partTake);
        // The checkout path: charge the real total, hand the rest back in the
        // same transaction, hold ends Captured.
        vault.captureAndClose(ids.captured, p.capturedTake);
        // Merchant walks away from the whole thing.
        vault.void(ids.voided);
        vm.stopBroadcast();

        console2.log("  captured", p.partTake, "from hold", ids.partHold);
        console2.log("  captured", p.capturedTake, "and closed hold", ids.captured);
        console2.log("  voided hold", ids.voided);

        if (!a.agentUsable) {
            console2.log("");
            console2.log("  SKIPPED: granted-mandate and revoked-mandate holds.");
            console2.log("  Set AGENT_PRIVATE_KEY to a third distinct key and re-run.");
            return;
        }

        // Scoped mandate: per-capture cap exactly the size of the capture we are
        // about to make, cumulative cap twice that, so the dashboard shows an
        // agent with real headroom left rather than an exhausted one.
        uint128 perCapture = uint128(p.agentTake);
        uint128 totalCap = uint128(p.agentTake * 2);
        uint64 mandateExpiry = vault.getHold(ids.agentHold).expiry;

        vm.startBroadcast(a.merchantKey);
        vault.grantMandate(a.agent, perCapture, totalCap, mandateExpiry);
        vm.stopBroadcast();
        console2.log("  granted mandate to agent: perCapture", perCapture, "total");
        console2.log("   ", totalCap);

        vm.startBroadcast(a.agentKey);
        vault.capture(ids.agentHold, p.agentTake);
        vm.stopBroadcast();
        console2.log("  agent captured", p.agentTake, "from hold", ids.agentHold);

        // The kill switch, exercised on a second agent so the live mandate above
        // survives. Grant then revoke in two transactions: the point of the
        // seed is that both events exist in the log.
        vm.startBroadcast(a.merchantKey);
        vault.grantMandate(a.revokedAgent, perCapture, totalCap, mandateExpiry);
        vault.revokeMandate(a.revokedAgent);
        vm.stopBroadcast();
        console2.log("  granted then REVOKED mandate for", a.revokedAgent);
    }

    /// @dev Read the seeded holds back. A seed script that reports success
    ///      without checking is a seed script that leaves a reviewer staring at
    ///      an empty table while we claim it is full.
    function _verify(PreAuthVault vault, Seeded memory ids, bool agentUsable) internal view {
        _expect(vault, ids.untouched, IPreAuthVault.HoldState.Active);
        _expect(vault, ids.partHold, IPreAuthVault.HoldState.Active);
        _expect(vault, ids.captured, IPreAuthVault.HoldState.Captured);
        _expect(vault, ids.voided, IPreAuthVault.HoldState.Voided);
        _expect(vault, ids.reclaimable, IPreAuthVault.HoldState.Active);
        if (agentUsable) {
            _expect(vault, ids.agentHold, IPreAuthVault.HoldState.Active);
            _expect(vault, ids.revoked, IPreAuthVault.HoldState.Active);
        }

        (uint256 balance, uint256 owed, bool healthy) = vault.solvency();
        if (!healthy) revert VaultInsolvent(balance, owed);
        console2.log("  solvency: healthy");
    }

    function _expect(PreAuthVault vault, uint256 id, IPreAuthVault.HoldState want) internal view {
        IPreAuthVault.HoldState got = vault.getHold(id).state;
        if (got != want) revert UnexpectedState(id, got, want);
    }

    /*//////////////////////////////////////////////////////////////
                             CONFIGURATION
    //////////////////////////////////////////////////////////////*/

    function _vault() internal view returns (PreAuthVault) {
        address addr = vm.envOr("PREAUTH_VAULT_ADDRESS", address(0));
        if (addr == address(0) || addr.code.length == 0) revert NoVaultConfigured(addr);

        PreAuthVault vault = PreAuthVault(addr);
        address configured = vm.envOr("TUSD8_ADDRESS", AevumConstants.TUSD8);
        if (vault.token() != configured) revert VaultTokenMismatch(vault.token(), configured);
        return vault;
    }

    function _actors() internal view returns (Actors memory a) {
        uint256 fallbackKey = vm.envUint("PRIVATE_KEY");

        a.payerKey = vm.envOr("PAYER_PRIVATE_KEY", fallbackKey);
        a.merchantKey = vm.envOr("MERCHANT_PRIVATE_KEY", fallbackKey);
        a.agentKey = vm.envOr("AGENT_PRIVATE_KEY", fallbackKey);

        a.payer = vm.addr(a.payerKey);
        a.merchant = vm.addr(a.merchantKey);
        a.agent = vm.addr(a.agentKey);

        if (a.payer == a.merchant) revert PayerIsMerchant(a.payer);

        // An agent that is the merchant cannot be mandated (`AgentIsMerchant`),
        // and one that is the payer would muddy the demo's story about least
        // privilege. Either way: skip rather than fail.
        a.agentUsable = a.agent != a.merchant && a.agent != a.payer;

        a.revokedAgent = vm.envOr(
            "REVOKED_AGENT_ADDRESS", vm.addr(uint256(keccak256(bytes(REVOKED_AGENT_LABEL))))
        );

        if (a.payer.balance == 0) revert ActorHasNoGas("payer", a.payer);
        if (a.merchant.balance == 0) revert ActorHasNoGas("merchant", a.merchant);
        if (a.agentUsable && a.agent.balance == 0) revert ActorHasNoGas("agent", a.agent);
    }

    /// @dev Pick the profile. Forced by `SEED_PROFILE` if set, otherwise the
    ///      most presentable one the payer's tUSD8 balance can cover.
    function _plan(Actors memory a, IERC20 token) internal view returns (Plan memory) {
        uint256 balance = token.balanceOf(a.payer);
        string memory forced = vm.envOr("SEED_PROFILE", string(""));

        if (_eq(forced, "demo")) return _afford(_demoPlan(), a, balance);
        if (_eq(forced, "small")) return _afford(_smallPlan(), a, balance);
        if (bytes(forced).length != 0) revert UnknownProfile(forced);

        Plan memory demo = _demoPlan();
        if (balance >= _total(demo, a.agentUsable)) return demo;
        return _afford(_smallPlan(), a, balance);
    }

    /// @dev Fail here, with the two numbers that matter, rather than three
    ///      transactions later inside an ERC-20's own revert. The faucet URL is
    ///      on {NotEnoughTokens}.
    function _afford(Plan memory p, Actors memory a, uint256 balance)
        internal
        pure
        returns (Plan memory)
    {
        uint256 need = _total(p, a.agentUsable);
        if (balance < need) revert NotEnoughTokens(a.payer, balance, need);
        return p;
    }

    /// @dev Hotel / retail scale. What the recorded walkthrough should use.
    function _demoPlan() internal pure returns (Plan memory) {
        return Plan({
            label: "demo (897.64 tUSD8)",
            untouched: AevumConstants.toUnits(120, 0),
            partHold: AevumConstants.toUnits(249, 50),
            partTake: AevumConstants.toUnits(75, 25),
            captured: AevumConstants.toUnits(49, 99),
            capturedTake: AevumConstants.toUnits(39, 99),
            voided: AevumConstants.toUnits(85, 40),
            reclaimable: AevumConstants.toUnits(18, 75),
            agentHold: AevumConstants.toUnits(310, 0),
            agentTake: AevumConstants.toUnits(100, 0),
            revoked: AevumConstants.toUnits(64, 0)
        });
    }

    /// @dev Fits inside a single 5 tUSD8 Discord faucet grant, so a fresh
    ///      clone can seed a complete demo without begging for tokens.
    function _smallPlan() internal pure returns (Plan memory) {
        return Plan({
            label: "small (4.37 tUSD8)",
            untouched: AevumConstants.toUnits(1, 20),
            partHold: AevumConstants.toUnits(0, 95),
            partTake: AevumConstants.toUnits(0, 40),
            captured: AevumConstants.toUnits(0, 49),
            capturedTake: AevumConstants.toUnits(0, 39),
            voided: AevumConstants.toUnits(0, 75),
            reclaimable: AevumConstants.toUnits(0, 18),
            agentHold: AevumConstants.toUnits(0, 62),
            agentTake: AevumConstants.toUnits(0, 25),
            revoked: AevumConstants.toUnits(0, 18)
        });
    }

    function _total(Plan memory p, bool agentUsable) internal pure returns (uint256) {
        uint256 sum = p.untouched + p.partHold + p.captured + p.voided + p.reclaimable;
        if (agentUsable) sum += p.agentHold + p.revoked;
        return sum;
    }

    /*//////////////////////////////////////////////////////////////
                                 OUTPUT
    //////////////////////////////////////////////////////////////*/

    function _summarise(PreAuthVault vault, Seeded memory ids, Actors memory a) internal view {
        string memory explorer = vm.envOr("AEVUM_EXPLORER_URL", DEFAULT_EXPLORER);
        IPreAuthVault.Stats memory s = vault.stats();

        console2.log("");
        console2.log("--------------------------------------------------------");
        console2.log("  seeded holds (state as of this block)");
        _row("Active, untouched        ", ids.untouched);
        _row("Active, part-captured    ", ids.partHold);
        _row("Captured                 ", ids.captured);
        _row("Voided                   ", ids.voided);
        _row("Active, expiring shortly ", ids.reclaimable);
        if (a.agentUsable) {
            _row("Active, agent-captured   ", ids.agentHold);
            _row("Active, mandate revoked  ", ids.revoked);
        }
        console2.log("");
        console2.log("  holds opened   ", s.holdsOpened);
        console2.log("  total captured ", s.totalCaptured);
        console2.log("  agent captured ", s.totalAgentCaptured);
        console2.log("  total returned ", s.totalReturned);
        console2.log("  still held     ", vault.totalHeld());
        console2.log("");
        console2.log(
            "  vault ->", string.concat(explorer, "/address/", vm.toString(address(vault)))
        );
        console2.log("  payer ->", string.concat(explorer, "/address/", vm.toString(a.payer)));
        console2.log("");
        console2.log("  NEXT: wait for hold", ids.reclaimable, "to expire, then run");
        console2.log(
            "    forge script contracts/script/SweepExpired.s.sol --rpc-url aevum --broadcast"
        );
        console2.log("  to reach the Reclaimed state. Until then no hold is Reclaimed,");
        console2.log("  because that state is a function of wall-clock time, not of a call.");
        console2.log("--------------------------------------------------------");
        console2.log("");
    }

    function _row(string memory label, uint256 id) internal pure {
        console2.log(string.concat("    #", vm.toString(id), "  ", label));
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
