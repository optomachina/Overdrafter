import { assertOshcutWorkerGates } from "../adapters/oshcutPortalDisabled.js";
import "dotenv/config";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { FABWORKS_ENVELOPE } from "../adapters/fabworks.js";
import {
  assertLocalNativeCurrencyResult,
  isLocalNativeCurrencyResult,
  LOCAL_NATIVE_CURRENCY_CONTRACT_REVISION,
  type LocalNativeCurrencyOffer,
  type LocalNativeCurrencyEvaluationResult,
} from "../adapters/localEvaluationResult.js";
import { buildLiveEvaluationAdapterRegistry, OFFLINE_EVALUATION_PORTAL_VENDORS } from "../adapters/index.js";
import {
  assertProviderAdapterContract,
  evaluateProviderAdapterFailureContract,
  PROVIDER_ADAPTER_CONTRACT_REVISION,
  type ProviderAdapterContractDefinition,
} from "../adapters/providerAdapterContract.js";
import { EXTENDED_VENDOR_WORKFLOWS, getExtendedVendorWorkflow } from "../adapters/extendedVendorWorkflows.js";
import {
  readProviderPortalApprovalFile,
  scrubProviderEvidenceText,
} from "../adapters/providerPortalKernel.js";
import { OSHCUT_PROVIDER_ENVELOPE, OSHCUT_SHEET_THICKNESS_RULE } from "../adapters/oshcut.js";
import {
  parseSendCutSendEvaluationManifest,
  safeSendCutSendEvaluationError,
  type SendCutSendEvaluationManifest,
} from "../adapters/sendcutsend.js";
import { RMFG_API_ORIGIN } from "../adapters/rmfgHttpTransport.js";
import { SENDCUTSEND_SHEET_ENVELOPE } from "../adapters/sendcutsendPortal.js";
import { loadConfig } from "../config.js";
import {
  liveHarnessArtifactOptions,
  openLiveHarnessRunArtifacts,
  type LiveHarnessArtifactOptions,
  type LiveHarnessRunArtifacts,
} from "./liveHarnessArtifacts.js";
import { reportSupplierCartCleanup, type SupplierCartCleanupRecord } from "./liveHarnessSupplierCleanup.js";
import { assertOperatorProvidersEnabled, guardOperatorQuote } from "./operatorKillSwitchGate.js";
import {
  hasNonExportControlledConfirmation,
  sha256File,
  stageLiveEvaluationFiles,
} from "../liveEvaluationFiles.js";
import {
  ProviderDispatchRefusedError,
  ProviderKillSwitchError,
  type ProviderKillSwitchReader,
} from "../providerKillSwitch.js";
import { prepareRuntimeSecrets } from "../runtimeSecrets.js";
import {
  type LiveEvaluationAuthorization,
  type LiveAutomationVendorName,
  type ProviderPortalApprovalDescriptor,
  type VendorArtifact,
  type VendorAutomationError,
  type VendorName,
  type VendorQuoteAdapterInput,
  type VendorQuoteAdapterOffer,
  type VendorQuoteAdapterOutput,
  type WorkerConfig,
} from "../types.js";
import { buildLiveEvaluationQuoteFilePayload } from "./_vendorQuoteInputBuilders.js";

const DEFAULT_QUANTITIES = [1];
const LIVE_EVALUATION_VENDORS = [
  "xometry",
  "fictiv",
  "sendcutsend",
  ...EXTENDED_VENDOR_WORKFLOWS.map((workflow) => workflow.vendor),
] as const satisfies readonly LiveAutomationVendorName[];
/** OVD-1057: API providers that run only when named, never as part of `--vendor all`. */
const NAMED_ONLY_EVALUATION_VENDORS = ["rmfg"] as const satisfies readonly LiveAutomationVendorName[];

/** Operator-stated RMFG sheet stock; the adapter picks the one current catalog entry that matches it. */
type RmfgStockMetadata = { grade: string; thicknessIn: number };

type SmokeArgs = {
  vendors: LiveAutomationVendorName[];
  cadPath: string;
  drawingPath: string | null;
  quantities: number[];
  confirmedNonExportControlled: boolean;
  fabworksPackage?: FabworksPackageMetadata | null;
  oshcutPackage?: OshcutPackageMetadata | null;
  rmfgStock?: RmfgStockMetadata | null;
  sendCutSendManifestPath?: string | null;
  sendCutSendSheetPackage?: SendCutSendSheetPackage | null;
  approvalFilePath?: string | null;
  approvalFileSha256?: string | null;
};

type FabworksCompatibilityRow = (typeof FABWORKS_ENVELOPE.compatibilityMatrix)[number];

type FabworksPackageMetadata = {
  process: FabworksCompatibilityRow["process"];
  material: FabworksCompatibilityRow["materials"][number];
  geometryFamily: FabworksCompatibilityRow["geometryFamily"];
};

const OSHCUT_PACKAGE_METADATA = {
  process: OSHCUT_PROVIDER_ENVELOPE.process,
  material: OSHCUT_PROVIDER_ENVELOPE.material,
  geometryFamily: OSHCUT_PROVIDER_ENVELOPE.geometryFamilies[0],
} as const;

type OshcutPackageMetadata = typeof OSHCUT_PACKAGE_METADATA & { sheetThicknessInch: number };

/** OVD-1177: explicit packages drawn only from the frozen sheet stock table. */
const SENDCUTSEND_SHEET_PACKAGES = Object.freeze(SENDCUTSEND_SHEET_ENVELOPE.stocks.map((stock) => Object.freeze({
  process: SENDCUTSEND_SHEET_ENVELOPE.process,
  material: SENDCUTSEND_SHEET_ENVELOPE.material,
  thicknessInch: stock.thicknessInch,
})));

type SendCutSendSheetPackage = typeof SENDCUTSEND_SHEET_PACKAGES[number];

type SmokeRow = {
  executionContext: "live_evaluation";
  vendor: string;
  quantity: number;
  startedAt: string;
  elapsedSec: number;
  status: string | null;
  totalPriceUsd: number | null;
  unitPriceUsd: number | null;
  leadTimeBusinessDays: number | null;
  quoteUrl: string | null;
  offers: VendorQuoteAdapterOffer[];
  artifacts: VendorArtifact[];
  rawPayload: Record<string, unknown> | null;
  errorCode: string | null;
  errorPayload: Record<string, unknown> | null;
  error: string | null;
  cleanupError: string | null;
  /** Supplier-side removal of the uploaded test part (standing rule, 2026-10-15). */
  supplierCartCleanup?: SupplierCartCleanupRecord;
  evidence: LiveEvaluationEvidenceV1;
};

type LiveEvaluationEvidenceV1 = {
  schemaVersion: "provider-live-evaluation-evidence.v1";
  providerKey: string;
  manifestRevision: string;
  envelopeRevision: string;
  adapterRevision: string;
  adapterContractRevision: typeof PROVIDER_ADAPTER_CONTRACT_REVISION;
  cadFileSha256: string | null;
  drawingFileSha256: string | null;
  accountMode: string;
  startedAt: string;
  completedAt: string;
  terminalState: string;
  normalizedOffers: Array<VendorQuoteAdapterOffer & {
    quantity: number;
    validUntil: string | null;
    validityDurationDays: number | null;
    validitySource: "vendor_date" | "vendor_duration" | null;
    validityTerms: string | null;
    artifactRefs: string[];
  }>;
  nativeCurrencyContractRevision?: typeof LOCAL_NATIVE_CURRENCY_CONTRACT_REVISION;
  nativeCurrencyOffers?: LocalNativeCurrencyOffer[];
  artifactRefs: string[];
  persistence: {
    localOnly: true;
    customerOfferPersistence: false;
    providerAdmission: false;
  };
};

type StagedEvaluationFiles = Awaited<ReturnType<typeof stageLiveEvaluationFiles>>;

type EvaluationBatchDependencies = {
  buildRegistry?: typeof buildLiveEvaluationAdapterRegistry;
  makeVendorConfig?: typeof makeConfig;
  prepareConfig?: typeof prepareRuntimeSecrets;
  stageFiles?: typeof stageLiveEvaluationFiles;
  killSwitchReader?: ProviderKillSwitchReader;
  /** OVD-779: operator-local run artifacts; the CLI enables them, library callers opt in. */
  runArtifacts?: LiveHarnessArtifactOptions;
};

function usage() {
  return [
    "Usage: npm --prefix worker run eval:live-provider -- --vendor <vendor|all|vendor1,vendor2> --cad <path> [--drawing <path>] [--quantities 1,5] [--sendcutsend-manifest <reviewed.json>] [--approval-file <reviewed.json> --approval-file-sha256 <sha256>] --confirm-non-export-controlled",
    "Fabworks additionally requires explicit exact matrix metadata, for example: --fabworks-process sheet_metal_bending --fabworks-material \"6061-T6 aluminum\" --fabworks-geometry bent_sheet_3d",
    "OSH Cut additionally requires: --oshcut-process laser_cutting --oshcut-material aluminum_6061_t6 --oshcut-geometry flat_sheet --oshcut-thickness-in <inches>",
    "SendCutSend additionally requires either a complete reviewed digest-bound manifest (local envelope evaluation only) or, for the quote-only sheet lane, the approval file plus: --sendcutsend-process sheet_laser_cutting --sendcutsend-material \"6061-T6 aluminum\" --sendcutsend-thickness-in 0.125 or 0.250",
    "RMFG requires --approval-file and --approval-file-sha256, a single STEP, and stated stock, for example: --rmfg-grade 6061-T6 --rmfg-thickness-in 0.125",
    "",
    `Live evaluation vendors: ${[...LIVE_EVALUATION_VENDORS, ...NAMED_ONLY_EVALUATION_VENDORS].join(", ")}`,
    "",
    "Provider-interacting evaluation vendors require an authenticated session. SendCutSend's manifest lane performs local admission only. This command does not use production routing, provider admission, customer disclosure, or dispatch permits.",
  ].join("\n");
}

function readFlag(argv: string[], flagName: string): string | null {
  const index = argv.indexOf(flagName);
  if (index < 0) {
    return null;
  }

  return argv[index + 1] ?? null;
}

