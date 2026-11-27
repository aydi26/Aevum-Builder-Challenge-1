// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {AevumConstants} from "../src/AevumConstants.sol";
import {PreAuthVault} from "../src/PreAuthVault.sol";
import {DeployScript} from "../script/Deploy.s.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";

/// @dev Code, `decimals()`, nothing else. Exists to prove the decimals check
///      fires on a token that is otherwise perfectly callable — the realistic
///      failure is not "wrong address", it is "right-looking address, 18
///      decimals", because that one deploys successfully and is then wrong by
///      10^12 in every number a judge will look at.
contract EighteenDecimalToken {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}

/// @dev Has code but no `decimals()` and no fallback, so the staticcall reverts.
contract NotAToken {
    uint256 public slot;
}

/// @title DeployScript tests
/// @notice The deploy script is the one piece of this repo that runs exactly
///         once, against real money-shaped state, with an audience watching. It
///         gets the same treatment as the vault: every guard asserted, every
///         revert path named.
///
/// @dev ## Why this suite looks the way it does
///
///      Configuration reaches the script through `vm.env*`, because that is how
///      it is invoked in production — a test that bypassed the environment would
///      pass while the real command read a stale `.env`.
///
///      But **`forge test` runs the test functions of one contract
///      concurrently**, and two things these tests touch are process-global
///      rather than EVM state, so they are not rolled back or isolated between
///      tests: the environment written by `vm.setEnv`, and the registry file
///      written by `vm.writeJson`. Mutating either inside a test function makes
///      the suite fail nondeterministically — observed here as
///      `failed parsing JSON: trailing characters`, two tests interleaving
///      writes to one file.
///
///      So the environment is written **once, in `setUp`, and never again**, and
///      every variation a test needs is expressed as EVM state instead, which
///      Foundry does snapshot per test:
///
///      - wrong token decimals → `vm.etch` 18-decimal code at the token address
///      - token with no code    → `vm.etch` empty code
///      - wrong chain           → `vm.chainId`
///      - broke deployer        → `vm.deal(deployer, 0)`
///
///      The registry file is keyed by chain id, so tests that write one use
///      *different* chain ids and therefore different files. The single test
///      that must write `44005.json` is the only test that touches it, and it
///      covers the whole write/backfill/history sequence in order.
///
///      `TUSD8_ADDRESS` is pinned to {AevumConstants.TUSD8} with the mock's
///      bytecode etched underneath, which is also the exact configuration the
///      lead will broadcast.
contract DeployTest is Test {
    DeployScript internal script;
    MockTUSD8 internal token;

    uint256 internal constant DEPLOYER_KEY = 0xA11CE;
    address internal deployer;

    string internal constant TEST_DEPLOYMENTS_DIR = "contracts/deployments/.forge-test";
    string internal constant EXPLORER = "https://explorer-test.qday.info";

    /// @dev Fake chain ids for the record-writing unit tests, so each gets its
    ///      own `<id>.json` and cannot race the others. Nothing on-chain cares.
    uint256 internal constant HISTORY_TEST_CHAIN = 990_001;
    uint256 internal constant TXURL_TEST_CHAIN = 990_002;

    function setUp() public {
        script = new DeployScript();
        token = new MockTUSD8();
        deployer = vm.addr(DEPLOYER_KEY);

        // Put the mock's runtime code at the canonical tUSD8 address. `decimals()`
        // on MockTUSD8 is `pure`, so it answers 6 without any storage behind it.
        vm.etch(AevumConstants.TUSD8, address(token).code);

        vm.chainId(AevumConstants.CHAIN_ID);
        vm.deal(deployer, 1 ether);

        // Written once. See the contract-level note before adding a `setEnv`
        // anywhere below this line.
        vm.setEnv("PRIVATE_KEY", vm.toString(bytes32(DEPLOYER_KEY)));
        vm.setEnv("TUSD8_ADDRESS", vm.toString(AevumConstants.TUSD8));
        vm.setEnv("DEPLOYER_ADDRESS", vm.toString(deployer));
        vm.setEnv("AEVUM_EXPLORER_URL", EXPLORER);
        vm.setEnv("DEPLOYMENTS_DIR", TEST_DEPLOYMENTS_DIR);
    }

    /*//////////////////////////////////////////////////////////////
                           PREFLIGHT — PASSES
    //////////////////////////////////////////////////////////////*/

    function test_preflight_passesOnAevumWithRealTusd8Shape() public view {
        script.preflight(AevumConstants.TUSD8, deployer);
        script.preflight(address(token), deployer);
    }

    /*//////////////////////////////////////////////////////////////
                           PREFLIGHT — REVERTS
    //////////////////////////////////////////////////////////////*/

    /// @dev The check that stops us publishing an address that does not exist on
    ///      the chain a judge will open.
    function test_preflight_revertsOnWrongChainId() public {
        vm.chainId(1);
        vm.expectRevert(
            abi.encodeWithSelector(DeployScript.WrongChain.selector, 1, AevumConstants.CHAIN_ID)
        );
        script.preflight(address(token), deployer);
    }

    function test_preflight_revertsWhenTokenHasNoCode() public {
        address empty = makeAddr("not-a-contract");
        vm.expectRevert(abi.encodeWithSelector(DeployScript.TokenHasNoCode.selector, empty));
        script.preflight(empty, deployer);
    }

    function test_preflight_revertsWhenTokenHasNoDecimalsFunction() public {
        address notAToken = address(new NotAToken());
        vm.expectRevert(abi.encodeWithSelector(DeployScript.TokenHasNoDecimals.selector, notAToken));
        script.preflight(notAToken, deployer);
    }

    /// @dev The 10^12 trap, as a deploy-time guard rather than a UI bug.
    function test_preflight_revertsOnWrongDecimals() public {
        address wrong = address(new EighteenDecimalToken());
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.TokenDecimalsMismatch.selector,
                wrong,
                uint8(18),
                AevumConstants.TUSD8_DECIMALS
            )
        );
        script.preflight(wrong, deployer);
    }

    function test_preflight_revertsWhenDeployerHasNoGas() public {
        address broke = makeAddr("no-gas");
        vm.expectRevert(abi.encodeWithSelector(DeployScript.DeployerHasNoGas.selector, broke));
        script.preflight(address(token), broke);
    }

    /// @dev Checks run cheapest-and-most-fundamental first, so a run that is
    ///      wrong about *everything* reports the chain rather than the token.
    ///      Pinned because a reordering would send the operator chasing the
    ///      wrong problem.
    function test_preflight_chainIsCheckedBeforeToken() public {
        vm.chainId(31337);
        vm.expectRevert(
            abi.encodeWithSelector(DeployScript.WrongChain.selector, 31337, AevumConstants.CHAIN_ID)
        );
        script.preflight(makeAddr("not-a-contract"), makeAddr("no-gas"));
    }

    function testFuzz_preflight_revertsOnAnyChainButAevum(uint64 chainId) public {
        vm.assume(chainId != AevumConstants.CHAIN_ID);
        vm.assume(chainId != 0);
        vm.chainId(chainId);
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.WrongChain.selector, chainId, AevumConstants.CHAIN_ID
            )
        );
        script.preflight(address(token), deployer);
    }

    function testFuzz_preflight_revertsOnAnyDecimalsButSix(uint8 decimals) public {
        vm.assume(decimals != AevumConstants.TUSD8_DECIMALS);
        address wrong = address(new EighteenDecimalToken());
        vm.mockCall(wrong, abi.encodeWithSignature("decimals()"), abi.encode(decimals));
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.TokenDecimalsMismatch.selector,
                wrong,
                decimals,
                AevumConstants.TUSD8_DECIMALS
            )
        );
        script.preflight(wrong, deployer);
    }

    /*//////////////////////////////////////////////////////////////
                          POSTFLIGHT — REVERTS
    //////////////////////////////////////////////////////////////*/

    function test_postflight_revertsOnTokenMismatch() public {
        PreAuthVault vault = new PreAuthVault(address(token));
        address other = address(new MockTUSD8());
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.PostconditionFailed.selector,
                "token()",
                uint256(uint160(address(token))),
                uint256(uint160(other))
            )
        );
        script.postflight(vault, other);
    }

    /// @dev A vault that already holds money is not a vault we just deployed —
    ///      most likely the operator pasted a stale address into {record}.
    function test_postflight_revertsWhenVaultIsNotVirgin() public {
        PreAuthVault vault = new PreAuthVault(address(token));
        uint256 amount = AevumConstants.toUnits(12, 34);
        address payer = makeAddr("payer");

        token.mint(payer, amount);
        vm.startPrank(payer);
        token.approve(address(vault), amount);
        vault.authorize(makeAddr("merchant"), amount, uint64(block.timestamp + 1 days));
        vm.stopPrank();

        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.PostconditionFailed.selector, "totalHeld()", amount, uint256(0)
            )
        );
        script.postflight(vault, address(token));
    }

    function test_postflight_passesOnVirginVault() public {
        script.postflight(new PreAuthVault(address(token)), address(token));
    }

    /*//////////////////////////////////////////////////////////////
                             RUN — REFUSALS
    //////////////////////////////////////////////////////////////*/
    // Each of these drives `run()` end to end through the environment and must
    // revert *before* the broadcast. They are safe to run concurrently because
    // they change only EVM state and never reach the registry write.

    function test_run_refusesOnWrongChain() public {
        vm.chainId(137);
        vm.expectRevert(
            abi.encodeWithSelector(DeployScript.WrongChain.selector, 137, AevumConstants.CHAIN_ID)
        );
        script.run();
    }

    /// @dev `TUSD8_ADDRESS` is right, but nothing lives there any more — the
    ///      shape of "pointed at a different network's address".
    function test_run_refusesWhenTokenHasNoCode() public {
        vm.etch(AevumConstants.TUSD8, hex"");
        vm.expectRevert(
            abi.encodeWithSelector(DeployScript.TokenHasNoCode.selector, AevumConstants.TUSD8)
        );
        script.run();
    }

    function test_run_refusesOnWrongDecimals() public {
        vm.etch(AevumConstants.TUSD8, address(new EighteenDecimalToken()).code);
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.TokenDecimalsMismatch.selector,
                AevumConstants.TUSD8,
                uint8(18),
                AevumConstants.TUSD8_DECIMALS
            )
        );
        script.run();
    }

    function test_run_refusesWhenDeployerCannotPayGas() public {
        vm.deal(deployer, 0);
        vm.expectRevert(abi.encodeWithSelector(DeployScript.DeployerHasNoGas.selector, deployer));
        script.run();
    }

    /*//////////////////////////////////////////////////////////////
                         RUN — THE SUCCESSFUL DEPLOY
    //////////////////////////////////////////////////////////////*/

    /// @notice The whole operator sequence, in the order the lead will run it:
    ///         deploy, verify the postconditions, read the registry, backfill
    ///         the transaction hash, confirm the superseded record survived, and
    ///         confirm a *refused* deploy writes nothing.
    /// @dev Deliberately one test. It is the only test that writes
    ///      `44005.json`, which is what makes the suite safe to run in
    ///      parallel — see the contract-level note.
    function test_run_deploysRecordsAndBackfills() public {
        string memory path = _registryPath(AevumConstants.CHAIN_ID);
        if (vm.exists(path)) vm.removeFile(path);

        // --- deploy -------------------------------------------------------
        PreAuthVault vault = script.run();

        assertEq(vault.token(), AevumConstants.TUSD8, "bound to the configured token");
        assertEq(address(vault.asset()), AevumConstants.TUSD8, "asset immutable matches token()");
        assertEq(vault.totalHeld(), 0, "fresh vault holds nothing");
        assertEq(vault.nextHoldId(), 1, "ids start at 1");
        assertEq(vault.maxHoldDuration(), 30 days, "30 day ceiling");

        // --- the record it wrote ------------------------------------------
        assertTrue(vm.exists(path), "registry file written");
        string memory json = vm.readFile(path);

        assertEq(vm.parseJsonUint(json, ".chainId"), AevumConstants.CHAIN_ID, "chainId");
        assertEq(vm.parseJsonString(json, ".chainName"), "Aevum Testnet", "chainName");
        assertEq(vm.parseJsonAddress(json, ".vault"), address(vault), "vault");
        assertEq(vm.parseJsonAddress(json, ".token"), AevumConstants.TUSD8, "token");
        assertEq(vm.parseJsonUint(json, ".tokenDecimals"), 6, "tokenDecimals");
        assertEq(vm.parseJsonAddress(json, ".deployer"), deployer, "deployer");
        assertEq(vm.parseJsonUint(json, ".block"), block.number, "block");
        assertEq(vm.parseJsonUint(json, ".timestamp"), block.timestamp, "timestamp");
        assertEq(
            vm.parseJsonString(json, ".explorer.vault"),
            string.concat(EXPLORER, "/address/", vm.toString(address(vault))),
            "vault explorer url"
        );
        // Honest about what it cannot know: `forge script` broadcasts after the
        // script body has run, so the creation tx has no hash yet. Empty,
        // never a placeholder.
        assertEq(vm.parseJsonString(json, ".deployTx"), "", "deployTx unknown at write time");
        assertEq(vm.parseJsonString(json, ".explorer.deployTx"), "", "deployTx url unknown");
        assertFalse(vm.keyExistsJson(json, ".history[0].vault"), "nothing to supersede yet");

        // --- backfill -----------------------------------------------------
        bytes32 hash = keccak256("pretend-this-came-from-run-latest.json");
        uint256 landed = block.number + 3;
        script.record(address(vault), hash, landed);

        json = vm.readFile(path);
        assertEq(vm.parseJsonAddress(json, ".vault"), address(vault), "same vault after backfill");
        assertEq(vm.parseJsonUint(json, ".block"), landed, "landed block");
        assertEq(vm.parseJsonString(json, ".deployTx"), vm.toString(hash), "hash backfilled");
        assertEq(
            vm.parseJsonString(json, ".explorer.deployTx"),
            string.concat(EXPLORER, "/tx/", vm.toString(hash)),
            "tx explorer url"
        );
        assertEq(
            vm.parseJsonAddress(json, ".history[0].vault"),
            address(vault),
            "the pre-backfill record became history rather than being discarded"
        );

        // --- a refused deploy must not touch the registry -----------------
        vm.removeFile(path);
        vm.etch(AevumConstants.TUSD8, address(new EighteenDecimalToken()).code);
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.TokenDecimalsMismatch.selector,
                AevumConstants.TUSD8,
                uint8(18),
                AevumConstants.TUSD8_DECIMALS
            )
        );
        script.run();
        assertFalse(vm.exists(path), "no record written for a refused deploy");
    }

    /*//////////////////////////////////////////////////////////////
                         WRITERECORD — IDEMPOTENCY
    //////////////////////////////////////////////////////////////*/

    /// @dev Redeploying must not corrupt the file and must not silently discard
    ///      the address that is currently published in the README.
    function test_writeRecord_isIdempotentAndKeepsHistory() public {
        string memory path = _registryPath(HISTORY_TEST_CHAIN);
        if (vm.exists(path)) vm.removeFile(path);

        DeployScript.Record memory first =
            _record(HISTORY_TEST_CHAIN, makeAddr("vault-one"), 100, "");
        script.writeRecord(first);

        DeployScript.Record memory second =
            _record(HISTORY_TEST_CHAIN, makeAddr("vault-two"), 200, "");
        script.writeRecord(second);

        string memory json = vm.readFile(path);
        assertEq(vm.parseJsonAddress(json, ".vault"), second.vault, "latest is the new vault");
        assertEq(vm.parseJsonUint(json, ".block"), 200, "latest block");
        assertEq(
            vm.parseJsonAddress(json, ".history[0].vault"), first.vault, "old vault kept in history"
        );
        assertEq(vm.parseJsonUint(json, ".history[0].block"), 100, "old block kept in history");
        assertFalse(vm.keyExistsJson(json, ".history[1].vault"), "only one superseded record");

        // Third write: history grows in order, most recently superseded first.
        DeployScript.Record memory third =
            _record(HISTORY_TEST_CHAIN, makeAddr("vault-three"), 300, "");
        script.writeRecord(third);

        json = vm.readFile(path);
        assertEq(vm.parseJsonAddress(json, ".vault"), third.vault, "latest is the third vault");
        assertEq(vm.parseJsonAddress(json, ".history[0].vault"), second.vault, "history[0]");
        assertEq(vm.parseJsonAddress(json, ".history[1].vault"), first.vault, "history[1]");
        assertFalse(vm.keyExistsJson(json, ".history[2].vault"), "no phantom third entry");

        // Leave no untracked file behind. Only this test writes this chain's
        // file, so the cleanup cannot interfere with a concurrent test.
        vm.removeFile(path);
    }

    /// @dev A record carrying a real hash renders both explorer links. This is
    ///      the shape the registry ends up in after the `record(...)` backfill.
    function test_writeRecord_rendersTxExplorerUrlWhenHashIsKnown() public {
        string memory path = _registryPath(TXURL_TEST_CHAIN);
        if (vm.exists(path)) vm.removeFile(path);

        string memory hash = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
        address vault = makeAddr("vault-with-tx");
        script.writeRecord(_record(TXURL_TEST_CHAIN, vault, 4_251_464, hash));

        string memory json = vm.readFile(path);
        assertEq(vm.parseJsonString(json, ".deployTx"), hash, "hash recorded verbatim");
        assertEq(
            vm.parseJsonString(json, ".explorer.deployTx"),
            string.concat(EXPLORER, "/tx/", hash),
            "tx explorer url"
        );
        assertEq(
            vm.parseJsonString(json, ".explorer.vault"),
            string.concat(EXPLORER, "/address/", vm.toString(vault)),
            "vault explorer url"
        );

        vm.removeFile(path);
    }

    /*//////////////////////////////////////////////////////////////
                                RECORD()
    //////////////////////////////////////////////////////////////*/

    function test_record_revertsOnAddressWithoutCode() public {
        address empty = makeAddr("nothing-here");
        vm.expectRevert(abi.encodeWithSelector(DeployScript.NoVaultAtAddress.selector, empty));
        script.record(empty, bytes32(uint256(1)), 1);
    }

    /// @dev The stale-address guard: backfilling against a vault bound to some
    ///      other token would publish a registry entry that is a lie.
    function test_record_revertsWhenVaultIsBoundToAnotherToken() public {
        PreAuthVault vault = new PreAuthVault(address(token));
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployScript.PostconditionFailed.selector,
                "token() does not match TUSD8_ADDRESS",
                uint256(uint160(address(token))),
                uint256(uint160(AevumConstants.TUSD8))
            )
        );
        script.record(address(vault), bytes32(uint256(1)), 1);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _record(uint256 chainId, address vault, uint256 blockNumber, string memory deployTx)
        internal
        view
        returns (DeployScript.Record memory)
    {
        return DeployScript.Record({
            chainId: chainId,
            vault: vault,
            token: AevumConstants.TUSD8,
            tokenDecimals: AevumConstants.TUSD8_DECIMALS,
            deployer: deployer,
            blockNumber: blockNumber,
            timestamp: block.timestamp,
            deployTx: deployTx
        });
    }

    function _registryPath(uint256 chainId) internal pure returns (string memory) {
        return string.concat(TEST_DEPLOYMENTS_DIR, "/", vm.toString(chainId), ".json");
    }
}
