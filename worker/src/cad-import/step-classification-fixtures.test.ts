import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  lexingPackageCases,
  PADDED_STEP_CASES,
  withUnreferencedProduct,
  WORKER_STEP_FIXTURE_ROUTES,
} from "../../../shared/cad-import/step-classification-fixtures.js";
import { buildStepText } from "../../test-support/stepBuilder.js";
import { analyzeStepAssembly, type StepStructure } from "./step-assembly.js";
import { indexStep } from "./step-part21.js";

// The browser classifier asserts the same shared expectations in
// src/features/quotes/cad-package-import.test.ts; neither side imports the other.

function analyze(text: string): StepStructure {
  const result = analyzeStepAssembly(text);
  if (result.status !== "ok") throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result.structure;
}

const isPackage = (structure: StepStructure) => structure.kind === "assembly" || structure.kind === "part_set";

describe("shared STEP classification fixtures (worker side)", () => {
  it("routes the worker's checked-in fixtures as the shared table says", () => {
    for (const [name, route] of Object.entries(WORKER_STEP_FIXTURE_ROUTES)) {
      const structure = analyze(fs.readFileSync(path.resolve(__dirname, "fixtures", name), "utf8"));
      expect({ name, route: isPackage(structure) ? "package" : "ordinary" }).toEqual({ name, route });
    }
  });

  it("keeps each padded fixture's route when references sit past 512 characters", () => {
    for (const { name, fixture, transform, route } of PADDED_STEP_CASES) {
      const text = transform(fs.readFileSync(path.resolve(__dirname, "fixtures", fixture), "utf8"));
      expect(text.length).toBeGreaterThan(fs.readFileSync(path.resolve(__dirname, "fixtures", fixture), "utf8").length + 512);
      const structure = analyze(text);
      expect({ name, route: isPackage(structure) ? "package" : "ordinary" }).toEqual({ name, route });
    }
  });

  it("indexes two products and two definitions in each lexing case", () => {
    for (const { name, text } of lexingPackageCases()) {
      const types = [...indexStep(text, { maxChars: 4_000_000, maxEntities: 20 }).entities.values()].map((e) => e.type);
      expect({ name, products: types.filter((t) => t === "PRODUCT").length }).toEqual({ name, products: 2 });
      expect({ name, definitions: types.filter((t) => t === "PRODUCT_DEFINITION").length }).toEqual({ name, definitions: 2 });
    }
  });

  it("builds one part when a second product has no definition", () => {
    const single = withUnreferencedProduct(buildStepText({ products: [{ name: "PLATE", boxes: [{ size: [10, 20, 30] }] }] }));
    const structure = analyze(single);
    expect(structure.parts).toHaveLength(1);
    expect(isPackage(structure)).toBe(false);
  });
});
