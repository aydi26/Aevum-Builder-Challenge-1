// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {AevumConstants} from "../src/AevumConstants.sol";
import {IPreAuthVault} from "../src/interfaces/IPreAuthVault.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";

/// @title SweepExpired — reclaim every expired hold, from an address with no
///        stake in any of them
/// @notice Walks `1..nextHoldId()-1`, and for each hold that is still `Active`
///         with `block.timestamp >= expiry`, calls `reclaim(id)`.
///
///         ```
///         # see what it would do, change nothing
///         forge script contracts/script/SweepExpired.s.sol --rpc-url aevum
///
///         # actually sweep
///         forge script contracts/script/SweepExpired.s.sol --rpc-url aevum --broadcast
///         ```
///
/// @dev **This script is the proof, not just a utility.** `reclaim` is
///      permissionless by design: funds go only to the hold's recorded payer, so
///      a third party who calls it gains nothing except the gas bill. That claim
///      is easy to make in a README and easy to get wrong in a contract, so run
///      this from `SWEEPER_PRIVATE_KEY` — a key that is neither the payer nor
///      the merchant nor the agent of any hold on the vault. A successful sweep
///      from a stranger's address, visible on the explorer, is what turns "no
///      payer can ever be stranded" from a promise into a transaction.
///
///      The script refuses to run when the sweeper is the deployer-fallback key
///      *and* `SWEEPER_PRIVATE_KEY` was not set, unless `SWEEP_ALLOW_INSIDER=true`
///      — not because it would fail, but because sweeping from an insider key
///      proves nothing and we would rather notice before the demo than after.
///
///      It also deliberately does **not** batch. Each `reclaim` is its own
///      transaction with its own explorer link, which is what a reviewer can
///      click. A multicall would be cheaper and less convincing.
contract SweepExpiredScript is Script {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    /// @notice `PREAUTH_VAULT_ADDRESS` is unset or holds no contract.
    error NoVaultConfigured(address vault);

    /// @notice The sweeper has no native tQDAY. Faucet: https://faucet.qday.info/en
    error SweeperHasNoGas(address sweeper);

    /// @notice No distinct `SWEEPER_PRIVATE_KEY` was supplied, so the sweep
    ///         would run from the project's own key and demonstrate nothing.
    ///         Set one, or set `SWEEP_ALLOW_INSIDER=true` to override.
    error SweeperIsInsider(address sweeper);

    /// @notice A hold we just reclaimed did not end up `Reclaimed`.
    error ReclaimDidNotStick(uint256 id, IPreAuthVault.HoldState state);

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/

    string internal constant DEFAULT_EXPLORER = "https://explorer-test.qday.info";

    /// @dev Upper bound on ids scanned in one run. The vault's id space is
    ///      unbounded; a script that walks it is not, and silently taking
    ///      minutes is worse than saying "raise SWEEP_MAX_SCAN".
    uint256 internal constant DEFAULT_MAX_SCAN = 512;

    /*//////////////////////////////////////////////////////////////
                               ENTRYPOINT
    //////////////////////////////////////////////////////////////*/

    function run() external {
        PreAuthVault vault = _vault();
        uint256 sweeperKey = _sweeperKey();
        address sweeper = vm.addr(sweeperKey);
        if (sweeper.balance == 0) revert SweeperHasNoGas(sweeper);

        uint256 next = vault.nextHoldId();
        uint256 maxScan = vm.envOr("SWEEP_MAX_SCAN", DEFAULT_MAX_SCAN);
        uint256 last = next - 1;
        uint256 first = last > maxScan ? last - maxScan + 1 : 1;

        console2.log("");
        console2.log("=== Fiducia expired-hold sweep ===");
        console2.log("  vault  ", address(vault));
        console2.log("  sweeper", sweeper);
        console2.log("  scanning ids", first, "..", last);
        console2.log("  now    ", block.timestamp);
        console2.log("");

        uint256[] memory expired = _findExpired(vault, first, last);
        if (expired.length == 0) {
            console2.log("  nothing to sweep: no Active hold has reached its expiry.");
            console2.log("  (seed one with SeedDemo.s.sol and wait SEED_RECLAIM_DELAY_SECS)");
            console2.log("");
            return;
        }

        uint256 returned = 0;
        for (uint256 i = 0; i < expired.length; i += 1) {
            uint256 id = expired[i];
            uint128 refund = vault.remaining(id);

            // One transaction per hold, on purpose. See the contract notes.
            vm.broadcast(sweeperKey);
            vault.reclaim(id);

            IPreAuthVault.Hold memory hold = vault.getHold(id);
            if (hold.state != IPreAuthVault.HoldState.Reclaimed) {
                revert ReclaimDidNotStick(id, hold.state);
            }

            returned += refund;
            console2.log("  reclaimed hold", id);
            console2.log("    returned", refund, "to", hold.payer);
        }

        _summarise(vault, sweeper, expired.length, returned);
    }

    /*//////////////////////////////////////////////////////////////
                                 SCANNING
    //////////////////////////////////////////////////////////////*/

    /// @dev Two passes: count, then collect. Solidity has no growable memory
    ///      array and over-allocating `last - first + 1` slots for a vault with
    ///      thousands of holds is wasteful enough to matter in a script that
    ///      already does one `eth_call` per id.
    function _findExpired(PreAuthVault vault, uint256 first, uint256 last)
        internal
        view
        returns (uint256[] memory)
    {
        uint256 count = 0;
        for (uint256 id = first; id <= last; id += 1) {
            if (_isSweepable(vault, id)) count += 1;
        }

        uint256[] memory out = new uint256[](count);
        uint256 n = 0;
        for (uint256 id = first; id <= last; id += 1) {
            if (_isSweepable(vault, id)) {
                out[n] = id;
                n += 1;
            }
        }
        return out;
    }

    /// @dev `Active` and at or past expiry — exactly the precondition `reclaim`
    ///      enforces on-chain, checked here so the script never sends a
    ///      transaction it knows will revert.
    function _isSweepable(PreAuthVault vault, uint256 id) internal view returns (bool) {
        IPreAuthVault.Hold memory hold = vault.getHold(id);
        if (hold.state != IPreAuthVault.HoldState.Active) return false;
        return block.timestamp >= hold.expiry;
    }

    /*//////////////////////////////////////////////////////////////
                             CONFIGURATION
    //////////////////////////////////////////////////////////////*/

    function _vault() internal view returns (PreAuthVault) {
        address addr = vm.envOr("PREAUTH_VAULT_ADDRESS", address(0));
        if (addr == address(0) || addr.code.length == 0) revert NoVaultConfigured(addr);
        return PreAuthVault(addr);
    }

    /// @dev Prefers `SWEEPER_PRIVATE_KEY`. Falls back to `PRIVATE_KEY` only
    ///      behind an explicit opt-in, because the whole point of the script is
    ///      that the caller is a stranger to the hold.
    function _sweeperKey() internal view returns (uint256) {
        uint256 insider = vm.envUint("PRIVATE_KEY");
        uint256 key = vm.envOr("SWEEPER_PRIVATE_KEY", insider);
        if (key == insider && !vm.envOr("SWEEP_ALLOW_INSIDER", false)) {
            revert SweeperIsInsider(vm.addr(key));
        }
        return key;
    }

    /*//////////////////////////////////////////////////////////////
                                 OUTPUT
    //////////////////////////////////////////////////////////////*/

    function _summarise(PreAuthVault vault, address sweeper, uint256 swept, uint256 returned)
        internal
        view
    {
        string memory explorer = vm.envOr("AEVUM_EXPLORER_URL", DEFAULT_EXPLORER);
        IPreAuthVault.Stats memory s = vault.stats();

        console2.log("");
        console2.log("--------------------------------------------------------");
        console2.log("  holds swept this run ", swept);
        console2.log("  tUSD8 returned (base)", returned);
        console2.log("  holds reclaimed, all time", s.holdsReclaimed);
        console2.log("  still held           ", vault.totalHeld());
        console2.log("");
        console2.log("  Every tUSD8 above went to each hold's recorded payer.");
        console2.log("  The sweeper received nothing and paid the gas:");
        console2.log("   ", string.concat(explorer, "/address/", vm.toString(sweeper)));
        console2.log("--------------------------------------------------------");
        console2.log("");
    }
}