/**
 * Parses positive safe-integer tokens while preserving the generic-vendor
 * fallback; OSH Cut batches reject any malformed token before staging.
 */
export function parseQuantities(rawValue: string | null): number[] {
  if (!rawValue) {
    return DEFAULT_QUANTITIES;
  }

  const parsed = rawValue
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number)
    .filter((entry) => Number.isSafeInteger(entry) && entry > 0);

  return parsed.length > 0 ? parsed : DEFAULT_QUANTITIES;
}

function hasInvalidQuantityToken(rawValue: string | null): boolean {
  if (rawValue === null) {
    return false;
  }

  const tokens = rawValue.split(",").map((entry) => entry.trim());
  return tokens.length === 0 || tokens.some((entry) => {
    if (!/^\d+$/.test(entry)) {
      return true;
    }

    const quantity = Number(entry);
    return !Number.isSafeInteger(quantity) || quantity <= 0;
  });
}

function parseVendors(rawVendor: string | undefined): LiveAutomationVendorName[] | null {
  if (!rawVendor) {
    return null;
  }

  const requestedVendors = rawVendor
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (requestedVendors.length === 1 && requestedVendors[0] === "all") {
    return [...LIVE_EVALUATION_VENDORS];
  }

  const liveAutomationVendors = new Set<string>([...LIVE_EVALUATION_VENDORS, ...NAMED_ONLY_EVALUATION_VENDORS]);
  const supportedVendors: LiveAutomationVendorName[] = [];
  for (const vendor of requestedVendors) {
    if (!liveAutomationVendors.has(vendor)) {
      return null;
    }

    supportedVendors.push(vendor as LiveAutomationVendorName);
  }

  return supportedVendors.length > 0 ? supportedVendors : null;
}

function isExactFabworksPackageMetadata(
  metadata: FabworksPackageMetadata | null | undefined,
  cadPath: string,
): metadata is FabworksPackageMetadata {
  if (!metadata) {
    return false;
  }

  const fileExtension = path.extname(cadPath).slice(1).toLowerCase();

  return FABWORKS_ENVELOPE.compatibilityMatrix.some((row) => {
    const materials: readonly string[] = row.materials;
    const fileExtensions: readonly string[] = row.fileExtensions;
    return row.process === metadata.process
      && row.geometryFamily === metadata.geometryFamily
      && materials.includes(metadata.material)
      && fileExtensions.includes(fileExtension);
  });
}

function parseFabworksPackageMetadata(
  argv: string[],
  vendors: LiveAutomationVendorName[],
  cadPath: string,
): FabworksPackageMetadata | null {
  const process = readFlag(argv, "--fabworks-process")?.trim() ?? null;
  const material = readFlag(argv, "--fabworks-material")?.trim() ?? null;
  const geometryFamily = readFlag(argv, "--fabworks-geometry")?.trim() ?? null;
  const fileExtension = path.extname(cadPath).slice(1).toLowerCase();
  const hasFabworksMetadata = process !== null || material !== null || geometryFamily !== null;
  const includesFabworks = vendors.includes("fabworks");

  if (!includesFabworks) {
    if (hasFabworksMetadata) {
      throw new Error("Fabworks package metadata may only be supplied when --vendor includes fabworks.");
    }
    return null;
  }

  for (const row of FABWORKS_ENVELOPE.compatibilityMatrix) {
    const matchedMaterial = row.materials.find((candidate) => candidate === material);
    const fileExtensions: readonly string[] = row.fileExtensions;
    if (
      row.process === process
      && row.geometryFamily === geometryFamily
      && matchedMaterial
      && fileExtensions.includes(fileExtension)
    ) {
      return {
        process: row.process,
        material: matchedMaterial,
        geometryFamily: row.geometryFamily,
      };
    }
  }

  throw new Error(
    "Fabworks evaluation requires explicit exact package metadata from the supported compatibility matrix: " +
    "--fabworks-process <process> " +
    "--fabworks-material \"<exact grade and family>\" " +
    "--fabworks-geometry <geometry>.",
  );
}

function assertFabworksPackageMetadata(
  args: SmokeArgs,
  invokedVendor?: LiveAutomationVendorName,
): void {
  const invokesFabworks = invokedVendor === undefined
    ? args.vendors.includes("fabworks")
    : invokedVendor === "fabworks";
  if (!invokesFabworks) {
    return;
  }

  if (!isExactFabworksPackageMetadata(args.fabworksPackage, args.cadPath)) {
    throw new Error(
      "Fabworks adapter invocation denied: exact operator-supplied package metadata is missing or invalid.",
    );
  }
}

function validOshcutThickness(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
    && value >= OSHCUT_SHEET_THICKNESS_RULE.minimumInch && value <= OSHCUT_SHEET_THICKNESS_RULE.maximumInch
    && Math.abs(Math.round(value * 1000) - value * 1000) <= 1e-6;
}

function parseOshcutPackageMetadata(
  argv: string[],
  vendors: LiveAutomationVendorName[],
): OshcutPackageMetadata | null {
  const process = readFlag(argv, "--oshcut-process")?.trim() ?? null;
  const material = readFlag(argv, "--oshcut-material")?.trim() ?? null;
  const geometryFamily = readFlag(argv, "--oshcut-geometry")?.trim() ?? null;
  const rawThickness = readFlag(argv, "--oshcut-thickness-in")?.trim() ?? null;
  const sheetThicknessInch = rawThickness && rawThickness.length <= 16
    && /^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(rawThickness) ? Number(rawThickness) : null;
  const hasOshcutMetadata = process !== null || material !== null || geometryFamily !== null || rawThickness !== null;
  const includesOshcut = vendors.includes("oshcut");

  if (!includesOshcut) {
    if (hasOshcutMetadata) {
      throw new Error("OSH Cut package metadata may only be supplied when --vendor includes oshcut.");
    }
    return null;
  }

  if (
    process !== OSHCUT_PACKAGE_METADATA.process ||
    material !== OSHCUT_PACKAGE_METADATA.material ||
    geometryFamily !== OSHCUT_PACKAGE_METADATA.geometryFamily || !validOshcutThickness(sheetThicknessInch)
  ) {
    throw new Error(
      "OSH Cut evaluation requires explicit exact package metadata: " +
      "--oshcut-process laser_cutting " +
      "--oshcut-material aluminum_6061_t6 " +
      "--oshcut-geometry flat_sheet --oshcut-thickness-in <inches>.",
    );
  }

  return { ...OSHCUT_PACKAGE_METADATA, sheetThicknessInch };
}

function parseRmfgStock(argv: string[], vendors: LiveAutomationVendorName[]): RmfgStockMetadata | null {
  const grade = readFlag(argv, "--rmfg-grade")?.trim() ?? null;
  const thickness = readFlag(argv, "--rmfg-thickness-in")?.trim() ?? null;
  if (!vendors.includes("rmfg")) {
    if (grade !== null || thickness !== null) {
      throw new Error("RMFG stock may only be supplied when --vendor includes rmfg.");
    }
    return null;
  }
  const thicknessIn = thickness !== null && /^(?:\d+|\d*\.\d+)$/.test(thickness) ? Number(thickness) : Number.NaN;
  if (!grade || !/^\d{4}[- ]?[A-Za-z]\d*$/.test(grade) || !(thicknessIn > 0 && thicknessIn <= 1)) {
    throw new Error(
      "RMFG evaluation requires the stated sheet stock: --rmfg-grade <alloy-temper, e.g. 6061-T6> " +
      "--rmfg-thickness-in <inches, e.g. 0.125>.",
    );
  }
  return { grade, thicknessIn };
}

function assertExactOshcutPackageMetadata(
  oshcutPackage: SmokeArgs["oshcutPackage"],
): asserts oshcutPackage is OshcutPackageMetadata {
  if (
    oshcutPackage?.process !== OSHCUT_PACKAGE_METADATA.process ||
    oshcutPackage.material !== OSHCUT_PACKAGE_METADATA.material ||
    oshcutPackage.geometryFamily !== OSHCUT_PACKAGE_METADATA.geometryFamily
    || !validOshcutThickness(oshcutPackage.sheetThicknessInch)
  ) {
    throw new Error(
      "OSH Cut adapter invocation denied: exact operator-supplied package metadata is missing or invalid.",
    );
  }
}

function assertOshcutQuantity(quantity: number): void {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < OSHCUT_PROVIDER_ENVELOPE.quantity.minimum ||
    quantity > OSHCUT_PROVIDER_ENVELOPE.quantity.certifiedMaximum
  ) {
    throw new Error(
      `OSH Cut adapter invocation denied: quantity must be a whole number from ${OSHCUT_PROVIDER_ENVELOPE.quantity.minimum} through ${OSHCUT_PROVIDER_ENVELOPE.quantity.certifiedMaximum}.`,
    );
  }
}

function assertOshcutBatch(args: SmokeArgs): void {
  if (!args.vendors.includes("oshcut")) {
    return;
  }

  assertExactOshcutPackageMetadata(args.oshcutPackage);
  if (args.quantities.length === 0) {
    throw new Error("OSH Cut adapter invocation denied: at least one quantity is required.");
  }
  for (const quantity of args.quantities) {
    assertOshcutQuantity(quantity);
  }
}

function parseSendCutSendSheetPackage(
  argv: string[],
  vendors: LiveAutomationVendorName[],
): SendCutSendSheetPackage | null {
  const process = readFlag(argv, "--sendcutsend-process")?.trim() ?? null;
  const material = readFlag(argv, "--sendcutsend-material")?.trim() ?? null;
  const thickness = readFlag(argv, "--sendcutsend-thickness-in")?.trim() ?? null;
  if (process === null && material === null && thickness === null) {
    return null;
  }
  if (!vendors.includes("sendcutsend")) {
    throw new Error("SendCutSend sheet package metadata may only be supplied when --vendor includes sendcutsend.");
  }
  const sheetPackage = thickness && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(thickness)
    ? SENDCUTSEND_SHEET_PACKAGES.find((candidate) => candidate.process === process && candidate.material === material && candidate.thicknessInch === Number(thickness))
    : null;
  if (!sheetPackage) {
    throw new Error(
      "SendCutSend sheet evaluation requires explicit exact package metadata: " +
      "--sendcutsend-process sheet_laser_cutting " +
      "--sendcutsend-material \"6061-T6 aluminum\" " +
      "--sendcutsend-thickness-in 0.125 or 0.250.",
    );
  }
  return sheetPackage;
}

