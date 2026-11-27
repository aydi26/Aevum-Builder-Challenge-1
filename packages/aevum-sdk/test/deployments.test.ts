import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe, expect, it} from "vitest";
import {
  AEVUM_CHAIN_ID,
  AEVUM_DEPLOYMENTS,
  InvalidVaultAddressError,
  PREAUTH_VAULT,
  resolveVaultAddress,
} from "../src/index.js";

/**
 * The constants in `deployments.ts` exist as a fallback so a fresh clone can
 * show something. Their own doc comment says the registry written by the deploy
 * script is the authority and that the constant is stale if the two disagree —
 * which is a promise nobody would keep by hand. These tests keep it.
 */
describe("deployment constants", () => {
  const registryPath = resolve(
    import.meta.dirname,
    "../../../contracts/deployments/44005.json",
  );

  type Registry = {
    chainId: number;
    vault: string;
    token: string;
    tokenDecimals: number;
    block: number;
    deployTx: string;
  };

  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Registry;

  it("does not drift from the registry the deploy script wrote", () => {
    // Case-insensitive: the registry stores the checksummed form the script read
    // back off the chain, and a hand-edited constant could differ only in case
    // while being the same address. That would be a false failure.
    expect(PREAUTH_VAULT.toLowerCase()).toBe(registry.vault.toLowerCase());
    expect(AEVUM_DEPLOYMENTS[AEVUM_CHAIN_ID].deployTx.toLowerCase()).toBe(
      registry.deployTx.toLowerCase(),
    );
    expect(AEVUM_DEPLOYMENTS[AEVUM_CHAIN_ID].block).toBe(BigInt(registry.block));
    expect(registry.chainId).toBe(AEVUM_CHAIN_ID);
  });

  it("agrees with the registry about the token and its decimals", () => {
    // A vault bound to the wrong token is the failure the deploy script
    // refuses to make, so the registry should never say otherwise.
    expect(registry.tokenDecimals).toBe(6);
    expect(registry.token.toLowerCase()).toBe(
      "0x456569838f1d43009A91ebA4263147Afd7233483".toLowerCase(),
    );
  });

  it("exposes a checksummed address, not lowercase hex", () => {
    // Lowercase would still work, but viem's Address type implies the
    // checksummed form and a UI that renders it verbatim should show the
    // canonical spelling.
    expect(PREAUTH_VAULT).toBe("0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369");
  });
});

describe("resolveVaultAddress", () => {
  it("prefers an explicit override over the built-in default", () => {
    const override = "0x1111111111111111111111111111111111111111";
    expect(resolveVaultAddress(override)).toBe(override);
  });

  it("treats an empty or whitespace-only override as absent", () => {
    // This is the case that actually occurs: an unset environment variable
    // arrives as "" after a shell and a dotenv parser have handled it, and
    // returning "" would send a caller to the zero-length address.
    expect(resolveVaultAddress("")).toBe(PREAUTH_VAULT);
    expect(resolveVaultAddress("   ")).toBe(PREAUTH_VAULT);
    expect(resolveVaultAddress(undefined)).toBe(PREAUTH_VAULT);
  });

  it("trims a padded override rather than passing the padding through", () => {
    expect(resolveVaultAddress("  0x1111111111111111111111111111111111111111  ")).toBe(
      "0x1111111111111111111111111111111111111111",
    );
  });

  it("throws on a malformed override rather than passing it through", () => {
    // Both quiet options are worse. Returning it unchecked points every read at
    // a non-existent contract, which looks exactly like an empty vault. Falling
    // back to the default hides the mistake behind something that works, so the
    // operator believes an override took effect that did not.
    expect(() => resolveVaultAddress("not-an-address")).toThrow(InvalidVaultAddressError);
    expect(() => resolveVaultAddress("0x1234")).toThrow(InvalidVaultAddressError);
    expect(() => resolveVaultAddress("0xd50a9e7B9f6e4cE334960b22dcAD80362DE5736")).toThrow(
      InvalidVaultAddressError,
    );
    expect(() => resolveVaultAddress("d50a9e7B9f6e4cE334960b22dcAD80362DE57369")).toThrow(
      InvalidVaultAddressError,
    );
  });

  it("names the offending value and where it came from", () => {
    // The message is the whole point: an operator reading a log needs to know
    // which variable to fix, not that validation failed.
    try {
      resolveVaultAddress("0xnope");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidVaultAddressError);
      expect((error as InvalidVaultAddressError).value).toBe("0xnope");
      expect((error as Error).message).toContain("NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS");
      expect((error as Error).message).toContain("leave it unset");
    }
  });

  it("accepts both lowercase and checksummed overrides", () => {
    const lower = "0xd50a9e7b9f6e4ce334960b22dcad80362de57369";
    expect(resolveVaultAddress(lower)).toBe(lower);
    expect(resolveVaultAddress(PREAUTH_VAULT)).toBe(PREAUTH_VAULT);
  });

  it("returns undefined for a chain with no known deployment", () => {
    // Deliberately not a throw: a caller that wants to fail loudly can, and a
    // UI that wants to say "not deployed on this network" can do that instead.
    expect(resolveVaultAddress(undefined, 1)).toBeUndefined();
    expect(resolveVaultAddress(undefined, 11_155_111)).toBeUndefined();
  });

  it("still honours an override on an unknown chain", () => {
    const override = "0x2222222222222222222222222222222222222222";
    expect(resolveVaultAddress(override, 1)).toBe(override);
  });
});
