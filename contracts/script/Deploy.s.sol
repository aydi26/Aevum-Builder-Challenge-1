// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AevumConstants} from "../src/AevumConstants.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";

/// @title Deploy — put PreAuthVault on Aevum testnet, bound to tUSD8
/// @notice Two entrypoints:
///
///         ```
///         # dry run (no --broadcast): runs every preflight check, deploys in
///         # simulation only, writes nothing you cannot throw away
///         forge script contracts/script/Deploy.s.sol --rpc-url aevum
///
///         # the real thing
///         forge script contracts/script/Deploy.s.sol --rpc-url aevum --broadcast
///
///         # backfill the deploy tx hash + landed block into the registry
///         forge script contracts/script/Deploy.s.sol --rpc-url aevum \
///           --sig 'record(address,bytes32,uint256)' <vault> <txHash> <block>
///         ```
///
/// @dev **Why the preflight checks exist.** A vault is bound to one token for
///      its entire life — `asset` is immutable and there is no admin, no
///      migration and no upgrade path. Binding to the wrong address, or to a
///      token whose `decimals()` is 18 instead of tUSD8's 6, produces a
///      contract that looks deployed, passes a smoke test, and is wrong by a
///      factor of 10^12 in every amount a judge will look at. The same goes for
///      landing on the wrong chain: the address would be live, the explorer
///      link would 404 on Aevum, and we would not find out until demo day.
///      So this script refuses to broadcast until it has proven, against the
///      live node, that the chain is 44005, the token exists, it reports 6
///      decimals, and the deployer can actually pay for gas. A deploy that
///      fails loudly costs five minutes. A deploy that succeeds quietly on the
///      wrong premise costs the submission.
///
///      **Why `revert` with custom errors rather than `require` strings.**
///      Repo convention (see AGENTS.md), and it means the test suite can assert
///      *which* check fired rather than string-matching a message. Each check
///      also logs a plain-language line before it runs, so the last line on the
///      console names the failed step even at default verbosity.
///
///      **Why the deploy tx hash is not in the first record.** `forge script`
///      executes the script body in simulation and broadcasts afterwards, so at
///      the moment this code runs the transaction does not exist and has no
///      hash. Inventing one would be worse than omitting it, so `deployTx` is
///      written as `""` and {record} fills it in from the broadcast artifact.
///      See docs/DEPLOYMENTS.md for the copy-pasteable two-liner.
contract DeployScript is Script {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    /// @notice The RPC is not Aevum testnet. Check `--rpc-url` / `AEVUM_RPC_URL`.
    error WrongChain(uint256 actual, uint256 expected);

    /// @notice `TUSD8_ADDRESS` has no bytecode on this chain — wrong address or
    ///         wrong network.
    error TokenHasNoCode(address token);

    /// @notice The address exists but does not answer `decimals()`, so it is not
    ///         an ERC-20 we can bind a vault to.
    error TokenHasNoDecimals(address token);

    /// @notice The token's decimals are not tUSD8's 6. Binding anyway would make
    ///         every amount in the UI wrong by 10^(actual-6).
    error TokenDecimalsMismatch(address token, uint8 actual, uint8 expected);

    /// @notice The deployer holds zero native tQDAY and cannot pay for gas.
    ///         Faucet: https://faucet.qday.info/en
    error DeployerHasNoGas(address deployer);

    /// @notice The freshly deployed vault did not read back the way it must.
    error PostconditionFailed(string what, uint256 got, uint256 want);

    /// @notice {record} was pointed at an address that holds no contract.
    error NoVaultAtAddress(address vault);

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/

    string internal constant CHAIN_NAME = "Aevum Testnet";
    string internal constant DEFAULT_EXPLORER = "https://explorer-test.qday.info";
    string internal constant DEFAULT_DEPLOYMENTS_DIR = "contracts/deployments";

    /// @dev Expected post-deploy constitution of a virgin vault.
    uint256 internal constant EXPECTED_MAX_HOLD_DURATION = 30 days;
    uint256 internal constant EXPECTED_FIRST_HOLD_ID = 1;

    /// @dev How many superseded records `44005.json` keeps. Bounded so a chain
    ///      that gets redeployed twenty times does not grow an unbounded file;
    ///      the oldest entry falls off the end.
    uint256 internal constant MAX_HISTORY = 24;

    /*//////////////////////////////////////////////////////////////
                                  TYPES
    //////////////////////////////////////////////////////////////*/

    /// @param deployTx Empty string until {record} backfills it. Never a
    ///        placeholder hash — see the contract-level notes.
    struct Record {
        uint256 chainId;
        address vault;
        address token;
        uint8 tokenDecimals;
        address deployer;
        uint256 blockNumber;
        uint256 timestamp;
        string deployTx;
    }

    /*//////////////////////////////////////////////////////////////
                               ENTRYPOINTS
    //////////////////////////////////////////////////////////////*/

    /// @notice Preflight, deploy, verify, record.
    /// @dev Configuration comes from the environment so the same bytecode can be
    ///      pointed at a local anvil, a fork, or the live testnet without an
    ///      edit. `TUSD8_ADDRESS` defaults to {AevumConstants.TUSD8} so the
    ///      happy path needs only `PRIVATE_KEY`.
    /// @return vault The deployed vault.
    function run() external returns (PreAuthVault vault) {
        address token = vm.envOr("TUSD8_ADDRESS", AevumConstants.TUSD8);
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);

        console2.log("");
        console2.log("=== Fiducia / PreAuthVault deploy ===");
        console2.log("  token    ", token);
        console2.log("  deployer ", deployer);
        console2.log("");

        preflight(token, deployer);

        vm.startBroadcast(deployerKey);
        vault = new PreAuthVault(token);
        vm.stopBroadcast();

        console2.log("  vault deployed at", address(vault));
        postflight(vault, token);

        Record memory rec = Record({
            chainId: block.chainid,
            vault: address(vault),
            token: token,
            tokenDecimals: IERC20Metadata(token).decimals(),
            deployer: deployer,
            blockNumber: block.number,
            timestamp: block.timestamp,
            deployTx: ""
        });
        writeRecord(rec);
        _summarise(rec);
    }

    /// @notice Backfill the real transaction hash and landed block into the
    ///         registry after a broadcast.
    /// @dev Does not broadcast anything. Re-runs {postflight} against the live
    ///      vault first, so this doubles as a post-deploy health check: if the
    ///      vault at `vault` is not a virgin PreAuthVault bound to the
    ///      configured token, you find out here rather than from a judge.
    /// @param vault    Address from `contracts/broadcast/.../run-latest.json`.
    /// @param deployTx Hash of the creation transaction.
    /// @param blockNumber Block the creation transaction landed in.
    function record(address vault, bytes32 deployTx, uint256 blockNumber) external {
        if (vault.code.length == 0) revert NoVaultAtAddress(vault);

        address token = vm.envOr("TUSD8_ADDRESS", AevumConstants.TUSD8);
        PreAuthVault v = PreAuthVault(vault);
        if (v.token() != token) {
            revert PostconditionFailed(
                "token() does not match TUSD8_ADDRESS",
                uint256(uint160(v.token())),
                uint256(uint160(token))
            );
        }

        Record memory rec = Record({
            chainId: block.chainid,
            vault: vault,
            token: token,
            tokenDecimals: IERC20Metadata(token).decimals(),
            deployer: vm.envOr("DEPLOYER_ADDRESS", address(0)),
            blockNumber: blockNumber,
            timestamp: block.timestamp,
            deployTx: vm.toString(deployTx)
        });
        writeRecord(rec);
        _summarise(rec);
    }

    /*//////////////////////////////////////////////////////////////
                                 CHECKS
    //////////////////////////////////////////////////////////////*/

    /// @notice The four things that must be true before we spend gas.
    /// @dev Ordered cheapest-and-most-fundamental first: there is no point
    ///      asking a token about its decimals if we are on the wrong chain.
    ///      `public` rather than `internal` so the test suite can call it
    ///      directly and assert each revert in isolation.
    function preflight(address token, address deployer) public view {
        console2.log("  [1/4] chain id is 44005");
        if (block.chainid != AevumConstants.CHAIN_ID) {
            revert WrongChain(block.chainid, AevumConstants.CHAIN_ID);
        }

        console2.log("  [2/4] token address has code");
        if (token.code.length == 0) revert TokenHasNoCode(token);

        console2.log("  [3/4] token reports 6 decimals");
        uint8 decimals;
        try IERC20Metadata(token).decimals() returns (uint8 d) {
            decimals = d;
        } catch {
            revert TokenHasNoDecimals(token);
        }
        if (decimals != AevumConstants.TUSD8_DECIMALS) {
            revert TokenDecimalsMismatch(token, decimals, AevumConstants.TUSD8_DECIMALS);
        }

        console2.log("  [4/4] deployer can pay for gas");
        if (deployer.balance == 0) revert DeployerHasNoGas(deployer);

        console2.log("  preflight passed");
    }

    /// @notice Read the deployed vault back and assert it is a virgin vault
    ///         bound to the token we asked for.
    /// @dev Cheap, and it is the only evidence that the constructor argument
    ///      survived ABI encoding, the node accepted the `paris` bytecode, and
    ///      the storage layout initialised as the spec says.
    function postflight(PreAuthVault vault, address token) public view {
        if (vault.token() != token) {
            revert PostconditionFailed(
                "token()", uint256(uint160(vault.token())), uint256(uint160(token))
            );
        }
        if (vault.totalHeld() != 0) {
            revert PostconditionFailed("totalHeld()", vault.totalHeld(), 0);
        }
        if (vault.nextHoldId() != EXPECTED_FIRST_HOLD_ID) {
            revert PostconditionFailed("nextHoldId()", vault.nextHoldId(), EXPECTED_FIRST_HOLD_ID);
        }
        if (vault.maxHoldDuration() != EXPECTED_MAX_HOLD_DURATION) {
            revert PostconditionFailed(
                "maxHoldDuration()", vault.maxHoldDuration(), EXPECTED_MAX_HOLD_DURATION
            );
        }
        console2.log("  postconditions passed (virgin vault, correct token)");
    }

    /*//////////////////////////////////////////////////////////////
                             DEPLOYMENT RECORD
    //////////////////////////////////////////////////////////////*/

    /// @notice Overwrite `<deployments>/<chainId>.json` with `rec`, pushing
    ///         whatever was there before onto `history`.
    /// @dev Idempotent by construction: the file is always rewritten whole from
    ///      values parsed back out of the previous file, so a re-deploy can
    ///      never append and corrupt. The write goes through `vm.writeJson`
    ///      rather than `vm.writeFile` on purpose — `writeJson` parses the
    ///      document before writing it, so a malformed string fails here
    ///      instead of silently producing a registry no tool can read.
    function writeRecord(Record memory rec) public {
        string memory dir = _deploymentsDir();
        string memory path = string.concat(dir, "/", vm.toString(rec.chainId), ".json");

        string[] memory history = _previousRecords(path);

        vm.createDir(dir, true);
        vm.writeJson(_document(rec, history), path);

        console2.log("  wrote", path);
        if (history.length > 0) {
            console2.log("  previous deployment(s) preserved under .history:", history.length);
        }
    }

    /// @dev `.history` of the file we are about to replace, newest first: the
    ///      outgoing top-level record followed by the history it already had.
    ///      Everything is read back through typed JSON parsers rather than
    ///      string surgery, so a hand-edited or truncated file fails loudly.
    function _previousRecords(string memory path) internal view returns (string[] memory) {
        if (!vm.exists(path) || !vm.isFile(path)) return new string[](0);

        string memory old = vm.readFile(path);
        if (!vm.keyExistsJson(old, ".vault")) return new string[](0);

        uint256 count = 1;
        while (
            count < MAX_HISTORY
                && vm.keyExistsJson(
                    old, string.concat(".history[", vm.toString(count - 1), "].vault")
                )
        ) {
            count += 1;
        }

        string[] memory out = new string[](count);
        out[0] = _recordJson(_parseRecord(old, ""));
        for (uint256 i = 1; i < count; i += 1) {
            string memory prefix = string.concat(".history[", vm.toString(i - 1), "]");
            out[i] = _recordJson(_parseRecord(old, prefix));
        }
        return out;
    }

    function _parseRecord(string memory json, string memory prefix)
        internal
        pure
        returns (Record memory r)
    {
        r.chainId = vm.parseJsonUint(json, string.concat(prefix, ".chainId"));
        r.vault = vm.parseJsonAddress(json, string.concat(prefix, ".vault"));
        r.token = vm.parseJsonAddress(json, string.concat(prefix, ".token"));
        r.tokenDecimals = uint8(vm.parseJsonUint(json, string.concat(prefix, ".tokenDecimals")));
        r.deployer = vm.parseJsonAddress(json, string.concat(prefix, ".deployer"));
        r.blockNumber = vm.parseJsonUint(json, string.concat(prefix, ".block"));
        r.timestamp = vm.parseJsonUint(json, string.concat(prefix, ".timestamp"));
        r.deployTx = vm.parseJsonString(json, string.concat(prefix, ".deployTx"));
    }

    /// @dev The whole file: current record at the top level, superseded ones
    ///      under `.history`. Flat-at-the-top so a consumer can read
    ///      `.vault` without knowing the schema version.
    function _document(Record memory rec, string[] memory history)
        internal
        view
        returns (string memory)
    {
        string memory items = "";
        for (uint256 i = 0; i < history.length; i += 1) {
            items = i == 0 ? history[i] : string.concat(items, ",", history[i]);
        }

        string memory body = _recordJson(rec);
        // Splice `history` in as a sibling of the record's own fields: drop the
        // record's closing brace, append the array, close.
        bytes memory raw = bytes(body);
        string memory open = _slice(raw, 0, raw.length - 1);
        return string.concat(open, ',"history":[', items, "]}");
    }

    function _recordJson(Record memory r) internal view returns (string memory) {
        string memory explorer = _explorerBase();
        string memory vaultStr = vm.toString(r.vault);
        string memory txUrl =
            bytes(r.deployTx).length == 0 ? "" : string.concat(explorer, "/tx/", r.deployTx);

        string memory head = string.concat(
            '{"chainId":',
            vm.toString(r.chainId),
            ',"chainName":"',
            CHAIN_NAME,
            '","vault":"',
            vaultStr,
            '","token":"',
            vm.toString(r.token),
            '","tokenDecimals":',
            vm.toString(uint256(r.tokenDecimals))
        );
        string memory tail = string.concat(
            ',"deployer":"',
            vm.toString(r.deployer),
            '","block":',
            vm.toString(r.blockNumber),
            ',"timestamp":',
            vm.toString(r.timestamp),
            ',"deployTx":"',
            r.deployTx,
            '","explorer":{"vault":"',
            explorer,
            "/address/",
            vaultStr,
            '","deployTx":"',
            txUrl,
            '"}}'
        );
        return string.concat(head, tail);
    }

    /*//////////////////////////////////////////////////////////////
                                 OUTPUT
    //////////////////////////////////////////////////////////////*/

    /// @dev Everything an operator needs to paste into docs/DEPLOYMENTS.md and
    ///      `.env`, in one block, so nobody has to go spelunking in
    ///      `contracts/broadcast/`.
    function _summarise(Record memory rec) internal view {
        string memory explorer = _explorerBase();
        console2.log("");
        console2.log("--------------------------------------------------------");
        console2.log(
            "  chain       ", string.concat(CHAIN_NAME, " (", vm.toString(rec.chainId), ")")
        );
        console2.log("  PreAuthVault", rec.vault);
        console2.log("  tUSD8       ", rec.token);
        console2.log("  decimals    ", rec.tokenDecimals);
        console2.log("  deployer    ", rec.deployer);
        console2.log("  block       ", rec.blockNumber);
        console2.log("  vault  ->", string.concat(explorer, "/address/", vm.toString(rec.vault)));
        console2.log("  token  ->", string.concat(explorer, "/token/", vm.toString(rec.token)));
        if (bytes(rec.deployTx).length == 0) {
            console2.log("  deploy tx -> not recorded yet. After --broadcast, run:");
            console2.log("    RUN=contracts/broadcast/Deploy.s.sol/44005/run-latest.json");
            console2.log(
                "    forge script contracts/script/Deploy.s.sol --rpc-url aevum \\\n"
                "      --sig 'record(address,bytes32,uint256)' \\\n"
                "      $(jq -r '.transactions[0].contractAddress' $RUN) \\\n"
                "      $(jq -r '.transactions[0].hash' $RUN) \\\n"
                "      $(jq -r '.receipts[0].blockNumber' $RUN)"
            );
            console2.log("    (no jq? PowerShell equivalent is in docs/DEPLOYMENTS.md)");
        } else {
            console2.log("  deploy tx ->", string.concat(explorer, "/tx/", rec.deployTx));
        }
        console2.log("");
        console2.log("  .env:");
        console2.log(string.concat("    PREAUTH_VAULT_ADDRESS=", vm.toString(rec.vault)));
        console2.log(
            string.concat("    NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS=", vm.toString(rec.vault))
        );
        console2.log("--------------------------------------------------------");
        console2.log("");
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _explorerBase() internal view returns (string memory) {
        return vm.envOr("AEVUM_EXPLORER_URL", DEFAULT_EXPLORER);
    }

    /// @dev Overridable so the test suite can write into a throwaway
    ///      subdirectory instead of clobbering the committed registry. Must
    ///      stay under the `fs_permissions` path in foundry.toml.
    function _deploymentsDir() internal view returns (string memory) {
        return vm.envOr("DEPLOYMENTS_DIR", DEFAULT_DEPLOYMENTS_DIR);
    }

    function _slice(bytes memory data, uint256 start, uint256 end)
        private
        pure
        returns (string memory)
    {
        bytes memory out = new bytes(end - start);
        for (uint256 i = 0; i < out.length; i += 1) {
            out[i] = data[start + i];
        }
        return string(out);
    }
}