function isExactSendCutSendSheetPackage(
  sheetPackage: SendCutSendSheetPackage | null | undefined,
): sheetPackage is SendCutSendSheetPackage {
  return SENDCUTSEND_SHEET_PACKAGES.some((candidate) => sheetPackage?.process === candidate.process
    && sheetPackage.material === candidate.material && sheetPackage.thicknessInch === candidate.thicknessInch);
}

function isSendCutSendSheetLane(args: Pick<SmokeArgs, "vendors" | "sendCutSendSheetPackage">): boolean {
  return args.vendors.includes("sendcutsend") && isExactSendCutSendSheetPackage(args.sendCutSendSheetPackage);
}

function assertSendCutSendSheetQuantity(quantity: number): void {
  const { minimum, maximum } = SENDCUTSEND_SHEET_ENVELOPE.quantity;
  if (!Number.isSafeInteger(quantity) || quantity < minimum || quantity > maximum) {
    throw new Error(
      `SendCutSend adapter invocation denied: sheet quantity must be a whole number from ${minimum} through ${maximum}.`,
    );
  }
}

function sameQuantities(left: readonly number[], right: readonly number[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === left.length
    && rightSet.size === right.length
    && leftSet.size === rightSet.size
    && [...leftSet].every((quantity) => rightSet.has(quantity));
}

function assertSendCutSendManifestInvocation(
  manifest: SendCutSendEvaluationManifest,
  args: SmokeArgs,
): void {
  if (
    manifest.cadFileName !== path.basename(args.cadPath)
    || manifest.drawingFileName !== (args.drawingPath ? path.basename(args.drawingPath) : null)
    || !sameQuantities(manifest.quantities, args.quantities)
  ) {
    throw new Error(
      "SendCutSend evaluation manifest does not match the selected filenames and quantities.",
    );
  }
}

/** Loads and binds the canonical reviewed manifest to selected bytes before staging. */
export async function loadSendCutSendEvaluationManifest(
  args: SmokeArgs,
): Promise<SendCutSendEvaluationManifest | null> {
  if (!args.vendors.includes("sendcutsend") || isSendCutSendSheetLane(args)) {
    return null;
  }
  if (!args.confirmedNonExportControlled) {
    throw new Error(
      "SendCutSend evaluation requires --confirm-non-export-controlled before reading selected files.",
    );
  }
  if (!args.sendCutSendManifestPath) {
    throw new Error("SendCutSend evaluation requires a reviewed manifest before staging.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(args.sendCutSendManifestPath, "utf8"));
  } catch {
    throw new Error("SendCutSend evaluation manifest could not be read or parsed.");
  }
  const manifest = parseSendCutSendEvaluationManifest(parsed);
  if (!manifest) {
    throw new Error(
      "SendCutSend evaluation manifest facts are missing, inexact, or outside the reviewed envelope.",
    );
  }
  assertSendCutSendManifestInvocation(manifest, args);

  if (await sha256File(args.cadPath) !== manifest.cadSha256) {
    throw new Error("SendCutSend evaluation manifest CAD digest does not match selected bytes.");
  }
  if (args.drawingPath === null) {
    if (manifest.drawingSha256 !== null) {
      throw new Error("SendCutSend evaluation manifest declares a drawing that was not selected.");
    }
  } else if (await sha256File(args.drawingPath) !== manifest.drawingSha256) {
    throw new Error("SendCutSend evaluation manifest drawing digest does not match selected bytes.");
  }

  return manifest;
}

function assertStagedSendCutSendBinding(
  args: SmokeArgs,
  manifest: SendCutSendEvaluationManifest | null,
  stagedFiles: StagedEvaluationFiles,
): void {
  if (!args.vendors.includes("sendcutsend") || isSendCutSendSheetLane(args)) {
    return;
  }
  if (!manifest) {
    throw new Error("SendCutSend adapter invocation denied: reviewed manifest is unavailable.");
  }
  if (
    stagedFiles.authorization.cadFileSha256 !== manifest.cadSha256
    || stagedFiles.authorization.drawingFileSha256 !== manifest.drawingSha256
  ) {
    throw new Error("SendCutSend staged bytes do not match the reviewed manifest.");
  }
}

async function verifyStagedSendCutSendBytes(
  args: SmokeArgs,
  manifest: SendCutSendEvaluationManifest,
  stagedFiles: StagedEvaluationFiles,
): Promise<void> {
  if (!args.confirmedNonExportControlled) {
    throw new Error(
      "SendCutSend adapter invocation denied: export-control confirmation is unavailable.",
    );
  }
  assertStagedSendCutSendBinding(args, manifest, stagedFiles);
  if (await sha256File(stagedFiles.cadPath) !== manifest.cadSha256) {
    throw new Error("SendCutSend staged CAD bytes do not match the reviewed manifest.");
  }
  if (manifest.drawingSha256 === null) {
    if (stagedFiles.drawingPath !== null) {
      throw new Error("SendCutSend staged drawing selection does not match the reviewed manifest.");
    }
    return;
  }
  if (
    stagedFiles.drawingPath === null
    || await sha256File(stagedFiles.drawingPath) !== manifest.drawingSha256
  ) {
    throw new Error("SendCutSend staged drawing bytes do not match the reviewed manifest.");
  }
}

function assertSendCutSendCliAdmission(input: {
  vendors: readonly LiveAutomationVendorName[];
  rawQuantities: string | null;
  quantities: readonly number[];
  manifestPath: string | null;
  sheetPackage: SendCutSendSheetPackage | null;
}): void {
  if (!input.vendors.includes("sendcutsend")) {
    if (input.manifestPath) {
      throw new Error(
        "SendCutSend manifest metadata may only be supplied when --vendor includes sendcutsend.",
      );
    }
    return;
  }
  if (hasInvalidQuantityToken(input.rawQuantities)) {
    throw new Error("SendCutSend quantities must be complete positive safe-integer tokens.");
  }
  if (new Set(input.quantities).size !== input.quantities.length) {
    throw new Error("SendCutSend quantities must be unique before evaluation.");
  }
  if (input.sheetPackage) {
    if (input.manifestPath) {
      throw new Error("SendCutSend accepts either --sendcutsend-manifest or the sheet package metadata, not both.");
    }
    input.quantities.forEach(assertSendCutSendSheetQuantity);
    return;
  }
  if (!input.manifestPath) {
    throw new Error(`SendCutSend requires --sendcutsend-manifest.\n\n${usage()}`);
  }
}

/**
 * Parses smoke CLI input and requires each provider's exact admission metadata
 * before returning runnable arguments.
 */
export function parseSmokeArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): SmokeArgs {
  const rawVendor = readFlag(argv, "--vendor")?.trim() ?? env.QUOTE_VENDOR_SMOKE_VENDOR?.trim();
  const vendors = parseVendors(rawVendor);
  const cadPath = readFlag(argv, "--cad") ?? env.QUOTE_VENDOR_LIVE_TEST_CAD_PATH ?? null;
  const drawingPath = readFlag(argv, "--drawing") ?? env.QUOTE_VENDOR_LIVE_TEST_DRAWING_PATH ?? null;
  const rawQuantities = readFlag(argv, "--quantities") ?? env.QUOTE_VENDOR_SMOKE_QUANTITIES ?? null;
  const quantities = parseQuantities(rawQuantities);
  const sendCutSendManifestPath = readFlag(argv, "--sendcutsend-manifest")
    ?? env.QUOTE_VENDOR_SENDCUTSEND_MANIFEST_PATH
    ?? null;
  const approvalFilePath = readFlag(argv, "--approval-file");
  const approvalFileSha256 = readFlag(argv, "--approval-file-sha256")?.trim().toLowerCase() ?? null;
  if ((approvalFilePath === null) !== (approvalFileSha256 === null)) {
    throw new Error("Provider portal approval requires both --approval-file and --approval-file-sha256.");
  }

  if (!vendors) {
    throw new Error(`Missing or unsupported --vendor.\n\n${usage()}`);
  }

  if (!cadPath) {
    throw new Error(`Missing --cad or QUOTE_VENDOR_LIVE_TEST_CAD_PATH.\n\n${usage()}`);
  }

  if (vendors.includes("oshcut") && hasInvalidQuantityToken(rawQuantities)) {
    throw new Error("OSH Cut quantities must be complete positive integer tokens.");
  }
  const sendCutSendSheetPackage = parseSendCutSendSheetPackage(argv, vendors);
  assertSendCutSendCliAdmission({
    vendors,
    rawQuantities,
    quantities,
    manifestPath: sendCutSendManifestPath,
    sheetPackage: sendCutSendSheetPackage,
  });

  const oshcutPackage = parseOshcutPackageMetadata(argv, vendors);
  if (vendors.includes("rmfg") && (hasInvalidQuantityToken(rawQuantities)
    || quantities.length !== 1 || quantities[0] !== 1
    // readFlag ignores inline and singular spellings, which would otherwise default to one.
    || argv.some((arg) => arg === "--quantity" || arg.startsWith("--quantity=") || arg.startsWith("--quantities="))
    || argv.filter((arg) => arg === "--quantities").length > 1
    || (argv.includes("--quantities") && readFlag(argv, "--quantities") === null))) {
    throw new Error("RMFG quotes only quantity 1; pass --quantities 1 when --vendor includes rmfg.");
  }
  if (vendors.includes("oshcut")) {
    assertExactOshcutPackageMetadata(oshcutPackage);
    for (const quantity of quantities) {
      assertOshcutQuantity(quantity);
    }
  }

  return {
    vendors,
    cadPath: path.resolve(cadPath),
    drawingPath: drawingPath ? path.resolve(drawingPath) : null,
    quantities,
    confirmedNonExportControlled: hasNonExportControlledConfirmation(argv, env),
    fabworksPackage: parseFabworksPackageMetadata(argv, vendors, cadPath),
    oshcutPackage,
    rmfgStock: parseRmfgStock(argv, vendors),
    sendCutSendManifestPath: sendCutSendManifestPath
      ? path.resolve(sendCutSendManifestPath)
      : null,
    sendCutSendSheetPackage,
    approvalFilePath: approvalFilePath ? path.resolve(approvalFilePath) : null,
    approvalFileSha256,
  };
}

/** Verifies reviewed approval bytes before staging or provider/session work. */
export async function loadProviderPortalApproval(
  args: SmokeArgs,
): Promise<ProviderPortalApprovalDescriptor | null> {
  const portalVendors = args.vendors.filter((vendor) =>
    vendor === "rmfg" || getExtendedVendorWorkflow(vendor) || (vendor === "sendcutsend" && isSendCutSendSheetLane(args)));
  if (!args.approvalFilePath || !args.approvalFileSha256) {
    if (portalVendors.length > 0) {
      throw new Error(
        "Provider portal evaluation requires --approval-file and --approval-file-sha256 before staging or provider interaction.",
      );
    }
    return null;
  }
  const approval = await readProviderPortalApprovalFile(
    args.approvalFilePath,
    args.approvalFileSha256,
  );
  if (
    !approval
    || portalVendors.length !== 1
    || portalVendors[0] !== approval.providerKey
    || approval.cadPath !== args.cadPath
    || approval.drawingPath !== args.drawingPath
    || JSON.stringify(approval.requestedQuantities) !== JSON.stringify(args.quantities)
  ) {
    throw new Error("Provider portal approval file or digest is invalid for the selected provider.");
  }
  if (approval.providerKey === "rmfg" && (
    args.vendors.length !== 1 || !args.confirmedNonExportControlled || !args.rmfgStock
    || args.quantities.length !== 1 || args.quantities[0] !== 1
    || args.drawingPath !== null || approval.drawingFileSha256 !== null
    || approval.accountMode !== "api_key"
    || approval.allowedOrigins.length !== 1 || approval.allowedOrigins[0] !== RMFG_API_ORIGIN
    || JSON.stringify(approval.artifactScope) !== '["cad_upload","scrubbed_local_evidence"]'
    || !/\.st(?:ep|p)$/i.test(args.cadPath)
    || await fs.realpath(args.cadPath) !== args.cadPath || !(await fs.lstat(args.cadPath)).isFile()
    || await sha256File(args.cadPath) !== approval.cadFileSha256
  )) {
    throw new Error("RMFG requires exact approval for one confirmed STEP file and quantity 1.");
  }
  return approval;
}

async function verifyRmfgCapture(args: SmokeArgs, staged: StagedEvaluationFiles) {
  const approval = await loadProviderPortalApproval(args);
  if (approval?.providerKey !== "rmfg" || !staged.authorization.nonExportControlled
    || staged.drawingPath !== null || staged.authorization.drawingFileSha256 !== null
    || staged.authorization.cadFileSha256 !== approval.cadFileSha256
    || await sha256File(staged.cadPath) !== approval.cadFileSha256) {
    throw new Error("RMFG capture does not match the approved file.");
  }
  return approval;
}

function makeConfig(
  vendor: LiveAutomationVendorName,
  evaluationRuntimeDir: string,
  providerSession = vendor !== "sendcutsend",
): WorkerConfig {
  const genericKeys = [
    "WORKER_POLL_INTERVAL_MS",
    "WORKER_QUANTITY_PRICING_LADDER",
    "WORKER_VENDOR_RATE_LIMIT_MS",
    "WORKER_PRICING_MODEL_ENABLED",
    "WORKER_PRICING_MODEL_MIN_CONFIDENCE",
    "WORKER_HTTP_HOST",
    "QUOTE_ARTIFACT_BUCKET",
    "PORT",
    "WORKER_BUILD_VERSION",
  ] as const;
  // SendCutSend's manifest lane never reaches the provider, so it gets no session configuration.
  const configEnv: NodeJS.ProcessEnv = !providerSession
    ? Object.fromEntries(genericKeys.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }))
    : process.env;
  return loadConfig({
    ...configEnv,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    WORKER_MODE: "live",
    WORKER_LIVE_ADAPTERS: vendor,
    WORKER_NAME: `${vendor}-workflow-smoke`,
    WORKER_TEMP_DIR: evaluationRuntimeDir,
    PLAYWRIGHT_BROWSER_TIMEOUT_MS: process.env.PLAYWRIGHT_BROWSER_TIMEOUT_MS ?? "90000",
  });
}

