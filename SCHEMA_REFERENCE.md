# Kinlock Registry — Schema & Validator Reference

Authoritative field-by-field reference verified directly against:
- `schemas/payee.schema.json`
- `schemas/attester.schema.json`
- `schemas/supported-countries.schema.json`
- `scripts/registry.ts` and `scripts/validate.ts`

All schemas use JSON Schema Draft 2020-12 (`https://json-schema.org/draft/2020-12/schema`) with **`additionalProperties: false`** (no personal data, phone numbers, identity documents, or private evidence permitted — `AGENTS.md` §3 #5).

---

## 1. Payee Record (`schemas/payee.schema.json`)

**Path:** `payees/<lowercase-country>/<slug>.json`

**Object constraints:** `type: object`, `additionalProperties: false`, all 9 fields required.

| Field | Type / Enum | Constraints | Description |
|---|---|---|---|
| `slug` | `string` | required, pattern `^[a-z0-9]+(-[a-z0-9]+)*$`, `maxLength: 80` | ASCII, globally unique; `payee_id = sha256(slug)`. Recommended prefix: country code |
| `display_name` | `string` | required, `minLength: 1`, `maxLength: 160` | UTF-8; any script |
| `category` | `enum` | required, values: `School`, `Rent` | Allowed payee categories (`AGENTS.md` §4 defers other categories) |
| `country` | `string` | required, pattern `^[A-Z]{2}$` | ISO 3166-1 alpha-2; must be in `supported-countries.json` and match the directory |
| `local_currency` | `string` | required, pattern `^[A-Z]{3}$` | ISO 4217; display only |
| `city` | `string` | required, `minLength: 1`, `maxLength: 120` | City name |
| `payout_address` | `string` | required, pattern `^[GC][A-Z2-7]{55}$` | Stellar classic (`G...`) or contract (`C...`) payout address |
| `attester` | `string` | required, pattern `^[a-z0-9]+(-[a-z0-9]+)*$` | Handle of `attesters/<handle>.json`; must be authorized for `country` |
| `verified_at` | `string` | required, `format: date` | ISO 8601 calendar date (`YYYY-MM-DD`) |

---

## 2. Attester Record (`schemas/attester.schema.json`)

**Path:** `attesters/<handle>.json`

**Object constraints:** `type: object`, `additionalProperties: false`, all 4 fields required.

| Field | Type | Constraints | Description |
|---|---|---|---|
| `handle` | `string` | required, pattern `^[a-z0-9]+(-[a-z0-9]+)*$` | Must match the file name (`<handle>.json`) |
| `display_name` | `string` | required, `minLength: 1`, `maxLength: 120` | Public organization display name |
| `address` | `string` | required, pattern `^[GC][A-Z2-7]{55}$` | Stellar address registered on-chain as an attester |
| `countries` | `array<string>` | required, `minItems: 1`, `uniqueItems: true`, items pattern `^[A-Z]{2}$` | ISO 3166-1 alpha-2 countries this attester may vouch for |

---

## 3. Supported Countries (`schemas/supported-countries.schema.json`)

**Path:** `supported-countries.json`

**Object constraints:** `type: object`, `additionalProperties: false`, required: `countries`.

| Field | Type | Constraints | Description |
|---|---|---|---|
| `countries` | `array<string>` | required, `uniqueItems: true`, items pattern `^[A-Z]{2}$` | ISO 3166-1 alpha-2 countries where Kinlock lists payees (changes require human + counsel sign-off) |

---

## 4. Validator-Only Rules (`scripts/registry.ts` & `scripts/validate.ts`)

JSON Schema alone cannot enforce cross-file and canonicalization invariants. `validateRegistry` additionally enforces:

1. **Canonical formatting (`prettyCanonical`)**: every JSON file must be formatted with lexicographically sorted keys, 2-space indentation, and a trailing newline (`\n`).
2. **Real ISO 3166-1 alpha-2 country check**: both `supported-countries.json` entries and `payee.country` must be recognized by `Intl.DisplayNames(["en"], { type: "region" })`.
3. **Real ISO 4217 currency check**: `payee.local_currency` must be in `Intl.supportedValuesOf("currency")`.
4. **Filename parity**:
   - Attester file must be named `<handle>.json`.
   - Payee file must be named `<slug>.json`.
5. **Directory-country parity**: payee must reside under `payees/<country.toLowerCase()>/`.
6. **Supported-country membership**: `payee.country` must be listed in `supported-countries.json` of its registry tree.
7. **Attester authorization scope**: `payee.attester` must exist under `attesters/<handle>.json` and include `payee.country` in its `countries` array.
8. **Global slug uniqueness**: `payee.slug` must be unique across all validated trees (including `fixtures/`).
9. **Canonical hashing (`metaHash`, `payeeId`)**: `meta_hash = sha256(canonicalize(payee))` (sorted keys, no whitespace, UTF-8) and `payee_id = sha256(slug)`. Always compute with `pnpm hash <payee-file>` (which refuses any file that fails `validateRegistry`).
