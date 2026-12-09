import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findTree, MAX_ANCESTOR_DEPTH } from "./hash.js";
import { canonicalize, metaHash, payeeId, prettyCanonical } from "./registry.js";

const TSX = join(process.cwd(), "node_modules", ".bin", "tsx");

// Deterministic xorshift32 PRNG for reproducible property runs with zero external deps.
function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [arr[i], arr[j]] = [arr[j] as T, arr[i] as T];
  }
  return arr;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function shuffleDeep(value: Json, next: () => number): Json {
  if (Array.isArray(value)) return value.map((v) => shuffleDeep(v, next));
  if (value !== null && typeof value === "object") {
    const keys = shuffle(Object.keys(value), next);
    const out: { [key: string]: Json } = {};
    for (const k of keys) {
      out[k] = shuffleDeep(value[k] as Json, next);
    }
    return out;
  }
  return value;
}

const UNICODE_SAMPLES = [
  "Nairobi Primary School",
  "École Saint-Éloi — Dakar",
  "مدرسة الأمل",
  "東京国際学院",
  'Lagos "Tech" \\ Campus\t01',
  "Manila 🏫 Unit #42",
  "Київська гімназія №1",
];

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("canonical hashing property tests", () => {
  it("metaHash and canonicalize are invariant to key order and JSON whitespace across 100 randomized Unicode records", () => {
    const next = makeRng(0x5eed1234);
    const hex64 = /^[0-9a-f]{64}$/;

    for (let i = 0; i < 100; i++) {
      const nameA = UNICODE_SAMPLES[Math.floor(next() * UNICODE_SAMPLES.length)] as string;
      const nameB = UNICODE_SAMPLES[Math.floor(next() * UNICODE_SAMPLES.length)] as string;
      const record: Json = {
        slug: `ke-prop-${i}-${Math.floor(next() * 10_000)}`,
        display_name: `${nameA} / ${nameB}`,
        category: i % 2 === 0 ? "School" : "Rent",
        country: "KE",
        local_currency: "KES",
        city: nameB,
        payout_address: "GCLMHF7LAR34TSELDNEREYPTNE4K7MMESPS62WXE7ZDLPWIJUF3MC5QM",
        attester: "kinlock-testnet-attester-1",
        verified_at: "2026-10-06",
        nested: {
          zeta: i,
          alpha: [true, false, null, nameA],
          beta: { second: "2", first: "1" },
        },
      };

      const permuted = shuffleDeep(record, next);
      const prettyReparsed = JSON.parse(prettyCanonical(permuted)) as Json;
      const compactReparsed = JSON.parse(JSON.stringify(permuted, null, 4)) as Json;

      const expectedCanonical = canonicalize(record);
      const expectedHash = metaHash(record);

      expect(expectedHash).toMatch(hex64);
      expect(canonicalize(permuted)).toBe(expectedCanonical);
      expect(metaHash(permuted)).toBe(expectedHash);
      expect(metaHash(prettyReparsed)).toBe(expectedHash);
      expect(metaHash(compactReparsed)).toBe(expectedHash);

      const mutated = { ...(record as Record<string, Json>), display_name: `${nameA} / ${nameB}!` };
      expect(metaHash(mutated)).not.toBe(expectedHash);
    }
  });

  it("payeeId is deterministic 64-hex SHA-256 and collision-free across 100 distinct slugs", () => {
    const seen = new Set<string>();
    const hex64 = /^[0-9a-f]{64}$/;
    for (let i = 0; i < 100; i++) {
      const slug = `ng-school-property-${i}`;
      const id1 = payeeId(slug);
      const id2 = payeeId(slug);
      expect(id1).toMatch(hex64);
      expect(id1).toBe(id2);
      seen.add(id1);
    }
    expect(seen.size).toBe(100);
  });
});

describe("findTree MAX_ANCESTOR_DEPTH cap", () => {
  it("finds supported-countries.json up to MAX_ANCESTOR_DEPTH - 1 hops and stops at MAX_ANCESTOR_DEPTH", () => {
    const root = mkdtempSync(join(tmpdir(), "kinlock-depth-"));
    tempDirs.push(root);
    writeFileSync(join(root, "supported-countries.json"), prettyCanonical({ countries: ["KE"] }));

    expect(MAX_ANCESTOR_DEPTH).toBe(64);
    expect(findTree(root)).toBe(root);

    let cursor = root;
    for (let hop = 1; hop <= MAX_ANCESTOR_DEPTH + 4; hop++) {
      cursor = join(cursor, "d");
      mkdirSync(cursor);
      if (hop === MAX_ANCESTOR_DEPTH - 1) {
        expect(findTree(cursor)).toBe(root);
      } else if (hop === MAX_ANCESTOR_DEPTH) {
        expect(findTree(cursor)).toBeUndefined();
      }
    }
    expect(findTree(cursor)).toBeUndefined();
  });

  it("CLI terminates cleanly with exit code 2 when nested beyond MAX_ANCESTOR_DEPTH", () => {
    const root = mkdtempSync(join(tmpdir(), "kinlock-cli-depth-"));
    tempDirs.push(root);
    writeFileSync(join(root, "supported-countries.json"), prettyCanonical({ countries: ["KE"] }));

    let deep = root;
    for (let i = 0; i < MAX_ANCESTOR_DEPTH + 1; i++) {
      deep = join(deep, "a");
      mkdirSync(deep);
    }
    const targetFile = join(deep, "sample.json");
    writeFileSync(targetFile, "{}\n");

    let exitCode = 0;
    let output = "";
    try {
      execFileSync(TSX, ["scripts/hash.ts", targetFile], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      exitCode = err.status ?? -1;
      output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
    }
    expect(exitCode).toBe(2);
    expect(output).toContain("not inside a registry tree");
  });
});