function scopeRuntimeCredentialPreparation(
  config: WorkerConfig,
  vendor: LiveAutomationVendorName,
): WorkerConfig {
  if (vendor === "xometry") {
    return {
      ...config,
      fictivStorageStatePath: null,
      fictivStorageStateJson: null,
    };
  }

  const withoutXometryCredentials = {
    ...config,
    xometryStorageStatePath: null,
    xometryStorageStateJson: null,
    xometryUserDataDir: null,
    xometryProfileSnapshotBucket: null,
    xometryProfileSnapshotObject: null,
    xometryProfileSnapshotGeneration: null,
  };
  if (vendor === "fictiv") {
    return withoutXometryCredentials;
  }

  return {
    ...withoutXometryCredentials,
    fictivStorageStatePath: null,
    fictivStorageStateJson: null,
  };
}

type VendorRequirementSpec = {
  material: string;
  finish: string;
  specSnapshot: Record<string, unknown> | undefined;
};

/** Material, finish and spec snapshot for the selected vendor's local evaluation lane. */
function vendorRequirementSpec(input: {
  vendor: VendorName;
  cadPath: string;
  fabworksPackage: FabworksPackageMetadata | null;
  oshcutPackage: OshcutPackageMetadata | null;
  rmfgStock: RmfgStockMetadata | null;
  sendCutSendManifest: SendCutSendEvaluationManifest | null;
  sendCutSendSheetPackage?: SendCutSendSheetPackage | null;
}): VendorRequirementSpec {
  const { vendor, cadPath, fabworksPackage, oshcutPackage, rmfgStock, sendCutSendManifest, sendCutSendSheetPackage } = input;
  let material = "6061 aluminum";
  let finish = "as machined";
  let specSnapshot: Record<string, unknown> | undefined;
  if (vendor === "fabworks") {
    if (!isExactFabworksPackageMetadata(fabworksPackage, cadPath)) {
      throw new Error("Fabworks adapter invocation denied: package metadata is missing or invalid.");
    }
    material = fabworksPackage.material;
    specSnapshot = {
      process: fabworksPackage.process,
      geometryFamily: fabworksPackage.geometryFamily,
    };
  } else if (vendor === "oshcut") {
    assertExactOshcutPackageMetadata(oshcutPackage);
    material = oshcutPackage.material === "aluminum_6061_t6"
      ? "Aluminum 6061-T6"
      : "6061 aluminum";
    finish = "Mill finish";
    specSnapshot = {
      process: oshcutPackage.process,
      geometryFamily: oshcutPackage.geometryFamily,
      sheetThicknessInch: oshcutPackage.sheetThicknessInch,
    };
  } else if (vendor === "sendcutsend" && isExactSendCutSendSheetPackage(sendCutSendSheetPackage)) {
    material = sendCutSendSheetPackage.material;
    finish = "Mill finish";
    specSnapshot = {
      process: sendCutSendSheetPackage.process,
      geometryFamily: SENDCUTSEND_SHEET_ENVELOPE.geometryFamily,
      sheetThicknessInch: sendCutSendSheetPackage.thicknessInch,
    };
  } else if (vendor === "rmfg") {
    if (!rmfgStock) {
      throw new Error("RMFG adapter invocation denied: the stated sheet stock is missing.");
    }
    material = rmfgStock.grade;
    finish = "As cut";
    specSnapshot = { process: "sheet_metal_laser_cutting", rmfgStock: { ...rmfgStock } };
  } else if (vendor === "sendcutsend") {
    if (!sendCutSendManifest) {
      throw new Error("SendCutSend adapter invocation denied: reviewed manifest is unavailable.");
    }
    material = sendCutSendManifest.material;
    finish = sendCutSendManifest.finish;
    specSnapshot = {
      process: sendCutSendManifest.process,
      evaluationManifest: sendCutSendManifest,
    };
  }
  return { material, finish, specSnapshot };
}

/**
 * Builds a live-evaluation input from exact provider metadata and a canonical
 * SendCutSend manifest when that local evaluation lane is selected.
 */
function makeInput(input: {
  vendor: VendorName;
  quantity: number;
  cadPath: string;
  drawingPath: string | null;
  stagedCadPath: string;
  stagedDrawingPath: string | null;
  authorization: LiveEvaluationAuthorization;
  fabworksPackage: FabworksPackageMetadata | null;
  oshcutPackage: OshcutPackageMetadata | null;
  rmfgStock: RmfgStockMetadata | null;
  sendCutSendManifest: SendCutSendEvaluationManifest | null;
  sendCutSendSheetPackage?: SendCutSendSheetPackage | null;
  providerPortalApproval: ProviderPortalApprovalDescriptor | null;
  requestedQuantities: number[];
}): VendorQuoteAdapterInput {
  const {
    vendor,
    quantity,
    cadPath,
    drawingPath,
    stagedCadPath,
    stagedDrawingPath,
    authorization,
    sendCutSendManifest,
    providerPortalApproval,
    requestedQuantities,
  } = input;
  const stamp = Date.now();
  const idPrefix = `${vendor}-smoke-q${quantity}`;
  const { material, finish, specSnapshot } = vendorRequirementSpec(input);

  const filePayload = buildLiveEvaluationQuoteFilePayload({
    cadPath,
    drawingPath,
    idPrefix,
    jobId: "job-workflow-smoke",
    stagedCadPath,
    stagedDrawingPath,
    authorization,
  });

  return {
    executionContext: "live_evaluation",
    liveEvaluationAuthorization: authorization,
    providerPortalApproval: providerPortalApproval?.providerKey === vendor
      ? providerPortalApproval
      : undefined,
    providerPortalExecutionScope: providerPortalApproval?.providerKey === vendor
      ? {
          cadPath,
          drawingPath,
          requestedQuantities: [...requestedQuantities],
        }
      : undefined,
    organizationId: "org-workflow-smoke",
    quoteRunId: `${vendor}-workflow-smoke-${stamp}-q${quantity}`,
    requestedQuantity: quantity,
    part: {
      id: `part-${idPrefix}-${stamp}`,
      job_id: "job-workflow-smoke",
      organization_id: "org-workflow-smoke",
      name: `${vendor} Workflow Smoke Part`,
      normalized_key: idPrefix,
      cad_file_id: `cad-${idPrefix}`,
      drawing_file_id: drawingPath ? `drawing-${idPrefix}` : null,
      quantity,
    },
    ...filePayload,
    requirement: {
      id: `req-${idPrefix}`,
      part_id: `part-${idPrefix}-${stamp}`,
      description: `${vendor} workflow smoke test, qty ${quantity}`,
      part_number: "WORKFLOW-SMOKE-001",
      revision: "A",
      material,
      finish,
      tightest_tolerance_inch: sendCutSendManifest?.tightestToleranceInch ?? 0.005,
      quantity,
      quote_quantities: [quantity],
      requested_by_date: null,
      applicable_vendors: [vendor],
      spec_snapshot: specSnapshot,
    },
  };
}

