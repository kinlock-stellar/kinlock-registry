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
  simulateTransaction(tx: unknown): Promise<rpc.Api.SimulateTransactionResponse>;
}

export interface CheckOnchainOptions {
  tree?: string;
  network?: Network;
  server?: SimulationServer;
  source?: Account;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

export interface CheckOnchainResult {
  exitCode: number;
  checked: number;
  problems: number;
  results: Array<{ file: string; issues: string[] }>;
}

export const enumTag = (v: unknown): string => (Array.isArray(v) ? String(v[0]) : String(v));

export async function getPayee(
  id: string,
  deps: {
    server: SimulationServer;
    contract: Contract;
    source: Account;
    networkPassphrase: string;
  },
): Promise<Record<string, unknown> | string> {
  const tx = new TransactionBuilder(deps.source, {
    fee: BASE_FEE,
    networkPassphrase: deps.networkPassphrase,
  })
    .addOperation(
      deps.contract.call("get_payee", nativeToScVal(Buffer.from(id, "hex"), { type: "bytes" })),
    )
    .setTimeout(30)
    .build();
  const sim = await deps.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    return /Error\(Contract, #11\)/.test(sim.error) ? "not registered on-chain" : sim.error;
  }
  if (!sim.result) return "no result from simulation";
  return scValToNative(sim.result.retval) as Record<string, unknown>;
}

export async function runCheckOnchain(
  options: CheckOnchainOptions = {},
): Promise<CheckOnchainResult> {
  const tree = options.tree ?? "fixtures";
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const network: Network =
    options.network ?? (JSON.parse(readFileSync(`${tree}/network.json`, "utf8")) as Network);
  const server: SimulationServer = options.server ?? new rpc.Server(network.rpc_url);
  const contract = new Contract(network.contract_id);
  // Simulation needs a source account but never signs or sends; a throwaway key is enough.
  const source = options.source ?? new Account(Keypair.random().publicKey(), "0");

  const { payees, errors: invalid } = validateRegistry([tree]);
  if (invalid.length) {
    for (const e of invalid) error(`✗ ${e}`);
    return { exitCode: 1, checked: 0, problems: invalid.length, results: [] };
  }

  const attesterAddress = new Map(
    payees.map((p) => {
      const file = `${tree}/attesters/${p.payee.attester}.json`;
      return [p.payee.attester, JSON.parse(readFileSync(file, "utf8")).address as string];
    }),
  );

  let problems = 0;
  const results: Array<{ file: string; issues: string[] }> = [];
  for (const { file, payee } of payees) {
    const onChain = await getPayee(payeeId(payee.slug), {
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
    results.push({ file, issues });
    log(`${issues.length ? "✗" : "✓"} ${file}${issues.length ? `: ${issues.join("; ")}` : ""}`);
  }
  log(`${payees.length} payee(s) checked on ${network.network}, ${problems} problem(s)`);
  return { exitCode: problems ? 1 : 0, checked: payees.length, problems, results };
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isDirectRun) {
  const { exitCode } = await runCheckOnchain();
  process.exit(exitCode);
}
