import { readFileSync } from "node:fs";
import { nativeToScVal, type rpc, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { runCheckOnchain } from "./check-onchain.js";
import { metaHash, validateRegistry } from "./registry.js";

const TREE = "fixtures";

function buildOnChainRecord(overrides: Record<string, unknown> = {}) {
  const { payees } = validateRegistry([TREE]);
  const first = payees[0];
  if (!first) throw new Error("expected at least one fixture payee");
  const attesterAddr = JSON.parse(
    readFileSync(`${TREE}/attesters/${first.payee.attester}.json`, "utf8"),
  ).address as string;

  return {
    meta_hash: Buffer.from(metaHash(first.payee as never), "hex"),
    payout: first.payee.payout_address,
    category: [first.payee.category],
    attester: attesterAddr,
    status: ["Active"],
    ...overrides,
  };
}

function mockOkSim(record: Record<string, unknown>): rpc.Api.SimulateTransactionResponse {
  const retval = nativeToScVal(record, {
    type: {
      meta_hash: ["symbol", "bytes"],
      payout: ["symbol", "string"],
      category: ["symbol", null],
      attester: ["symbol", "string"],
      status: ["symbol", null],
    },
  });
  return {
    id: "sim-ok",
    latestLedger: 1,
    events: [],
    result: { auth: [], retval },
  } as unknown as rpc.Api.SimulateTransactionResponse;
}

describe("check-onchain.ts offline simulation", () => {
  it("simulates with a throwaway Keypair.random() source account and never calls sendTransaction", async () => {
    const { payees } = validateRegistry([TREE]);
    const recordsBySlug = new Map<string, Record<string, unknown>>();
    for (const { payee } of payees) {
      const attesterAddr = JSON.parse(
        readFileSync(`${TREE}/attesters/${payee.attester}.json`, "utf8"),
      ).address as string;
      recordsBySlug.set(payee.slug, {
        meta_hash: Buffer.from(metaHash(payee as never), "hex"),
        payout: payee.payout_address,
        category: [payee.category],
        attester: attesterAddr,
        status: ["Active"],
      });
    }

    let callIdx = 0;
    const seenSources = new Set<string>();
    const sendTransaction = vi.fn();
    const simulateTransaction = vi.fn(async (tx: unknown) => {
      const built = tx as Transaction;
      expect(StrKey.isValidEd25519PublicKey(built.source)).toBe(true);
      expect(built.signatures.length).toBe(0);
      seenSources.add(built.source);
      const entry = payees[callIdx++];
      if (!entry) throw new Error("unexpected simulation call");
      const rec = recordsBySlug.get(entry.payee.slug);
      if (!rec) throw new Error("missing record");
      return mockOkSim(rec);
    });

    const server = { simulateTransaction, sendTransaction };
    const result = await runCheckOnchain({
      tree: TREE,
      server,
      log: () => {},
      error: () => {},
    });

    expect(result.exitCode).toBe(0);
    expect(result.checked).toBe(payees.length);
    expect(result.problems).toBe(0);
    expect(simulateTransaction).toHaveBeenCalledTimes(payees.length);
    expect(seenSources.size).toBe(1);
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("reports meta_hash, payout, category, attester, and status mismatches without sending tx", async () => {
    const sendTransaction = vi.fn();
    const mismatched = buildOnChainRecord({
      meta_hash: Buffer.alloc(32, 0xab),
      payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      category: ["Clinic"],
      attester: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      status: ["Suspended"],
    });
    const simulateTransaction = vi.fn(async () => mockOkSim(mismatched));

    const result = await runCheckOnchain({
      tree: TREE,
      server: { simulateTransaction, sendTransaction } as unknown as {
        simulateTransaction: typeof simulateTransaction;
      },
      log: () => {},
      error: () => {},
    });

    expect(result.exitCode).toBe(1);
    expect(result.problems).toBeGreaterThanOrEqual(5);
    const firstIssues = result.results[0]?.issues ?? [];
    expect(firstIssues.some((i) => i.startsWith("meta_hash "))).toBe(true);
    expect(firstIssues.some((i) => i.startsWith("payout "))).toBe(true);
    expect(firstIssues.some((i) => i.startsWith("category "))).toBe(true);
    expect(firstIssues).toContain("vouching attester differs");
    expect(firstIssues).toContain("status is Suspended");
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("maps Error(Contract, #11) to 'not registered on-chain' and preserves other RPC errors", async () => {
    const sendTransaction = vi.fn();
    let idx = 0;
    const simulateTransaction = vi.fn(async () => {
      idx += 1;
      if (idx === 1) {
        return {
          id: "sim-err-11",
          latestLedger: 1,
          error: "HostError: Error(Contract, #11)",
        } as unknown as rpc.Api.SimulateTransactionResponse;
      }
      if (idx === 2) {
        return {
          id: "sim-err-other",
          latestLedger: 1,
          error: "HostError: Error(Storage, MissingValue)",
        } as unknown as rpc.Api.SimulateTransactionResponse;
      }
      return {
        id: "sim-no-result",
        latestLedger: 1,
        events: [],
      } as unknown as rpc.Api.SimulateTransactionResponse;
    });

    const result = await runCheckOnchain({
      tree: TREE,
      server: { simulateTransaction, sendTransaction } as unknown as {
        simulateTransaction: typeof simulateTransaction;
      },
      log: () => {},
      error: () => {},
    });

    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.issues).toEqual(["not registered on-chain"]);
    expect(result.results[1]?.issues).toEqual(["HostError: Error(Storage, MissingValue)"]);
    if (result.results[2]) {
      expect(result.results[2].issues).toEqual(["no result from simulation"]);
    }
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});