function isVendorAutomationError(error: unknown): error is VendorAutomationError {
  return error instanceof Error && error.name === "VendorAutomationError" && "code" in error;
}

function evaluationSensitivePaths(
  args: SmokeArgs,
  stagedFiles?: StagedEvaluationFiles | null,
  runtimePaths: readonly string[] = [],
) {
  return normalizeEvaluationSensitivePaths([
    args.cadPath,
    args.drawingPath,
    args.sendCutSendManifestPath,
    stagedFiles?.cadPath,
    stagedFiles?.drawingPath,
    ...runtimePaths,
  ]);
}

function normalizeEvaluationSensitivePaths(
  sensitivePaths: readonly (string | null | undefined)[],
) {
  const normalizedPaths = new Set<string>();
  for (const sensitivePath of sensitivePaths) {
    if (typeof sensitivePath !== "string" || sensitivePath.length <= 1) {
      continue;
    }
    normalizedPaths.add(sensitivePath);
    normalizedPaths.add(path.resolve(sensitivePath));
  }
  return [...normalizedPaths];
}

function safeEvaluationText(
  value: unknown,
  sensitivePaths: readonly (string | null | undefined)[],
) {
  return scrubProviderEvidenceText(
    safeSendCutSendEvaluationError(value, sensitivePaths)
      .replace(/(?:<redacted-path>){2,}/g, "<redacted-path>"),
    1_000,
  );
}

function safeEvaluationValue(
  value: unknown,
  sensitivePaths: readonly (string | null | undefined)[],
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return safeEvaluationText(value, sensitivePaths);
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (depth >= 4) {
    return "<bounded-value>";
  }
  if (Array.isArray(value)) {
    try {
      return value.slice(0, 50).map((entry) => safeEvaluationValue(
        entry,
        sensitivePaths,
        depth + 1,
      ));
    } catch {
      return "<unavailable-value>";
    }
  }
  if (value && typeof value === "object") {
    try {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>)
        .slice(0, 100)
        .map(([key, entry]) => [key.slice(0, 120), safeEvaluationValue(
          entry,
          sensitivePaths,
          depth + 1,
        )]));
    } catch {
      return "<unavailable-value>";
    }
  }
  return "<unavailable-value>";
}

const SAFE_EVALUATION_PAYLOAD_KEYS = new Set([
  "vendor",
  "terminalState",
  "reason",
  "reasonCode",
  "detectedFlow",
  "providerInteractionAttempted",
  "providerMutationPossible",
  "orderAttempted",
  "quoteOnly",
  "orderProhibited",
  "priceTrusted",
  "priceGateReason",
  "locatorDriftDetected",
  "requirementsVerified",
  "customerLiveOfferEligible",
  "requiresManualVendorFollowUp",
  "manualFollowUpReason",
  "automationVersion",
  "executionContext",
  "kernelRevision",
  "manifestRevision",
  "envelopeRevision",
  "adapterRevision",
  "fabworksState",
  "oshcutState",
  "sendCutSendState",
  "rmfgState",
  "rmfgEvidence",
  "eligibilityReason",
]);

function safeEvaluationPayload(
  value: Record<string, unknown> | null,
  sensitivePaths: readonly (string | null | undefined)[],
) {
  if (!value) {
    return null;
  }
  const allowlistedValue = Object.fromEntries(
    Object.entries(value).filter(([key]) => SAFE_EVALUATION_PAYLOAD_KEYS.has(key)),
  );
  const safeValue = safeEvaluationValue(allowlistedValue, sensitivePaths);
  if (safeValue && typeof safeValue === "object" && !Array.isArray(safeValue)) {
    return safeValue as Record<string, unknown>;
  }
  return { value: safeValue };
}

function safeEvaluationUrl(
  value: string | null,
): string | null {
  if (value === null) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function safeEvaluationString(
  value: string | null,
  sensitivePaths: readonly (string | null | undefined)[],
) {
  return value === null ? null : safeEvaluationText(value, sensitivePaths);
}

function safeEvaluationOffers(
  offers: readonly VendorQuoteAdapterOffer[],
  sensitivePaths: readonly (string | null | undefined)[],
): VendorQuoteAdapterOffer[] {
  return offers.map((offer) => ({
    providerOptionId: safeEvaluationText(offer.providerOptionId, sensitivePaths),
    providerLabel: safeEvaluationText(offer.providerLabel, sensitivePaths),
    quoteRef: offer.quoteRef === null ? null : "<redacted-quote-ref>",
    quoteUrl: safeEvaluationUrl(offer.quoteUrl),
    unitPriceUsd: offer.unitPriceUsd,
    totalPriceUsd: offer.totalPriceUsd,
    leadTimeBusinessDays: offer.leadTimeBusinessDays,
    shipReceiveBy: safeEvaluationString(offer.shipReceiveBy, sensitivePaths),
    tier: safeEvaluationString(offer.tier, sensitivePaths),
    sourcing: safeEvaluationString(offer.sourcing, sensitivePaths),
    geographicOrigin: offer.geographicOrigin,
    sortRank: offer.sortRank,
    provenance: {
      containerSelector: safeEvaluationText(
        offer.provenance.containerSelector,
        sensitivePaths,
      ),
      providerOptionIdSource: offer.provenance.providerOptionIdSource,
      priceSource: offer.provenance.priceSource,
      leadTimeSource: offer.provenance.leadTimeSource,
      geographicOriginSource: offer.provenance.geographicOriginSource,
    },
    rawPayload: {
      normalizationRevision: "provider-live-evaluation-offer.v1",
      sourcePayloadRetained: false,
    },
  }));
}

const SENSITIVE_NATIVE_FIELD_MARKERS = [
  "token", "session", "authorization", "cookie", "password", "secret", "apikey", "api-key", "api_key",
  ...["account", "customer", "order", "quote"].flatMap((prefix) => [`${prefix}id`, `${prefix}-id`, `${prefix}_id`]),
];
const NATIVE_FIELD_CHARACTERS = new Set("abcdefghijklmnopqrstuvwxyz0123456789_-".split(""));

/** Scan each assignment once; do not backtrack over arbitrary provider text. */
function hasSensitiveNativeAssignment(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== ":" && value[index] !== "=") {
      continue;
    }
    let end = index;
    while (end > 0 && value[end - 1].trim() === "") {
      end -= 1;
    }
    let start = end;
    while (start > 0 && NATIVE_FIELD_CHARACTERS.has(value[start - 1].toLowerCase())) {
      start -= 1;
    }
    const name = value.slice(start, end).toLowerCase();
    if (SENSITIVE_NATIVE_FIELD_MARKERS.some((marker) => name.endsWith(marker)
      || name.includes(`${marker}-`) || name.includes(`${marker}_`))) {
      return true;
    }
  }
  return false;
}

