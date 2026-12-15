import type { CadImport } from "@/features/quotes/api/cad-imports-api";
import type { ImportedAssembly, ImportedAssemblyLine } from "@/features/quotes/api/cad-import-assembly-api";
import { isFixtureModeEnabled } from "@/features/quotes/client-workspace-fixtures";

/**
 * OVD-1227: a synthetic imported assembly so the part and assembly pages render a bill of materials
 * in fixture mode. Fixture mode exists only in dev and test builds, so production never reaches it.
 */
const FIXTURE_ASSEMBLY_JOB_IDS = new Set(["fx-job-quoted-a", "fx-job-needs-attention"]);

const MADE: ReadonlyArray<readonly [string, string, string | null, number]> = [
  ["Base Plate", "TFA-100", null, 1],
  ["Side Rail", "TFA-101", "Left", 1],
  ["Side Rail", "TFA-101", "Right", 1],
  ["Cross Member", "TFA-102", null, 4],
  ["Motor Mount", "TFA-103", null, 2],
  ["Bearing Block", "TFA-104", null, 4],
  ["Shaft Collar", "TFA-105", null, 8],
  ["Drive Shaft", "TFA-106", "300 mm", 2],
  ["Idler Shaft", "TFA-107", null, 2],
  ["Belt Tensioner", "TFA-108", null, 2],
  ["Cover Panel", "TFA-109", "Vented", 2],
  ["Cover Panel", "TFA-109", "Solid", 1],
  ["Sensor Bracket", "TFA-110", null, 3],
  ["Cable Clamp", "TFA-111", null, 6],
  ["Spacer", "TFA-112", "10 mm", 12],
  ["Spacer", "TFA-112", "20 mm", 6],
  ["Foot Pad", "TFA-113", null, 4],
  ["Handle", "TFA-114", null, 2],
];

const PURCHASED: ReadonlyArray<readonly [string, string, number]> = [
  ["Socket Head Cap Screw M5x16", "PUR-M5-16", 48],
  ["Socket Head Cap Screw M6x20", "PUR-M6-20", 24],
  ["Hex Nut M5", "PUR-HN-M5", 48],
  ["Flat Washer M6", "PUR-FW-M6", 24],
  ["Dowel Pin 6x20", "PUR-DP-6-20", 8],
  ["Ball Bearing 6201", "PUR-BB-6201", 4],
  ["Timing Belt GT2 400", "PUR-GT2-400", 2],
  ["Timing Pulley GT2 20T", "PUR-GT2-20T", 4],
  ["Stepper Motor NEMA 17", "PUR-NEMA17", 2],
  ["Limit Switch", "PUR-LS-01", 2],
  ["Rubber Grommet", "PUR-RG-08", 6],
  ["Retaining Ring 12 mm", "PUR-RR-12", 4],
];

function buildLines(): ImportedAssemblyLine[] {
  const made = MADE.map(([name, partNumber, configuration, quantity], index) => ({
    key: `fx-made-${index}`,
    itemId: `fx-item-${partNumber}-${configuration ?? "default"}`,
    name,
    partNumber,
    configuration,
    quantity,
    purchased: false,
  }));
  const purchased = PURCHASED.map(([name, partNumber, quantity], index) => ({
    key: `fx-purchased-${index}`,
    itemId: `fx-item-${partNumber}`,
    name,
    partNumber,
    configuration: null,
    quantity,
    purchased: true,
  }));
  return [...made, ...purchased].sort((a, b) => a.name.localeCompare(b.name));
}

/** Opt-in: fixture mode plus `?importedFixture=1`, so other fixture journeys keep their own import data. */
function isImportedFixtureRequested(): boolean {
  return isFixtureModeEnabled() && typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("importedFixture") === "1";
}

/** `undefined` unless the imported-assembly fixture was asked for, so callers fall through to the real read. */
export function getFixtureImportedAssembly(jobId: string): ImportedAssembly | null | undefined {
  if (!isImportedFixtureRequested()) return undefined;
  if (!FIXTURE_ASSEMBLY_JOB_IDS.has(jobId)) return null;
  const lines = buildLines();
  return {
    name: "Test Fixture Assembly",
    jobFileId: null,
    configurationName: "Default",
    status: "partial",
    lines,
    placements: lines.reduce((sum, line) => sum + line.quantity, 0),
    warnings: ["Fixture Cover Panel (Vented) referenced a missing drawing; geometry imported without it."],
  };
}

/** `undefined` unless the imported-assembly fixture was asked for, so callers fall through to the real read. */
export function getFixtureCadImports(jobId: string): CadImport[] | undefined {
  if (!isImportedFixtureRequested()) return undefined;
  if (!FIXTURE_ASSEMBLY_JOB_IDS.has(jobId)) return [];
  const total = MADE.length + PURCHASED.length;
  return [{ id: "fx-cad-import-1", sourceKind: "packgo_zip", status: "partial", partsTotal: total, partsDone: total - 1, error: null }];
}
