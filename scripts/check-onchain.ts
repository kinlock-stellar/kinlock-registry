/**
 * `pnpm check-onchain`: confirms every fixture payee registered on testnet matches its registry
 * file (roadmap M1-25). For each payee it reads `get_payee` (read-only simulation, nothing is
 * sent) and checks meta_hash, payout, category, vouching attester, and Active status.
 * The real registry is checked the same way once it has a deployed network (mainnet, later).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { metaHash, payeeId, validateRegistry } from "./registry.js";

export interface Network {
  network: string;
  network_passphrase: string;
  rpc_url: string;
  contract_id: string;
}

export interface SimulationServer {
  simulateTransaction(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse>;
}

export interface PayeeCheckResult {
  file: string;
  slug: string;
  issues: string[];
}

export interface OnChainCheckSummary {
  payeesChecked: number;
  problems: number;
  invalidRegistryErrors: string[];
  results: PayeeCheckResult[];
}

const enumTag = (v: unknown) => (Array.isArray(v) ? String(v[0]) : String(v));

export async function getPayeeOnChain(
  id: string,
  opts: {
    server: SimulationServer;
    contract: Contract;
    source: Account;
    networkPassphrase: string;
  },
): Promise<Record<string, unknown> | string> {
  const tx = new TransactionBuilder(opts.source, {
    fee: BASE_FEE,
    networkPassphrase: opts.networkPassphrase,
  })
    .addOperation(
      opts.contract.call("get_payee", nativeToScVal(Buffer.from(id, "hex"), { type: "bytes" })),
    )
    .setTimeout(30)
    .build();
  const sim = await opts.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    return /Error\(Contract, #11\)/.test(sim.error) ? "not registered on-chain" : sim.error;
  }
  if (!sim.result) return "no result from simulation";
  return scValToNative(sim.result.retval) as Record<string, unknown>;
}

export async function checkOnChainTree(opts: {
  tree: string;
  network?: Network;
  server?: SimulationServer;
  source?: Account;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
}): Promise<OnChainCheckSummary> {
  const log = opts.log ?? console.log;
  const errorLog = opts.errorLog ?? console.error;
  const { payees, errors: invalid } = validateRegistry([opts.tree]);
  if (invalid.length) {
    for (const e of invalid) errorLog(`✗ ${e}`);
    return {
      payeesChecked: 0,
      problems: invalid.length,
      invalidRegistryErrors: invalid,
      results: [],
    };
  }

  const network: Network =
    opts.network ?? JSON.parse(readFileSync(`${opts.tree}/network.json`, "utf8"));
  const server: SimulationServer = opts.server ?? new rpc.Server(network.rpc_url);
  const contract = new Contract(network.contract_id);
  // Simulation needs a source account but never signs or sends; a throwaway key is enough.
  const source = opts.source ?? new Account(Keypair.random().publicKey(), "0");

  const attesterAddress = new Map(
    payees.map((p) => {
      const file = `${opts.tree}/attesters/${p.payee.attester}.json`;
      return [p.payee.attester, JSON.parse(readFileSync(file, "utf8")).address as string];
    }),
  );

  let problems = 0;
  const results: PayeeCheckResult[] = [];
  for (const { file, payee } of payees) {
    const onChain = await getPayeeOnChain(payeeId(payee.slug), {
      server,
      contract,
      source,
      networkPassphrase: network.network_passphrase,
    });
    const issues: string[] = [];
    if (typeof onChain === "string") {
      issues.push(onChain);
    } else {
      const hash = Buffer.from(onChain.meta_hash as Uint8Array).toString("hex");
      if (hash !== metaHash(payee as never))
        issues.push(`meta_hash ${hash} != file ${metaHash(payee as never)}`);
      if (onChain.payout !== payee.payout_address) issues.push(`payout ${onChain.payout} != file`);
      if (enumTag(onChain.category) !== payee.category)
        issues.push(`category ${enumTag(onChain.category)} != file`);
      if (onChain.attester !== attesterAddress.get(payee.attester))
        issues.push("vouching attester differs");
      if (enumTag(onChain.status) !== "Active") issues.push(`status is ${enumTag(onChain.status)}`);
    }
    problems += issues.length;
    results.push({ file, slug: payee.slug, issues });
    log(`${issues.length ? "✗" : "✓"} ${file}${issues.length ? `: ${issues.join("; ")}` : ""}`);
  }
  log(`${payees.length} payee(s) checked on ${network.network}, ${problems} problem(s)`);
  return {
    payeesChecked: payees.length,
    problems,
    invalidRegistryErrors: [],
    results,
  };
}

async function main(): Promise<void> {
  const summary = await checkOnChainTree({ tree: "fixtures" });
  process.exit(summary.problems ? 1 : 0);
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