/** Detect address substrings, including surrounding punctuation and multiple @ signs. */
function hasNativeEmailToken(value: string): boolean {
  return value.split(/\s+/).some((token) => {
    const segments = token.split("@");
    for (let index = 1; index < segments.length; index += 1) {
      const domain = segments[index];
      // An interior dot with text on both sides establishes a candidate
      // substring. A trailing dot must not hide an earlier interior dot.
      const dot = domain.indexOf(".", 1);
      if (segments[index - 1].length > 0 && dot > 0 && dot < domain.length - 1) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Preserve validated structured facts exactly, or withhold the result. Generic
 * redaction can collapse IDs or corrupt selectors into misleading evidence.
 */
function safeStructuredNativeText(
  value: string,
  sensitivePaths: readonly (string | null | undefined)[],
): string {
  if (safeSendCutSendEvaluationError(value, sensitivePaths) !== value
    || hasSensitiveNativeAssignment(value) || hasNativeEmailToken(value)
    || /[\r\n]/.test(value) || value.includes("\0")) {
    throw new Error("Native evidence contains sensitive structured text.");
  }
  return value;
}

/** Serialize a closed native shape: preserve safe structured facts and scrub display prose. */
function safeNativeCurrencyOffers(
  offers: readonly LocalNativeCurrencyOffer[],
  sensitivePaths: readonly (string | null | undefined)[],
  refs: string[],
): LocalNativeCurrencyOffer[] {
  const text = (value: string) => safeEvaluationText(value, sensitivePaths);
  const nullable = (value: string | null) => safeEvaluationString(value, sensitivePaths);
  const structured = (value: string) => safeStructuredNativeText(value, sensitivePaths);
  const anchor = (value: LocalNativeCurrencyOffer["money"]["provenance"]["unitAmount"]) => ({
    source: value.source, selector: structured(value.selector),
  });
  return offers.map((offer) => ({
    providerOptionId: structured(offer.providerOptionId), providerLabel: text(offer.providerLabel), quantity: offer.quantity,
    money: {
      currency: offer.money.currency, unitAmount: offer.money.unitAmount, totalAmount: offer.money.totalAmount,
      provenance: {
        unitAmount: anchor(offer.money.provenance.unitAmount),
        totalAmount: anchor(offer.money.provenance.totalAmount),
        unitCurrency: anchor(offer.money.provenance.unitCurrency),
        totalCurrency: anchor(offer.money.provenance.totalCurrency),
      },
    },
    leadTimeBusinessDays: offer.leadTimeBusinessDays, shipReceiveBy: offer.shipReceiveBy,
    tier: nullable(offer.tier), sourcing: nullable(offer.sourcing), geographicOrigin: offer.geographicOrigin,
    provenance: {
      containerSelector: structured(offer.provenance.containerSelector), providerOptionIdSource: offer.provenance.providerOptionIdSource,
      leadTimeSource: offer.provenance.leadTimeSource, geographicOriginSource: offer.provenance.geographicOriginSource,
    },
    validUntil: offer.validUntil, validityDurationDays: offer.validityDurationDays,
    validitySource: offer.validitySource, validityTerms: nullable(offer.validityTerms), artifactRefs: [...refs],
  }));
}

function safeEvaluationArtifacts(
  artifacts: readonly VendorArtifact[],
  sensitivePaths: readonly (string | null | undefined)[],
): VendorArtifact[] {
  return artifacts.map((artifact) => ({
    ...artifact,
    label: safeEvaluationText(artifact.label, sensitivePaths),
    localPath: "<redacted-artifact-path>",
  }));
}

function artifactEvidenceRefs(artifacts: readonly VendorArtifact[]): string[] {
  return artifacts.map((artifact, index) =>
    `${artifact.kind}:${index + 1}:${artifact.label.slice(0, 120)}`);
}

function payloadString(
  payload: Record<string, unknown> | null,
  ...keys: string[]
): string | null {
  for (const key of keys) {
    const value = payload?.[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function buildLiveEvaluationEvidence(input: {
  vendor: VendorName;
  quantity: number;
  startedAt: string;
  authorization?: LiveEvaluationAuthorization | null;
  accountMode?: string | null;
  status?: string | null;
  offers?: readonly VendorQuoteAdapterOffer[];
  artifacts?: readonly VendorArtifact[];
  rawPayload?: Record<string, unknown> | null;
  errorCode?: string | null;
  errorPayload?: Record<string, unknown> | null;
  validUntil?: string | null;
  validityDurationDays?: number | null;
  validitySource?: "vendor_date" | "vendor_duration" | null;
  validityTerms?: string | null;
}): LiveEvaluationEvidenceV1 {
  const artifacts = input.artifacts ?? [];
  const refs = artifactEvidenceRefs(artifacts);
  const terminalState = payloadString(input.errorPayload ?? null, "terminalState")
    ?? input.errorCode
    ?? payloadString(input.rawPayload ?? null, "terminalState", "detectedFlow")
    ?? input.status
    ?? "unavailable";
  return {
    schemaVersion: "provider-live-evaluation-evidence.v1",
    providerKey: input.vendor,
    manifestRevision: payloadString(input.rawPayload ?? input.errorPayload ?? null, "manifestRevision")
      ?? "provider-manifest.v1",
    envelopeRevision: payloadString(input.rawPayload ?? input.errorPayload ?? null, "envelopeRevision")
      ?? "provider-capability-envelope.v1",
    adapterRevision: payloadString(
      input.rawPayload ?? input.errorPayload ?? null,
      "adapterRevision",
      "automationVersion",
    ) ?? "unknown",
    adapterContractRevision: PROVIDER_ADAPTER_CONTRACT_REVISION,
    cadFileSha256: input.authorization?.cadFileSha256 ?? null,
    drawingFileSha256: input.authorization?.drawingFileSha256 ?? null,
    accountMode: input.accountMode ?? "unknown",
    startedAt: input.startedAt,
    completedAt: new Date().toISOString(),
    terminalState,
    normalizedOffers: (input.offers ?? []).map((offer) => ({
      ...offer,
      quantity: input.quantity,
      validUntil: input.validUntil ?? null,
      validityDurationDays: input.validityDurationDays ?? null,
      validitySource: input.validitySource ?? null,
      validityTerms: input.validityTerms ?? null,
      artifactRefs: [...refs],
    })),
    artifactRefs: refs,
    persistence: {
      localOnly: true,
      customerOfferPersistence: false,
      providerAdmission: false,
    },
  };
}

function exactHost(rawUrl: string): string {
  return new URL(rawUrl).hostname.toLowerCase();
}

function adapterContractDefinition(
  vendor: LiveAutomationVendorName,
): ProviderAdapterContractDefinition {
  const workflow = getExtendedVendorWorkflow(vendor);
  let allowedHosts: string[];
  if (workflow) {
    allowedHosts = [...new Set([
      exactHost(workflow.publicUrl),
      exactHost(workflow.loginUrl),
      exactHost(workflow.uploadUrl),
    ])];
  } else if (vendor === "xometry") {
    allowedHosts = ["www.xometry.com"];
  } else if (vendor === "fictiv") {
    allowedHosts = ["app.fictiv.com"];
  } else if (vendor === "sendcutsend") {
    allowedHosts = ["app.sendcutsend.com"];
  } else if (vendor === "rmfg") {
    allowedHosts = ["api.rmfg.com"];
  } else {
    throw new Error(`Provider adapter contract is unavailable for ${vendor}.`);
  }
  return {
    provider: vendor,
    allowedHosts,
    selectors: { cadUpload: "input[type='file']" },
    requirements: {
      quoteOnly: true,
      orderProhibited: true,
      isolatedSession: true,
    },
  };
}

function contractFailure(error: unknown, vendor: LiveAutomationVendorName): unknown {
  if (!isVendorAutomationError(error)) {
    return error;
  }
  const result = evaluateProviderAdapterFailureContract(error);
  if (result.ok) {
    return error;
  }
  return new Error(
    `${vendor} provider adapter failure contract failed: ${result.violations.join(", ")}`,
  );
}

/** Bounds and redacts a CLI-visible evaluation failure without changing its source error. */
export function safeTopLevelEvaluationError(
  error: unknown,
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
) {
  return safeEvaluationText(error, normalizeEvaluationSensitivePaths([
    readFlag(argv, "--cad"),
    readFlag(argv, "--drawing"),
    readFlag(argv, "--sendcutsend-manifest"),
    env.QUOTE_VENDOR_LIVE_TEST_CAD_PATH,
    env.QUOTE_VENDOR_LIVE_TEST_DRAWING_PATH,
    env.QUOTE_VENDOR_SENDCUTSEND_MANIFEST_PATH,
    env.WORKER_TEMP_DIR,
  ]));
}

export function buildErrorRow(
  vendor: VendorName,
  quantity: number,
  startedAt: string,
  startMs: number,
  error: unknown,
  sensitivePaths: readonly (string | null | undefined)[] = [],
  evidenceContext: {
    authorization?: LiveEvaluationAuthorization | null;
    accountMode?: string | null;
  } = {},
): SmokeRow {
  const vendorError = isVendorAutomationError(error) ? error : null;
  const normalizedSensitivePaths = normalizeEvaluationSensitivePaths(sensitivePaths);

  const artifacts = safeEvaluationArtifacts(
    vendorError?.artifacts ?? [],
    normalizedSensitivePaths,
  );
  const errorPayload = vendorError
    ? safeEvaluationPayload(vendorError.payload, normalizedSensitivePaths)
    : null;
  const errorCode = vendorError ? String(vendorError.code) : null;
  return {
    executionContext: "live_evaluation",
    vendor,
    quantity,
    startedAt,
    elapsedSec: (Date.now() - startMs) / 1000,
    status: null,
    totalPriceUsd: null,
    unitPriceUsd: null,
    leadTimeBusinessDays: null,
    quoteUrl: null,
    offers: [],
    artifacts,
    rawPayload: null,
    errorCode,
    errorPayload,
    error: safeEvaluationText(error, normalizedSensitivePaths),
    cleanupError: null,
    evidence: buildLiveEvaluationEvidence({
      vendor,
      quantity,
      startedAt,
      authorization: evidenceContext.authorization,
      accountMode: evidenceContext.accountMode,
      artifacts,
      errorCode,
      errorPayload,
    }),
  };
}

function formatPrice(value: number | null): string {
  return value === null ? "-" : `$${value.toFixed(2)}`;
}

function formatBusinessDays(value: number | null): string {
  return value === null ? "-" : `${value} days`;
}

export function formatRow(row: SmokeRow) {
  const line = formatRowOutcome(row);
  const cleanup = row.supplierCartCleanup;
  return cleanup?.manualRemovalRequired
    ? `${line} | SUPPLIER CART CLEANUP NEEDED (${cleanup.status}): remove the test part manually`
    : line;
}

function formatRowOutcome(row: SmokeRow) {
  if (row.error) {
    const code = row.errorCode ? ` ${row.errorCode}` : "";
    return `  ${row.vendor} qty ${row.quantity}: ERROR${code} (${row.elapsedSec.toFixed(1)}s) - ${row.error}`;
  }

  if (row.cleanupError) {
    return `  ${row.vendor} qty ${row.quantity}: CLEANUP ERROR (${row.elapsedSec.toFixed(1)}s) - ${row.cleanupError}`;
  }

  const native = row.evidence.nativeCurrencyOffers?.[0];
  if (native) {
    return [
      `  ${row.vendor} qty ${row.quantity}: ${row.status}`,
      `total ${native.money.currency} ${native.money.totalAmount.toFixed(2)}`,
      `unit ${native.money.currency} ${native.money.unitAmount.toFixed(2)}`,
      `lead ${formatBusinessDays(native.leadTimeBusinessDays)}`,
      `${row.elapsedSec.toFixed(1)}s`,
    ].join(" | ");
  }
  return [
    `  ${row.vendor} qty ${row.quantity}: ${row.status}`,
    `total ${formatPrice(row.totalPriceUsd)}`,
    `unit ${formatPrice(row.unitPriceUsd)}`,
    `lead ${formatBusinessDays(row.leadTimeBusinessDays)}`,
    `${row.elapsedSec.toFixed(1)}s`,
  ].join(" | ");
}

/** Keep native evidence out of the legacy USD fields, offer lists and raw payload. */
function nativeCurrencyRow(input: {
  result: LocalNativeCurrencyEvaluationResult; vendor: LiveAutomationVendorName; quantity: number;
  startedAt: string; startMs: number; authorization: LiveEvaluationAuthorization;
  accountMode: string; sensitivePaths: readonly (string | null | undefined)[];
  adapterInput: VendorQuoteAdapterInput;
}): SmokeRow {
  const { result, vendor, quantity, startedAt, startMs, authorization, accountMode, sensitivePaths } = input;
  const artifacts = safeEvaluationArtifacts(result.artifacts, sensitivePaths);
  const evidence = buildLiveEvaluationEvidence({ vendor, quantity, startedAt, authorization, accountMode,
    status: result.status, artifacts });
  const safeResult = assertLocalNativeCurrencyResult({
    ...result, artifacts,
    manifestRevision: safeStructuredNativeText(result.manifestRevision, sensitivePaths),
    envelopeRevision: safeStructuredNativeText(result.envelopeRevision, sensitivePaths),
    adapterRevision: safeStructuredNativeText(result.adapterRevision, sensitivePaths),
    nativeOffers: safeNativeCurrencyOffers(result.nativeOffers, sensitivePaths, evidence.artifactRefs),
  }, input.adapterInput, vendor);
  return {
    executionContext: "live_evaluation", vendor, quantity, startedAt, elapsedSec: (Date.now() - startMs) / 1000,
    status: result.status, totalPriceUsd: null, unitPriceUsd: null, leadTimeBusinessDays: null, quoteUrl: null,
    offers: [], artifacts, rawPayload: null, errorCode: null, errorPayload: null, error: null, cleanupError: null,
    evidence: {
      ...evidence, manifestRevision: safeResult.manifestRevision,
      envelopeRevision: safeResult.envelopeRevision,
      adapterRevision: safeResult.adapterRevision,
      nativeCurrencyContractRevision: LOCAL_NATIVE_CURRENCY_CONTRACT_REVISION,
      nativeCurrencyOffers: safeResult.nativeOffers,
    },
  };
}

/**
 * Runs one quantity from captured bytes after provider-specific admission is
 * revalidated before registry construction or any adapter/provider call.
 */
/**
 * SendCutSend's manifest lane evaluates offline, so it never reaches the
 * provider or the switch; its sheet lane (OVD-1056) reaches the provider.
 */
function isLiveProviderVendor(
  vendor: VendorName,
  args: Pick<SmokeArgs, "vendors" | "sendCutSendSheetPackage">,
): boolean {
  return vendor !== "sendcutsend" || isSendCutSendSheetLane(args);
}

/**
 * Revalidates provider-specific admission before registry construction or any
 * adapter/provider call.
 */
async function assertQuoteAdmission(
  args: SmokeArgs,
  vendor: LiveAutomationVendorName,
  quantity: number,
  stagedFiles: StagedEvaluationFiles,
  sendCutSendManifest: SendCutSendEvaluationManifest | null,
): Promise<void> {
  assertFabworksPackageMetadata(args, vendor);
  if (vendor === "rmfg" && (!args.rmfgStock || quantity !== 1)) {
    throw new Error("RMFG adapter invocation denied: it quotes only quantity 1 on the stated sheet stock.");
  }
  if (vendor === "oshcut") {
    assertExactOshcutPackageMetadata(args.oshcutPackage);
    assertOshcutQuantity(quantity);
  }
  if (vendor === "sendcutsend" && isSendCutSendSheetLane(args)) {
    if (sendCutSendManifest) {
      throw new Error("SendCutSend adapter invocation denied: the sheet lane takes no manifest.");
    }
    assertSendCutSendSheetQuantity(quantity);
  } else if (vendor === "sendcutsend") {
    const exactManifest = parseSendCutSendEvaluationManifest(sendCutSendManifest);
    if (!args.vendors.includes("sendcutsend") || !exactManifest) {
      throw new Error("SendCutSend adapter invocation denied: reviewed manifest is unavailable.");
    }
    assertSendCutSendManifestInvocation(exactManifest, args);
    await verifyStagedSendCutSendBytes(args, exactManifest, stagedFiles);
    if (!exactManifest.quantities.includes(quantity)) {
      throw new Error("SendCutSend adapter invocation denied: quantity is not manifest-bound.");
    }
  }
}

/** A contract failure still links the artifacts the adapter returned. */
async function recordFailedRunArtifacts(
  runArtifacts: LiveHarnessRunArtifacts | null,
  row: SmokeRow,
  adapterResult: VendorQuoteAdapterOutput | null,
  error: unknown,
): Promise<void> {
  const vendorError = isVendorAutomationError(error) ? error : null;
  const errorUrl = vendorError?.payload.url;
  await recordRunArtifacts(
    runArtifacts,
    row,
    adapterResult?.quoteUrl ?? (typeof errorUrl === "string" ? errorUrl : null),
    adapterResult?.artifacts ?? vendorError?.artifacts ?? [],
  );
}

function attachEvaluationHooks(
  input: VendorQuoteAdapterInput,
  vendor: LiveAutomationVendorName,
  args: SmokeArgs,
  staged: StagedEvaluationFiles,
  artifacts: LiveHarnessRunArtifacts | null,
) {
  if (vendor === "rmfg") {
    input.beforeProviderDisclosure = async () => { await verifyRmfgCapture(args, staged); };
  }
  const capture = artifacts?.screenshotHook(vendor, input.requestedQuantity);
  if (capture) input.harnessPriceCaptureHook = capture;
}

export async function runQuote(
  config: WorkerConfig,
  args: SmokeArgs,
  vendor: LiveAutomationVendorName,
  quantity: number,
  stagedFiles: StagedEvaluationFiles,
  buildRegistry: typeof buildLiveEvaluationAdapterRegistry = buildLiveEvaluationAdapterRegistry,
  sendCutSendManifest: SendCutSendEvaluationManifest | null = null,
  providerPortalApproval: ProviderPortalApprovalDescriptor | null = null,
  killSwitchReader?: ProviderKillSwitchReader,
  runArtifacts: LiveHarnessRunArtifacts | null = null,
): Promise<SmokeRow> {
  if (vendor === "oshcut") assertOshcutWorkerGates(config);
  await assertQuoteAdmission(args, vendor, quantity, stagedFiles, sendCutSendManifest);
  if (vendor === "rmfg") providerPortalApproval = await verifyRmfgCapture(args, stagedFiles);
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const registry = buildRegistry(config);
  const adapter = registry[vendor];
  const sensitivePaths = evaluationSensitivePaths(
    args,
    stagedFiles,
    [config.workerTempDir],
  );
  const accountMode = vendor === "sendcutsend" && !isSendCutSendSheetLane(args)
    ? "local_reviewed_manifest"
    : providerPortalApproval?.accountMode ?? "isolated_authenticated_session";

  if (!adapter) {
    return buildErrorRow(
      vendor,
      quantity,
      startedAt,
      startMs,
      new Error(`${vendor} adapter is not enabled.`),
      sensitivePaths,
      {
        authorization: stagedFiles.authorization,
        accountMode,
      },
    );
  }

  process.stdout.write(`\n>>> Quoting ${vendor} qty ${quantity}... `);

  let row: SmokeRow;
  let adapterResult: VendorQuoteAdapterOutput | null = null;
  try {
    const adapterInput = makeInput({
        vendor,
        quantity,
        cadPath: args.cadPath,
        drawingPath: args.drawingPath,
        stagedCadPath: stagedFiles.cadPath,
        stagedDrawingPath: stagedFiles.drawingPath,
        authorization: stagedFiles.authorization,
        fabworksPackage: args.fabworksPackage ?? null,
        oshcutPackage: args.oshcutPackage ?? null,
        rmfgStock: args.rmfgStock ?? null,
        sendCutSendManifest,
        sendCutSendSheetPackage: args.sendCutSendSheetPackage ?? null,
        providerPortalApproval,
        requestedQuantities: args.quantities,
      });
    attachEvaluationHooks(adapterInput, vendor, args, stagedFiles, runArtifacts);
    const evaluate = (input: VendorQuoteAdapterInput) => adapter.evaluateLocally
      ? adapter.evaluateLocally(input)
      : adapter.quote(input);
    const reachesProvider = isLiveProviderVendor(vendor, args)
      && (!adapter.evaluateLocally || adapter.evaluateLocallyReachesProvider !== false);
    const result = reachesProvider
      ? await guardOperatorQuote(vendor, evaluate, killSwitchReader)(adapterInput)
      : await evaluate(adapterInput);
    if (!isLocalNativeCurrencyResult(result)) adapterResult = result;
    if (isLocalNativeCurrencyResult(result)) {
      const validated = assertLocalNativeCurrencyResult(result, adapterInput, vendor);
      const nativeRow = nativeCurrencyRow({ result: validated, vendor, quantity, startedAt, startMs,
        authorization: stagedFiles.authorization, accountMode, sensitivePaths, adapterInput });
      nativeRow.supplierCartCleanup = reportSupplierCartCleanup({ vendor, quantity, payload: validated });
      console.log("done (local native-currency evidence)");
      return nativeRow;
    }
    const contract = assertProviderAdapterContract({
      definition: adapterContractDefinition(vendor),
      adapterInput,
      output: result,
    });
    console.log("done");
    const offers = safeEvaluationOffers(contract.normalizedOffers, sensitivePaths);
    const artifacts = safeEvaluationArtifacts(result.artifacts, sensitivePaths);
    const rawPayload = safeEvaluationPayload(result.rawPayload, sensitivePaths);
    row = {
      executionContext: "live_evaluation",
      vendor,
      quantity,
      startedAt,
      elapsedSec: (Date.now() - startMs) / 1000,
      status: result.status,
      totalPriceUsd: offers[0]?.totalPriceUsd ?? null,
      unitPriceUsd: offers[0]?.unitPriceUsd ?? null,
      leadTimeBusinessDays: offers[0]?.leadTimeBusinessDays ?? null,
      quoteUrl: safeEvaluationUrl(result.quoteUrl),
      offers,
      artifacts,
      rawPayload,
      errorCode: null,
      errorPayload: null,
      error: null,
      cleanupError: null,
      evidence: buildLiveEvaluationEvidence({
        vendor,
        quantity,
        startedAt,
        authorization: stagedFiles.authorization,
        accountMode,
        status: result.status,
        offers,
        artifacts,
        rawPayload,
        validUntil: result.validUntil,
        validityDurationDays: result.validityDurationDays,
        validitySource: result.validitySource,
        validityTerms: result.validityTerms,
      }),
    };
    row.supplierCartCleanup = reportSupplierCartCleanup({ vendor, quantity, payload: result.rawPayload });
    await recordRunArtifacts(runArtifacts, row, result.quoteUrl, result.artifacts);
  } catch (error) {
    console.log("FAILED");
    // Report uncertain supplier cleanup even when an interruption stops the run.
    const supplierCartCleanup = reportSupplierCartCleanup({
      vendor,
      quantity,
      payload: isVendorAutomationError(error) ? error.payload : adapterResult?.rawPayload,
    });
    // A switched-off supplier or a spent daily cap stops the whole run.
    if (error instanceof ProviderKillSwitchError || error instanceof ProviderDispatchRefusedError) throw error;
    row = buildErrorRow(
      vendor,
      quantity,
      startedAt,
      startMs,
      contractFailure(error, vendor),
      sensitivePaths,
      {
        authorization: stagedFiles.authorization,
        accountMode,
      },
    );
    row.supplierCartCleanup = supplierCartCleanup;
    await recordFailedRunArtifacts(runArtifacts, row, adapterResult, error);
  }

  return row;
}

/** Links one row to its operator-local artifacts; a linking failure never masks the quote row. */
async function recordRunArtifacts(
  runArtifacts: LiveHarnessRunArtifacts | null,
  row: SmokeRow,
  rawQuoteUrl: string | null,
  rawArtifacts: readonly VendorArtifact[],
) {
  if (!runArtifacts) return;
  try {
    await runArtifacts.recordResult({
      provider: row.vendor,
      requestedQuantity: row.quantity,
      quoteUrl: rawQuoteUrl,
      status: row.status,
      errorCode: row.errorCode,
      totalPriceUsd: row.totalPriceUsd,
      leadTimeBusinessDays: row.leadTimeBusinessDays,
      artifacts: rawArtifacts,
    });
  } catch (error) {
    console.warn(`Live harness artifact linking failed (${error instanceof Error ? error.name : "unknown"}).`);
  }
}

/**
 * Validates provider metadata and quantity bounds before configuration, then
 * reuses one authorized byte capture and performs one cleanup after the batch.
 */
export async function runEvaluationBatch(
  args: SmokeArgs,
  dependencies: EvaluationBatchDependencies = {},
): Promise<SmokeRow[]> {
  assertFabworksPackageMetadata(args);
  assertOshcutBatch(args);
  const rmfgApproval = args.vendors.includes("rmfg") ? await loadProviderPortalApproval(args) : null;
  await assertOperatorProvidersEnabled(
    args.vendors.filter((vendor) => isLiveProviderVendor(vendor, args) && !OFFLINE_EVALUATION_PORTAL_VENDORS.has(vendor)),
    dependencies.killSwitchReader,
  );
  const sendCutSendManifest = await loadSendCutSendEvaluationManifest(args);
  const providerPortalApproval = rmfgApproval ?? await loadProviderPortalApproval(args);
  const buildRegistry = dependencies.buildRegistry ?? buildLiveEvaluationAdapterRegistry;
  const makeVendorConfig = dependencies.makeVendorConfig ?? makeConfig;
  const prepareConfig = dependencies.prepareConfig ?? prepareRuntimeSecrets;
  const stageFiles = dependencies.stageFiles ?? stageLiveEvaluationFiles;
  const runArtifacts = dependencies.runArtifacts
    ? await openLiveHarnessRunArtifacts(dependencies.runArtifacts)
    : null;
  if (runArtifacts) {
    console.log(`  Run artifacts: ${runArtifacts.runId} (screenshots ${dependencies.runArtifacts?.screenshots ? "on" : "off"})`);
  }
  const runtimeBaseDir = process.env.WORKER_TEMP_DIR ?? os.tmpdir();
  await fs.mkdir(runtimeBaseDir, { recursive: true, mode: 0o700 });
  const batchRuntimeDir = await fs.mkdtemp(
    path.join(runtimeBaseDir, "overdrafter-live-provider-"),
  );
  const credentialRuntimeDir = path.join(batchRuntimeDir, "private");
  const evidenceRuntimeDir = path.join(batchRuntimeDir, "evidence");
  let stagedFiles: StagedEvaluationFiles | null = null;
  const rows: SmokeRow[] = [];
  let primaryError: unknown;
  const cleanupFailures: unknown[] = [];

  try {
    await Promise.all([
      fs.mkdir(credentialRuntimeDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(evidenceRuntimeDir, { recursive: true, mode: 0o700 }),
    ]);
    stagedFiles = await stageFiles({
      cadPath: args.cadPath,
      drawingPath: args.drawingPath,
      confirmedNonExportControlled: args.confirmedNonExportControlled,
    });
    if (rmfgApproval) await verifyRmfgCapture(args, stagedFiles);
    if (sendCutSendManifest) {
      await verifyStagedSendCutSendBytes(args, sendCutSendManifest, stagedFiles);
    }
    for (const vendor of args.vendors) {
      const workflow = getExtendedVendorWorkflow(vendor);
      const providerSession = vendor !== "rmfg" && isLiveProviderVendor(vendor, args);
      const scopedConfig = scopeRuntimeCredentialPreparation(
        vendor === "sendcutsend" || vendor === "rmfg"
          ? makeVendorConfig(vendor, credentialRuntimeDir, providerSession)
          : makeVendorConfig(vendor, credentialRuntimeDir),
        vendor,
      );
      const preparedConfig = providerSession
        ? await prepareConfig(scopedConfig)
        : scopedConfig;
      const config = {
        ...preparedConfig,
        workerTempDir: evidenceRuntimeDir,
      };

      console.log(`\n## ${workflow?.displayName ?? vendor}`);
      if (vendor === "rmfg") console.log(`  Authentication mode: ${rmfgApproval?.accountMode}`);
      else console.log(`  Session state: ${config.vendorStorageStateDir ? "configured" : "not configured"}`);

      for (const quantity of args.quantities) {
        const row = await runQuote(
          config,
          args,
          vendor,
          quantity,
          stagedFiles,
          buildRegistry,
          sendCutSendManifest,
          providerPortalApproval,
          dependencies.killSwitchReader,
          runArtifacts,
        );
        rows.push(row);
      }
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (stagedFiles) {
      try {
        await stagedFiles.cleanup();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    try {
      await fs.rm(credentialRuntimeDir, { recursive: true, force: true });
    } catch (error) {
      cleanupFailures.push(error);
    }
    if (!rows.some((row) => row.artifacts.length > 0)) {
      try {
        await fs.rm(batchRuntimeDir, { recursive: true, force: true });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  if (primaryError !== undefined) {
    if (cleanupFailures.length > 0) {
      throw new AggregateError(
        [primaryError, ...cleanupFailures],
        "Live provider evaluation and private cleanup both failed.",
      );
    }
    throw primaryError;
  }

  if (cleanupFailures.length > 0 && rows.length === 0) {
    if (cleanupFailures.length === 1) {
      throw cleanupFailures[0];
    }
    throw new AggregateError(
      cleanupFailures,
      "Live provider evaluation private cleanup failed.",
    );
  }

  if (cleanupFailures.length > 0) {
    const sensitivePaths = evaluationSensitivePaths(
      args,
      stagedFiles,
      [batchRuntimeDir, credentialRuntimeDir, evidenceRuntimeDir],
    );
    const cleanupError = safeSendCutSendEvaluationError(
      cleanupFailures
        .map((failure) => safeSendCutSendEvaluationError(failure, sensitivePaths))
        .join("; "),
      sensitivePaths,
    );
    for (const row of rows) {
      row.cleanupError = cleanupError;
    }
  }

  return rows;
}

/** Writes path-free startup status suitable for captured CLI output. */
export function writeEvaluationStartupSummary(
  args: SmokeArgs,
  writeLine: (line: string) => void = console.log,
) {
  writeLine(`Live provider evaluation - vendors: [${args.vendors.join(", ")}], quantities: [${args.quantities.join(", ")}]`);
  writeLine("  CAD: selected");
  writeLine(`  Drawing: ${args.drawingPath ? "selected" : "not selected"}`);
}

/** Shared by the executable CLI and synthetic integration checks. */
export async function writeEvaluationResults(rows: readonly SmokeRow[], outPath: string): Promise<void> {
  await fs.writeFile(outPath, JSON.stringify(rows, null, 2), {
    encoding: "utf8", mode: 0o600, flag: "wx",
  });
}

async function main() {
  const args = parseSmokeArgs(process.argv.slice(2));

  writeEvaluationStartupSummary(args);
  const rows = await runEvaluationBatch(args, { runArtifacts: liveHarnessArtifactOptions(process.env) });

  console.log("\nEvaluation results:");
  for (const row of rows) {
    console.log(formatRow(row));
  }

  const outPrefix = args.vendors.length === 1 ? args.vendors[0] : "live-providers";
  const outPath = path.join(os.tmpdir(), `${outPrefix}-workflow-smoke-${Date.now()}.json`);
  await writeEvaluationResults(rows, outPath);
  console.log(`\nFull results written to: ${outPath}`);

  if (rows.some((row) => row.error || row.cleanupError)) {
    process.exitCode = 1;
  }
}

const invokedAsScript = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (invokedAsScript) {
  try {
    await main();
  } catch (error) {
    console.error(safeTopLevelEvaluationError(error, process.argv.slice(2)));
    process.exitCode = 1;
  }
}
