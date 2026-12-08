import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findTree, MAX_ANCESTOR_DEPTH } from "./hash.js";
import { canonicalize, metaHash, payeeId, prettyCanonical } from "./registry.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Deterministic Mulberry32 PRNG so property runs are reproducible in CI. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j] as T;
    out[j] = tmp as T;
  }
  return out;
}

const UNICODE_SAMPLES = [
  "École Saint-Éxupéry",
  "مدرسة النور الدولية",
  "בית ספר השלום",
  "東京国際学園",
  "서울글로벌학교",
  "शांति निकेतन विद्यालय",
  "Κέντρο Εκπαίδευσης",
  "Школа №42 · Київ",
  "São Paulo — Praça da Sé",
  'Lagos Academy & Co. "West"',
];

const COUNTRIES: Array<[string, string]> = [
  ["KE", "KES"],
  ["PH", "PHP"],
  ["BR", "BRL"],
  ["JP", "JPY"],
  ["MA", "MAD"],
  ["UA", "UAH"],
  ["PL", "PLN"],
  ["MX", "MXN"],
];

function randomPayee(rng: () => number, idx: number): Record<string, Json> {
  const pair = COUNTRIES[Math.floor(rng() * COUNTRIES.length)] ?? ["KE", "KES"];
  const display = UNICODE_SAMPLES[Math.floor(rng() * UNICODE_SAMPLES.length)] ?? "School";
  const category = rng() < 0.5 ? "School" : "Rent";
  const entries: Array<[string, Json]> = [
    ["slug", `${pair[0].toLowerCase()}-payee-${idx}-${Math.floor(rng() * 1e6)}`],
    ["display_name", `${display} #${idx}`],
    ["category", category],
    ["country", pair[0]],
    ["local_currency", pair[1]],
    ["city", UNICODE_SAMPLES[Math.floor(rng() * UNICODE_SAMPLES.length)] ?? "City"],
    ["payout_address", "GCLMHF7LAR34TSELDNEREYPTNE4K7MMESPS62WXE7ZDLPWIJUF3MC5QM"],
    ["attester", `att-${idx % 7}`],
    ["verified_at", `2026-10-${String((idx % 28) + 1).padStart(2, "0")}`],
  ];
  return Object.fromEntries(shuffle(entries, rng));
}

function permuteDeep(value: Json, rng: () => number): Json {
  if (Array.isArray(value)) return value.map((v) => permuteDeep(v, rng));
  if (value !== null && typeof value === "object") {
    const keys = shuffle(Object.keys(value), rng);
    return Object.fromEntries(keys.map((k) => [k, permuteDeep(value[k] as Json, rng)]));
  }
  return value;
}

describe("canonical hashing property tests", () => {
  it("metaHash and canonicalize are invariant to key order and whitespace across 100 Unicode records", () => {
    const rng = makeRng(20261208);
    for (let i = 0; i < 100; i++) {
      const record = randomPayee(rng, i);
      const permuted = permuteDeep(record, rng);
      const compactJson = JSON.stringify(permuted);
      const spacedJson = JSON.stringify(permuted, null, 4);
      const pretty = prettyCanonical(record);

      expect(canonicalize(record)).toBe(canonicalize(permuted));
      expect(metaHash(record)).toBe(metaHash(permuted));
      expect(metaHash(record)).toBe(metaHash(JSON.parse(compactJson) as Json));
      expect(metaHash(record)).toBe(metaHash(JSON.parse(spacedJson) as Json));
      expect(metaHash(record)).toBe(metaHash(JSON.parse(pretty) as Json));
      expect(metaHash(record)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("prettyCanonical is idempotent on nested objects and arrays", () => {
    const rng = makeRng(991177);
    for (let i = 0; i < 50; i++) {
      const nested: Json = {
        z: [
          { b: i, a: UNICODE_SAMPLES[i % UNICODE_SAMPLES.length] ?? "x" },
          { d: true, c: null },
        ],
        a: randomPayee(rng, i),
        m: { inner: { k2: "β", k1: "α" } },
      };
      const once = prettyCanonical(nested);
      const twice = prettyCanonical(JSON.parse(once) as Json);
      expect(twice).toBe(once);
      expect(once.endsWith("\n")).toBe(true);
      expect(metaHash(nested)).toBe(metaHash(permuteDeep(nested, rng)));
    }
  });

  it("payeeId is deterministic 64-hex SHA-256 and distinguishes distinct slugs", () => {
    const rng = makeRng(424242);
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const slug = `co-${i}-${Math.floor(rng() * 1e9)}`;
      const id1 = payeeId(slug);
      const id2 = payeeId(slug);
      expect(id1).toBe(id2);
      expect(id1).toMatch(/^[0-9a-f]{64}$/);
      expect(seen.has(id1)).toBe(false);
      seen.add(id1);
    }
  });
});

describe("findTree MAX_ANCESTOR_DEPTH cap", () => {
  it("finds supported-countries.json up to depth MAX_ANCESTOR_DEPTH - 1 and stops at MAX_ANCESTOR_DEPTH", () => {
    expect(MAX_ANCESTOR_DEPTH).toBe(64);
    const base = mkdtempSync(join(tmpdir(), "kinlock-depth-"));
    try {
      writeFileSync(join(base, "supported-countries.json"), prettyCanonical({ countries: ["KE"] }));

      // Build a 66-level nested directory chain: depth 0 is `base`.
      let cur = base;
      const dirs: string[] = [base];
      for (let depth = 1; depth <= MAX_ANCESTOR_DEPTH + 2; depth++) {
        cur = join(cur, `d${depth}`);
        mkdirSync(cur);
        dirs.push(cur);
      }

      // Depth 0, 1, 32, and MAX_ANCESTOR_DEPTH - 1 (63) must locate `base`.
      expect(findTree(dirs[0] as string)).toBe(base);
      expect(findTree(dirs[1] as string)).toBe(base);
      expect(findTree(dirs[32] as string)).toBe(base);
      expect(findTree(dirs[MAX_ANCESTOR_DEPTH - 1] as string)).toBe(base);

      // Depth MAX_ANCESTOR_DEPTH (64) and deeper must terminate and return undefined.
      expect(findTree(dirs[MAX_ANCESTOR_DEPTH] as string)).toBeUndefined();
      expect(findTree(dirs[MAX_ANCESTOR_DEPTH + 2] as string)).toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("terminates cleanly with undefined when no ancestor holds supported-countries.json", () => {
    const loose = mkdtempSync(join(tmpdir(), "kinlock-notree-"));
    try {
      const nested = join(loose, "a", "b", "c");
      mkdirSync(nested, { recursive: true });
      expect(findTree(nested)).toBeUndefined();
    } finally {
      rmSync(loose, { recursive: true, force: true });
    }
  });
});
