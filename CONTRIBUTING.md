# Contributing to kinlock-registry

Follow the org-wide guide: [kinlock-stellar/.github CONTRIBUTING.md](https://github.com/kinlock-stellar/.github/blob/main/CONTRIBUTING.md).

> **Every PR must update `ROADMAP.md`** (row statuses, new rows, Changelog entry). CI enforces it via `roadmap-check.yml`.

Repo-specific setup: see the Quick start in `README.md` and the commands in `AGENTS.md` §8.

## How a payee entry is verified before merge

Every pull request that adds or updates a payee record under `payees/<country>/<slug>.json` must pass all automated checks and human review gates before merge:

### 1. Local pre-flight & attester readiness
- Complete the off-chain verification steps in [`ATTESTER_CHECKLIST.md`](ATTESTER_CHECKLIST.md) and [`docs/ATTESTER_GUIDE.md`](docs/ATTESTER_GUIDE.md). Never commit identity documents, phone numbers, or other personal data to this repository.
- Run `pnpm check-attester-readiness <payout-address>` to verify the Stellar payout account exists, holds enough XLM for fees, and has an authorized USDC trustline.
- Place the record at `payees/<lowercase-country>/<slug>.json` formatted canonically (sorted keys, 2-space indentation, trailing newline).

### 2. Automated CI validation (`validate.yml`)
- **JSON Schema & zero-PII enforcement:** Validates `supported-countries.json`, `attesters/<handle>.json`, and `payees/<country>/<slug>.json` against `schemas/*.schema.json` with `additionalProperties: false` via `pnpm validate`.
- **Canonical formatting & uniqueness:** Verifies every file matches `prettyCanonical()` output, slugs are globally unique, directory country matches the record `country`, and ISO 3166-1 / ISO 4217 codes are valid.
- **Attester authorization:** Confirms the referenced `attester` exists in `attesters/<handle>.json` and is authorized for the payee's `country`, which must also be listed in `supported-countries.json`.
- **Lint, typecheck, and unit tests:** Runs `pnpm lint`, `pnpm typecheck`, and `pnpm test`.

### 3. Canonical hash & on-chain match (`scripts/hash.ts`, `onchain-match.yml`)
- Run `pnpm hash payees/<country>/<slug>.json` to compute the deterministic `payee_id` (`sha256(slug)`) and `meta_hash` (`sha256(canonicalize(payee))`). `scripts/hash.ts` refuses to emit hashes for any record that fails `validateRegistry`.
- Register the payee on-chain with `register_payee` using that exact `meta_hash`. CI (`onchain-match.yml`) checks that committed registry records match on-chain registrations.

### 4. Security, docs sync, roadmap & `CODEOWNERS` review
- **Security & supply chain:** `malware-scan.yml` (`pnpm audit` + Semgrep) and `codeql.yml` run on every PR.
- **Docs & roadmap gates:** `docs-in-sync.yml` verifies vendored `docs/` match `kinlock-stellar/.github`; `roadmap-check.yml` verifies `ROADMAP.md` includes a dated Changelog row (`| YYYY-MM-DD | ...`).
- **`CODEOWNERS` approval:** `.github/CODEOWNERS` requires owner review (`@king-daveed`) on all paths, including `/payees/**`, `/attesters/**`, `/supported-countries.json`, and `/schemas/**`.
