import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Address,
  Keypair,
  Networks,
  nativeToScVal,
  type rpc,
  type Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkOnChainTree, type Network, type SimulationServer } from "./check-onchain.js";
import { metaHash, prettyCanonical } from "./registry.js";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const PAYOUT_ADDR = Keypair.random().publicKey();
const ATTESTER_ADDR = Keypair.random().publicKey();
const OTHER_ADDR = Keypair.random().publicKey();

const NETWORK: Network = {
  network: "testnet",
  network_passphrase: Networks.TESTNET,
  rpc_url: "https://soroban-testnet.stellar.org",
  contract_id: CONTRACT_ID,
};

function makePayeeScVal(fields: {
  metaHashHex: string;
  payout: string;
  category: string;
  attester: string;
  status: string;
}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("attester"),
      val: Address.fromString(fields.attester).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("category"),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(fields.category)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("meta_hash"),
      val: nativeToScVal(Buffer.from(fields.metaHashHex, "hex"), { type: "bytes" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("payout"),
      val: Address.fromString(fields.payout).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("status"),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(fields.status)]),
    }),
  ]);
}

function makeSimSuccess(retval: xdr.ScVal): rpc.Api.SimulateTransactionSuccessResponse {
  return {
    id: "sim-1",
    latestLedger: 12345,
    minResourceFee: "100",
    events: [],
    transactionData: {} as never,
    result: { auth: [], retval },
    _parsed: true,
  };
}

function makeSimError(error: string): rpc.Api.SimulateTransactionErrorResponse {
  return {
    id: "sim-err",
    latestLedger: 12345,
    error,
    events: [],
    _parsed: true,
  };
}

let tree: string;
const basePayee = {
  slug: "ph-onchain-test",
  display_name: "On-Chain Test School",
  category: "School" as const,
  country: "PH",
  local_currency: "PHP",
  city: "Cebu",
  payout_address: PAYOUT_ADDR,
  attester: "att-ph",
  verified_at: "2026-10-06",
};

beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), "kinlock-onchain-"));
  mkdirSync(join(tree, "payees/ph"), { recursive: true });
  mkdirSync(join(tree, "attesters"), { recursive: true });
  writeFileSync(join(tree, "supported-countries.json"), prettyCanonical({ countries: ["PH"] }));
  writeFileSync(join(tree, "network.json"), JSON.stringify(NETWORK, null, 2));
  writeFileSync(
    join(tree, "attesters/att-ph.json"),
    prettyCanonical({
      handle: "att-ph",
      display_name: "PH Attester",
      address: ATTESTER_ADDR,
      countries: ["PH"],
    }),
  );
  writeFileSync(join(tree, "payees/ph/ph-onchain-test.json"), prettyCanonical(basePayee as never));
});

afterEach(() => rmSync(tree, { recursive: true, force: true }));

describe("check-onchain.ts simulation suite", () => {
  it("simulates get_payee with a throwaway keypair, matches on-chain state, and never calls sendTransaction", async () => {
    const simulateTransaction = vi.fn(async (_tx: Transaction) =>
      makeSimSuccess(
        makePayeeScVal({
          metaHashHex: metaHash(basePayee as never),
          payout: PAYOUT_ADDR,
          category: "School",
          attester: ATTESTER_ADDR,
          status: "Active",
        }),
      ),
    );
    const sendTransaction = vi.fn(async () => {
      throw new Error("sendTransaction must never be called by check-onchain");
    });
    const server: SimulationServer & { sendTransaction: typeof sendTransaction } = {
      simulateTransaction,
      sendTransaction,
    };

    const logs: string[] = [];
    const summary = await checkOnChainTree({
      tree,
      server,
      log: (line) => logs.push(line),
      errorLog: (line) => logs.push(line),
    });

    expect(summary.problems).toBe(0);
    expect(summary.payeesChecked).toBe(1);
    expect(summary.results[0]?.issues).toEqual([]);
    expect(simulateTransaction).toHaveBeenCalledTimes(1);
    expect(sendTransaction).not.toHaveBeenCalled();

    const simulatedTx = simulateTransaction.mock.calls[0]?.[0];
    expect(simulatedTx).toBeDefined();
    // Throwaway source keypair must be a valid G... public key and have zero signatures attached.
    expect(simulatedTx?.source).toMatch(/^G[A-Z2-7]{55}$/);
    expect(simulatedTx?.source).not.toBe(PAYOUT_ADDR);
    expect(simulatedTx?.source).not.toBe(ATTESTER_ADDR);
    expect(simulatedTx?.signatures).toHaveLength(0);
  });

  it("detects meta_hash, payout, category, attester, and non-Active status mismatches without submitting tx", async () => {
    const simulateTransaction = vi.fn(async (_tx: Transaction) =>
      makeSimSuccess(
        makePayeeScVal({
          metaHashHex: "00".repeat(32),
          payout: OTHER_ADDR,
          category: "Rent",
          attester: OTHER_ADDR,
          status: "Suspended",
        }),
      ),
    );
    const sendTransaction = vi.fn();

    const summary = await checkOnChainTree({
      tree,
      server: { simulateTransaction, sendTransaction } as SimulationServer,
      log: () => {},
      errorLog: () => {},
    });

    expect(summary.problems).toBe(5);
    const issues = summary.results[0]?.issues ?? [];
    expect(issues.some((x) => x.includes("meta_hash"))).toBe(true);
    expect(issues.some((x) => x.includes("payout"))).toBe(true);
    expect(issues.some((x) => x.includes("category Rent != file"))).toBe(true);
    expect(issues.some((x) => x.includes("vouching attester differs"))).toBe(true);
    expect(issues.some((x) => x.includes("status is Suspended"))).toBe(true);
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("maps Soroban Error(Contract, #11) to 'not registered on-chain' and preserves other RPC errors", async () => {
    const simErr11 = vi.fn(async () =>
      makeSimError("HostError: Error(Contract, #11) PayeeNotFound"),
    );
    const sendTransaction = vi.fn();

    const s1 = await checkOnChainTree({
      tree,
      server: { simulateTransaction: simErr11, sendTransaction } as SimulationServer,
      log: () => {},
      errorLog: () => {},
    });
    expect(s1.problems).toBe(1);
    expect(s1.results[0]?.issues).toEqual(["not registered on-chain"]);
    expect(sendTransaction).not.toHaveBeenCalled();

    const simOther = vi.fn(async () => makeSimError("HostError: Error(Storage, MissingValue)"));
    const s2 = await checkOnChainTree({
      tree,
      server: { simulateTransaction: simOther, sendTransaction } as SimulationServer,
      log: () => {},
      errorLog: () => {},
    });
    expect(s2.problems).toBe(1);
    expect(s2.results[0]?.issues).toEqual(["HostError: Error(Storage, MissingValue)"]);
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("aborts before calling RPC when the local registry tree fails validation", async () => {
    writeFileSync(
      join(tree, "payees/ph/ph-onchain-test.json"),
      prettyCanonical({ ...basePayee, phone: "+639000000000" } as never),
    );
    const simulateTransaction = vi.fn();
    const sendTransaction = vi.fn();

    const summary = await checkOnChainTree({
      tree,
      server: { simulateTransaction, sendTransaction } as SimulationServer,
      log: () => {},
      errorLog: () => {},
    });

    expect(summary.invalidRegistryErrors.length).toBeGreaterThan(0);
    expect(summary.problems).toBe(summary.invalidRegistryErrors.length);
    expect(simulateTransaction).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});
