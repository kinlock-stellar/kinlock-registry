# Contributing to kinlock-registry

Follow the org-wide guide: [kinlock-stellar/.github CONTRIBUTING.md](https://github.com/kinlock-stellar/.github/blob/main/CONTRIBUTING.md).

> **Every PR must update `ROADMAP.md`** (row statuses, new rows, Changelog entry, and `Last updated`). CI enforces it via `roadmap-check`.

Repo-specific setup: see the Quick start in [`README.md`](README.md) and the commands in `AGENTS.md` §8.

## Current registry status

Production `supported-countries.json` is currently empty (`[]`): no production countries or live payees are supported yet. Testnet trial entries live under `fixtures/` (with `fixtures/supported-countries.json`, `fixtures/attesters/`, and `fixtures/payees/`). Do not claim in docs or PRs that real production payees are already live.

## How a payee entry is verified before merge

Every pull request that adds or updates a payee entry under `payees/<country>/<slug>.json` (or testnet `fixtures/payees/<country>/<slug>.json`) goes through both local pre-submission checks and automated/human pre-merge gates. See the full attester walkthrough in [`docs/ATTESTER_GUIDE.md`](docs/ATTESTER_GUIDE.md) and the sign-off checklist in [`ATTESTER_CHECKLIST.md`](ATTESTER_CHECKLIST.md).

### 1. Attester readiness and off-chain verification

Before opening a payee PR, an authorized attester must:

- Confirm the payee's country is listed in `supported-countries.json` (or `fixtures/supported-countries.json` for testnet) and the attester handle is authorized for that country in `attesters/<handle>.json`.
- Keep all off-chain identity verification evidence privately — never commit personal data, bank details, or identity documents to this repository (Hard Rule 11).
- Run the read-only account readiness check on the payee's classic Stellar (`G...`) payout address:

```bash
pnpm check-attester-readiness <payout-address>
```

This verifies the account exists, holds enough native XLM for base reserves and fees, and has an authorized USDC trustline with headroom. Complete a manual test receive and test release on testnet as described in [`ATTESTER_CHECKLIST.md`](ATTESTER_CHECKLIST.md).

### 2. Schema, canonical formatting, and policy validation (`pnpm validate`)

Run the registry validator locally (also enforced by CI on every PR):

```bash
pnpm validate
```

`pnpm validate` (`scripts/validate.ts`) checks:

- JSON Schema compliance against `schemas/payee.schema.json`, `schemas/attester.schema.json`, and `schemas/supported-countries.schema.json`.
- Canonical RFC 8785 / sorted-key formatting so hashes are deterministic.
- Directory and filename alignment (`payees/<country-lowercase>/<slug>.json`).
- Country support (`supported-countries.json`) and attester authorization for that country (`attesters/<handle>.json`).
- Unique `slug` values across all payees and valid ISO 3166-1 alpha-2 country / ISO 4217 currency codes.

### 3. Canonical `meta_hash` computation (`pnpm hash`)

Never compute `meta_hash` by hand or with external tools. Generate the canonical hashes with:

```bash
pnpm hash <path-to-payee-file>
```

`scripts/hash.ts` runs the same `validateRegistry` checks as CI first and refuses (exit 1) to print hashes for any invalid or non-canonical file. Use the printed `meta_hash` when invoking `register_payee` on-chain with your authorized attester key.

### 4. On-chain hash match (`pnpm check-onchain` / `onchain-match` CI)

After registering the payee on-chain, verify that the repository record's canonical `meta_hash` matches the hash stored in the Kinlock contract:

```bash
pnpm check-onchain
```

In GitHub Actions, the `onchain-match` workflow runs this check to detect any drift between the registry JSON file and the on-chain contract state before merge.

### 5. Code quality, tests, and `ROADMAP.md` compliance

Before opening or updating a PR, run the full local verification suite and paste the real output in the PR description (`AGENTS.md` §6):

```bash
pnpm install --frozen-lockfile
pnpm validate
pnpm lint
pnpm typecheck
pnpm test
```

Ensure `ROADMAP.md` is updated in the same PR (`AGENTS.md` §12): refresh `Last updated`, update any repo-owned row status if applicable, and add a new entry to §17 Changelog.

### 6. `CODEOWNERS` and maintainer review

Branch protection on `main` requires approving review from the owners defined in [`.github/CODEOWNERS`](.github/CODEOWNERS). Changes to `/payees/**`, `/attesters/**`, `/supported-countries.json`, and `/schemas/**` are guarded by `CODEOWNERS` and require explicit maintainer/attester sign-off before merge. Never commit directly to `main` and never force-push.
