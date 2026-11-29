import {aevumTestnet} from "@aevum/sdk";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {createPublicClient, custom, type Address, type Hash, type PublicClient} from "viem";
import {createFiduciaServer, type FiduciaServerDeps} from "../src/server.js";
import {createSigning, type SignerWallet, type SigningGate} from "../src/signing.js";

/**
 * Test harness: a real MCP client talking to the real server over the SDK's
 * in-memory transport, with the JSON-RPC layer stubbed underneath.
 *
 * Driving the server through `Client.callTool` rather than calling handlers
 * directly is the point — `isError` is set by the tool boundary, so a test that
 * skipped the boundary would not prove the thing that matters.
 */

export const VAULT = "0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369" as Address;
export const MERCHANT = "0xd1E3Aa808bEf97d516f35e239f42a3be96648893" as Address;
export const PAYER = "0xE7b7D74F2968697Da0545d298AD156A3e8867842" as Address;
export const AGENT = "0x8FE3f80AD74BB952DfD808e79C6b8227a1b4e67A" as Address;
export const EXPLORER = "https://explorer-test.qday.info";
export const RPC_URL = "https://rpc-test.qday.info";

export type RpcRequest = {method: string; params?: unknown};
export type RpcHandler = (req: RpcRequest) => Promise<unknown>;

/** A viem public client whose transport is a function, with retries off. */
export function stubClient(handler: RpcHandler): PublicClient {
  return createPublicClient({
    chain: aevumTestnet,
    transport: custom(
      {
        request: async (req) => handler(req as RpcRequest),
      },
      {retryCount: 0},
    ),
  });
}

/** A transport that fails every call, the way a dead RPC endpoint does. */
export function failingClient(message = "fetch failed"): PublicClient {
  return stubClient(async () => {
    throw new Error(message);
  });
}

/** A signing gate with no key — the server's default. */
export function offSigning(): SigningGate {
  return createSigning({getChainId: async () => 44005, allowedTo: VAULT});
}

export function connectedServer(overrides: Partial<FiduciaServerDeps> = {}): Promise<Client> {
  const deps: FiduciaServerDeps = {
    client: overrides.client ?? failingClient(),
    vault: overrides.vault ?? VAULT,
    explorerUrl: overrides.explorerUrl ?? EXPLORER,
    rpcUrl: overrides.rpcUrl ?? RPC_URL,
    signing: overrides.signing ?? offSigning(),
    ...(overrides.vaultSource === undefined ? {} : {vaultSource: overrides.vaultSource}),
  };
  return connect(deps);
}

async function connect(deps: FiduciaServerDeps): Promise<Client> {
  const server = createFiduciaServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: "fiducia-mcp-test", version: "0.0.0"});
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

export type ToolOutcome = {isError: boolean; text: string};

export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolOutcome> {
  const result = await client.callTool({name, arguments: args});
  // `callTool`'s return type widens `content` to `unknown` once the index
  // signature is applied, so narrow it here rather than in every test.
  const content = result.content as Array<{type: string; text?: string}> | undefined;
  const first = content?.[0];
  const text = first !== undefined && first.type === "text" ? (first.text ?? "") : "";
  return {isError: result.isError === true, text};
}

/** Parse a successful tool response's JSON payload. */
export function payload(outcome: ToolOutcome): Record<string, unknown> {
  return JSON.parse(outcome.text) as Record<string, unknown>;
}

/** A wallet stub: records what it was asked to send, never holds a real key. */
export function recordingWallet(address: Address, hash: Hash): SignerWallet & {
  sent: Array<{to: Address; data: string; value: bigint; gas?: bigint}>;
} {
  const sent: Array<{to: Address; data: string; value: bigint; gas?: bigint}> = [];
  return {
    address,
    sent,
    sendTransaction: async (call_) => {
      sent.push(call_);
      return hash;
    },
  };
}
