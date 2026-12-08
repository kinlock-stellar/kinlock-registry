import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface JsonSchema {
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<
    string,
    {
      type?: string;
      pattern?: string;
      minLength?: number;
      maxLength?: number;
      minItems?: number;
      uniqueItems?: boolean;
      format?: string;
      enum?: string[];
      items?: { pattern?: string };
    }
  >;
}

const referenceDoc = readFileSync("SCHEMA_REFERENCE.md", "utf8");

function loadSchema(path: string): JsonSchema {
  return JSON.parse(readFileSync(path, "utf8")) as JsonSchema;
}

function assertSchemaDocumented(schemaPath: string): void {
  const schema = loadSchema(schemaPath);
  expect(referenceDoc).toContain(schemaPath);
  if (schema.additionalProperties === false) {
    expect(referenceDoc).toContain("additionalProperties: false");
  }
  for (const req of schema.required ?? []) {
    expect(referenceDoc).toContain(`\`${req}\``);
  }
  for (const [field, spec] of Object.entries(schema.properties ?? {})) {
    expect(referenceDoc).toContain(`\`${field}\``);
    if (spec.pattern) expect(referenceDoc).toContain(spec.pattern);
    if (spec.minLength !== undefined)
      expect(referenceDoc).toContain(`minLength: ${spec.minLength}`);
    if (spec.maxLength !== undefined)
      expect(referenceDoc).toContain(`maxLength: ${spec.maxLength}`);
    if (spec.minItems !== undefined) expect(referenceDoc).toContain(`minItems: ${spec.minItems}`);
    if (spec.uniqueItems) expect(referenceDoc).toContain("uniqueItems: true");
    if (spec.format) expect(referenceDoc).toContain(`format: ${spec.format}`);
    for (const val of spec.enum ?? []) {
      expect(referenceDoc).toContain(`\`${val}\``);
    }
    if (spec.items?.pattern) expect(referenceDoc).toContain(spec.items.pattern);
  }
}

describe("SCHEMA_REFERENCE.md parity with JSON schemas and validator rules", () => {
  it("documents every field and constraint in schemas/payee.schema.json", () => {
    assertSchemaDocumented("schemas/payee.schema.json");
  });

  it("documents every field and constraint in schemas/attester.schema.json", () => {
    assertSchemaDocumented("schemas/attester.schema.json");
  });

  it("documents every field and constraint in schemas/supported-countries.schema.json", () => {
    assertSchemaDocumented("schemas/supported-countries.schema.json");
  });

  it("documents all validator-only rules enforced by scripts/registry.ts", () => {
    const requiredRules = [
      "prettyCanonical",
      "Intl.DisplayNames",
      "Intl.supportedValuesOf",
      "Filename parity",
      "Directory-country parity",
      "Supported-country membership",
      "Attester authorization scope",
      "Global slug uniqueness",
      "metaHash",
      "payeeId",
    ];
    for (const marker of requiredRules) {
      expect(referenceDoc).toContain(marker);
    }
  });
});
