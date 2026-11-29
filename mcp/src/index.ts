#!/usr/bin/env node
import {createAevumPublicClient} from "@aevum/sdk";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import {resolveConfig} from "./config.js";
import {SERVER_NAME, SERVER_VERSION, createFiduciaServer} from "./server.js";
import {createSigning, takePrivateKeyFromEnv} from "./signing.js";

/**
 * stdio entrypoint for the Fiducia MCP server.
 *
 * Two hard rules live here.
 *
 * **stdout belongs to JSON-RPC.** Every diagnostic goes to stderr; a single
 * `console.log` would corrupt the session for the client on the other end of
 * the pipe. That is why `log` below is `console.error`.
 *
 * **The signing key is taken out of the environment before anything else
 * runs.** `takePrivateKeyFromEnv` reads it once and deletes the variable, so
 * no child process inherits it, and from that point the key exists only inside
 * the closure built by `createSigning`.
 */

const log = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

async function main(): Promise<void> {
  // First statement of real work: take the secret out of the environment.
  const privateKey = takePrivateKeyFromEnv();

  const config = resolveConfig();
  const client = createAevumPublicClient(config.rpcUrl);

  const signing = createSigning({
    privateKey,
    rpcUrl: config.rpcUrl,
    allowedTo: config.vault,
    getChainId: () => client.getChainId(),
    log,
  });

  const server = createFiduciaServer({
    client,
    vault: config.vault,
    explorerUrl: config.explorerUrl,
    rpcUrl: config.rpcUrl,
    vaultSource: config.vaultSource,
    signing,
  });

  log(
    `[fiducia-mcp] ${SERVER_NAME} v${SERVER_VERSION} on stdio — vault ${config.vault} ` +
      `(${config.vaultSource}) via ${config.rpcUrl}; signing ${signing.status().detail}`,
  );

  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  // The scrubber lives inside the signing gate, which may not exist yet, so
  // this path deliberately prints only the message and never the environment.
  log(`[fiducia-mcp] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
