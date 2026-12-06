/**
 * Splits a STEP file into the parts and subassemblies it contains.
 *
 * `analyzeStepAssembly` reads the product structure (PRODUCT, PRODUCT_DEFINITION, NEXT_ASSEMBLY_USAGE_OCCURRENCE
 * and the shape representations behind them) and returns the hierarchy, a flat bill of materials with
 * quantities, and a geometry signature per body. Parts are grouped per part, not per solid, and
 * duplicates written as separate products are merged when their name and geometry both match.
 * `createStepExtractor` writes any part, or any single body of a multi-body part, as a standalone STEP file.
 *
 * Pure text processing: no OpenCascade, no native code. Colors, layers, PMI and assembly placements
 * are not carried into extracted files.
 */

import { createHash } from "node:crypto";
import {
  canonicalEntityText,
  complexPartNames,
  encodeStepString,
  forEachEntityRef,
  indexStep,
  parseStepEntity,
  refId,
  remapEntityText,
  StepFormatError,
  stepPart,
  strValue,
  isCutString,
  usesValueInstance,
  type StepArg,
  type StepEntity,
  type StepParseBudget,
  type StepIndex,
} from "./step-part21.js";

export type StepReadLimits = {
  maxChars: number;
  maxEntities: number;
  maxProducts: number;
  maxOccurrences: number;
  maxBodies: number;
  maxDepth: number;
  /** Entities visited while hashing body geometry, across the whole file. */
  maxGeometryVisits: number;
  /** Characters of entity text scanned while hashing geometry (or collecting one extracted file). */
  maxGeometryChars: number;
  /** Argument values parsed across the whole file (each costs an object). */
  maxParsedValues: number;
  /** Steps spent following links between representations, across all products. */
  maxLinkSteps: number;
  /** Entities one extracted file may contain. */
  maxExtractEntities: number;
  /** Entities reachable from one body (its reference closure), checked while it is walked. */
  maxClosureEntities: number;
  /** References followed while walking geometry, across the whole file; each is charged before it is queued. */
  maxReferences: number;
};

export const DEFAULT_STEP_READ_LIMITS: StepReadLimits = {
  maxChars: 500_000_000,
  maxEntities: 5_000_000,
  maxProducts: 100_000,
  maxOccurrences: 500_000,
  maxBodies: 200_000,
  maxDepth: 64,
  maxGeometryVisits: 100_000_000,
  maxGeometryChars: 1_000_000_000,
  maxParsedValues: 4_000_000,
  maxLinkSteps: 5_000_000,
  maxExtractEntities: 5_000_000,
  maxClosureEntities: 2_000_000,
  maxReferences: 20_000_000,
};

export type StepUnsupportedReason =
  | "empty"
  | "not_step"
  | "too_large"
  | "no_product_structure"
  | "unsupported_encoding"
  | "assembly_cycle"
  | "limits_exceeded"
  | "corrupt"
  /** The sandboxed reader ran out of memory or time, or was killed (see step-sandbox.ts). A reader that fails on its own is `corrupt`. */
  | "resource_limit";

export type StepBodyInfo = {
  /** The solid's entity number in the source file. */
  entityId: number;
  /** The shape representation holding it. */
  representationId: number;
  name: string;
  kind: "solid" | "surface";
  /** The B-rep shape representation type an extracted file declares for this body (checked during analysis). */
  representationType: string;
  /** Hash of the body's geometry: independent of entity numbers, names and colors. */
  signature: string;
};

export type StepPartInfo = {
  /** Stable for the same names and geometry. */
  key: string;
  name: string;
  /** The PRODUCT id attribute, often the part number. */
  partNumber: string | null;
  bodies: StepBodyInfo[];
  /** Null when the part has no geometry in the file (a list-only row). */
  geometrySignature: string | null;
  /** PRODUCT_DEFINITION entity numbers merged into this part (more than one means duplicates were merged). */
  productDefinitionIds: number[];
  /** How many of this part one copy of the file's top level holds. */
  quantity: number;
  /** True when the part has more than one solid body and can be split into one part per body. */
  splittable: boolean;
};

export type StepChildLink = { key: string; kind: "part" | "assembly"; quantity: number };

export type StepAssemblyInfo = {
  key: string;
  name: string;
  partNumber: string | null;
  children: StepChildLink[];
  productDefinitionIds: number[];
  quantity: number;
};

export type StepBomLine = {
  key: string;
  name: string;
  partNumber: string | null;
  quantity: number;
  bodyCount: number;
  geometrySignature: string | null;
};

export type StepStructure = {
  schema: string | null;
  kind: "assembly" | "single_part" | "multi_body_part" | "part_set";
  rootKeys: string[];
  assemblies: StepAssemblyInfo[];
  parts: StepPartInfo[];
  /** Parts with quantities multiplied through the hierarchy, in first-seen order. */
  bom: StepBomLine[];
  /** Parts with identical geometry but different names: suggested matches only, never merged. */
  similarGeometry: Array<{ geometrySignature: string; partKeys: string[] }>;
  warnings: string[];
  stats: {
    entities: number;
    productDefinitions: number;
    occurrences: number;
    bodies: number;
    mergedDuplicates: number;
  };
};

export type StepAnalysis =
  | { status: "ok"; structure: StepStructure }
  | { status: "unsupported"; reason: StepUnsupportedReason; message: string };

class Unsupported extends Error {
  constructor(
    readonly reason: StepUnsupportedReason,
    message: string,
  ) {
    super(message);
  }
}

const MAX_WARNINGS = 50;

type Cursor = {
  index: StepIndex;
  cache: Map<number, StepEntity>;
  budget: StepParseBudget;
};

function entityOf(cursor: Cursor, id: number | null): StepEntity | null {
  if (id === null) return null;
  const cached = cursor.cache.get(id);
  if (cached) return cached;
  const ref = cursor.index.entities.get(id);
  if (!ref) return null;
  const parsed = parseStepEntity(cursor.index, ref, cursor.budget);
  cursor.cache.set(id, parsed);
  return parsed;
}

function toText(input: Uint8Array | string, limits: StepReadLimits): string {
  // Checked before decoding: a string longer than V8 allows would throw a RangeError.
  if (input.length > limits.maxChars) {
    throw new StepFormatError("limits_exceeded", "The file is larger than the reader allows.");
  }
  return typeof input === "string" ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString("latin1");
}

/** The longest string V8 can hold is about 536,870,888 characters. */
const MAX_TEXT_CHARS = 500_000_000;

export function resolveStepReadLimits(overrides: Partial<StepReadLimits> | undefined): StepReadLimits {
  const limits = { ...DEFAULT_STEP_READ_LIMITS };
  for (const key of Object.keys(DEFAULT_STEP_READ_LIMITS) as Array<keyof StepReadLimits>) {
    const value = overrides?.[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) limits[key] = value;
  }
  limits.maxChars = Math.min(limits.maxChars, MAX_TEXT_CHARS);
  return limits;
}

const SOLID_TYPES = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "FACETED_BREP", "FACETED_BREP_WITH_VOIDS"]);
const SURFACE_TYPES = new Set(["SHELL_BASED_SURFACE_MODEL"]);
/** Geometry this reader does not carry; a product holding any would come out incomplete, so the file is refused. */
const UNREAD_GEOMETRY_TYPES = new Set([
  "GEOMETRIC_SET",
  "GEOMETRIC_CURVE_SET",
  "SHELL_BASED_WIREFRAME_MODEL",
  "EDGE_BASED_WIREFRAME_MODEL",
  "FACE_BASED_SURFACE_MODEL",
  "MANIFOLD_SURFACE",
  "TESSELLATED_SOLID",
  "TESSELLATED_SHELL",
  "TESSELLATED_SURFACE_SET",
  "TRIANGULATED_FACE",
  "COMPLEX_TRIANGULATED_FACE",
]);
/**
 * Representation items that carry no part geometry (placements and the points and directions they use).
 * Any other item type, CSG_SOLID or a swept solid for example, is refused rather than silently left out.
 */
const NON_GEOMETRY_ITEM_TYPES = new Set([
  "AXIS2_PLACEMENT_3D",
  "AXIS2_PLACEMENT_2D",
  "AXIS1_PLACEMENT",
  "CARTESIAN_POINT",
  "DIRECTION",
  "DESCRIPTIVE_REPRESENTATION_ITEM",
  "VALUE_REPRESENTATION_ITEM",
  "MEASURE_REPRESENTATION_ITEM",
  "INTEGER_REPRESENTATION_ITEM",
  "REAL_REPRESENTATION_ITEM",
  "BOOLEAN_REPRESENTATION_ITEM",
  "LOGICAL_REPRESENTATION_ITEM",
  "STRING_REPRESENTATION_ITEM",
]);
/** Abstract supertypes that appear among the parts of a complex item without saying what it is. */
const ITEM_SUPERTYPES = new Set(["REPRESENTATION_ITEM", "GEOMETRIC_REPRESENTATION_ITEM", "PLACEMENT", "POINT"]);

const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
const shortHash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
// Code-unit order, the same order as a bare sort(): signatures must not depend on the locale.
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type ProductDef = {
  id: number;
  name: string;
  partNumber: string | null;
  /** The name or part number was longer than the reader keeps, so it cannot establish identity. */
  identityCut: boolean;
  bodies: StepBodyInfo[];
};

type Occurrence = { parent: number; child: number };

/**
 * Hashes the geometry reachable from a body, independent of entity numbering, together with the
 * representation context (units and tolerance) so the same numbers in different units never match.
 */
type WalkBudget = { visits: number; chars: number; references: number };

/**
 * The entities reachable from `roots`, in depth-first preorder. Every reference is charged to the budget as
 * it is read, before anything is queued, and an entity's repeated references are queued once, so an entity
 * that repeats one reference millions of times costs budget, not memory. `maxEntities` caps the closure.
 */
function walkClosure(
  index: StepIndex,
  roots: number[],
  budget: WalkBudget,
  maxEntities: number,
  fail: (reason: "corrupt" | "limits_exceeded", message: string) => never,
): number[] {
  const order: number[] = [];
  const seen = new Set<number>();
  const stack: number[] = [...roots].reverse();
  const local = new Set<number>();
  const fresh: number[] = [];
  // Every distinct entity found so far, visited or waiting: the cap applies before a new one is kept.
  // Every one of them is visited in the end, so this accepts exactly the closures the order check does.
  const discovered = new Set<number>(roots);
  if (discovered.size > maxEntities) fail("limits_exceeded", "A body reaches more entities than the reader allows.");
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    const ref = index.entities.get(id);
    // An incomplete graph must not be hashed, merged or written as if it were whole.
    if (!ref) fail("corrupt", `A body refers to entity #${id}, which is not in the file.`);
    budget.visits -= 1;
    budget.chars -= ref.end - ref.start;
    if (budget.visits < 0 || budget.chars < 0) fail("limits_exceeded", "Reading the geometry takes more of the file than the reader allows.");
    seen.add(id);
    order.push(id);
    if (order.length > maxEntities) fail("limits_exceeded", "A body reaches more entities than the reader allows.");
    local.clear();
    fresh.length = 0;
    forEachEntityRef(index, ref, (target) => {
      budget.references -= 1;
      if (budget.references < 0) fail("limits_exceeded", "The geometry holds more references than the reader allows.");
      if (!seen.has(target) && !local.has(target)) {
        if (!discovered.has(target)) {
          discovered.add(target);
          if (discovered.size > maxEntities) fail("limits_exceeded", "A body reaches more entities than the reader allows.");
        }
        local.add(target);
        fresh.push(target);
      }
    });
    for (let i = fresh.length - 1; i >= 0; i -= 1) stack.push(fresh[i]!);
  }
  return order;
}

const unsupported = (reason: "corrupt" | "limits_exceeded", message: string): never => {
  throw new Unsupported(reason, message);
};

/**
 * Hashes the geometry reachable from a body, independent of entity numbering, together with the
 * representation context (units and tolerance) so the same numbers in different units never match.
 * Also checks the body fits a B-rep shape representation, so analysis accepts only what extraction can write.
 */
function geometrySignature(
  cursor: Cursor,
  bodyId: number,
  contextId: number | null,
  budget: WalkBudget,
  limits: StepReadLimits,
): { signature: string; representationType: string } {
  // The body first, then its context: the order the signature has always been computed in.
  const roots = contextId === null ? [bodyId] : [bodyId, contextId];
  const order = walkClosure(cursor.index, roots, budget, limits.maxClosureEntities, unsupported);
  const position = new Map<number, number>();
  order.forEach((id, i) => position.set(id, i));
  let representationType: string;
  try {
    representationType = brepRepresentationType(cursor, [cursor.index.entities.get(bodyId)!.type], order);
  } catch (error) {
    // A representation mismatch is unsupported_encoding; running out of parse budget stays limits_exceeded.
    if (error instanceof StepFormatError) {
      throw new Unsupported(error.reason === "limits_exceeded" ? "limits_exceeded" : "unsupported_encoding", error.message);
    }
    throw error;
  }
  const hash = createHash("sha256");
  for (const id of order) {
    hash.update(canonicalEntityText(cursor.index, cursor.index.entities.get(id)!, (target) => position.get(target) ?? -1));
    hash.update("\n");
  }
  return { signature: hash.digest("hex").slice(0, 32), representationType };
}

class Warn {
  readonly list: string[] = [];
  private readonly seen = new Set<string>();
  add(message: string) {
    if (this.seen.has(message)) return;
    this.seen.add(message);
    if (this.list.length < MAX_WARNINGS) this.list.push(message);
    else if (this.list.length === MAX_WARNINGS) this.list.push("More warnings were dropped.");
  }
}

/** The arguments of the first of `types` that the entity is, or has as a part when it is a complex entity. */
function argsFor(entity: StepEntity, ...types: string[]): StepArg[] {
  for (const type of types) {
    const args = stepPart(entity, type);
    if (args) return args;
  }
  return [];
}

/**
 * The arguments a subtype inherits. A complex (externally mapped) entity keeps them in its supertype's part and
 * leaves the subtype's own part empty, so that part is read when the subtype's is empty.
 */
function inheritedArgs(entity: StepEntity, subtype: string, supertype: string): StepArg[] {
  const own = stepPart(entity, subtype);
  if (own && own.length > 0) return own;
  return stepPart(entity, supertype) ?? own ?? [];
}

function listItems(arg: StepArg | undefined): StepArg[] {
  return arg && arg.k === "list" ? arg.items : [];
}

/** The (name, items, context) of a shape representation entity, simple or complex. */
function representationOf(entity: StepEntity): { items: StepArg[]; context: number | null } | null {
  const candidates = entity.subs ? entity.subs.map((sub) => sub.args) : [entity.args];
  for (const args of candidates) {
    if (args.length >= 3 && args[1]!.k === "list" && args[2]!.k === "ref") {
      return { items: listItems(args[1]), context: refId(args[2]) };
    }
  }
  return null;
}

/** Representation types that hold drawing or presentation content, never part geometry. */
const IGNORED_REPRESENTATION_TYPES = new Set([
  "DRAUGHTING_MODEL",
  "PRESENTATION_AREA",
  "PRESENTATION_VIEW",
  "PRESENTATION_SET",
  "DRAUGHTING_CALLOUT",
  "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION",
  "MECHANICAL_DESIGN_AND_DRAUGHTING_RELATIONSHIP",
]);

/**
 * How a representation reached from a product is treated: "readable" ones have their items checked,
 * "ignored" ones carry no part geometry, and anything else is refused rather than skipped.
 */
function representationKind(type: string): "readable" | "ignored" | "unknown" {
  if (IGNORED_REPRESENTATION_TYPES.has(type)) return "ignored";
  if (type === "REPRESENTATION" || type === "DEFINITIONAL_REPRESENTATION") return "readable";
  if (type === "SHAPE_REPRESENTATION" || type.endsWith("_SHAPE_REPRESENTATION")) {
    return type === "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION" ? "unknown" : "readable";
  }
  return "unknown";
}

/**
 * The same for a complex representation, from its parts: ignored when any part is a presentation type,
 * readable only when every part is one this reader reads, and unknown otherwise.
 */
function complexRepresentationKind(parts: string[]): "readable" | "ignored" | "unknown" {
  const kinds = parts.map(representationKind);
  if (kinds.includes("ignored")) return "ignored";
  return kinds.length > 0 && kinds.every((kind) => kind === "readable") ? "readable" : "unknown";
}

type Structure = {
  products: Map<number, ProductDef>;
  occurrences: Occurrence[];
};

function readStructure(cursor: Cursor, limits: StepReadLimits): Structure {
  const { index } = cursor;
  const byType = new Map<string, number[]>();
  const add = (type: string, id: number) => {
    const list = byType.get(type);
    if (list) list.push(id);
    else byType.set(type, [id]);
  };
  for (const id of index.order) {
    const ref = index.entities.get(id)!;
    if (ref.type === "COMPLEX") {
      // Only the part names are read here; real CAD output writes every rational spline as a complex
      // entity, so their arguments are parsed only for the few that matter.
      for (const name of complexPartNames(index, ref)) add(name, id);
    } else {
      add(ref.type, id);
    }
  }
  const idsOf = (...types: string[]) => [...new Set(types.flatMap((type) => byType.get(type) ?? []))];
  const plainUsages = new Set(byType.get("NEXT_ASSEMBLY_USAGE_OCCURRENCE") ?? []);
  const otherUsage = idsOf("ASSEMBLY_COMPONENT_USAGE", "PROMISSORY_USAGE_OCCURRENCE", "SPECIFIED_HIGHER_USAGE_OCCURRENCE").some((id) => !plainUsages.has(id));
  if (otherUsage) {
    throw new Unsupported("unsupported_encoding", "The file links assemblies with a usage type this reader does not read.");
  }
  if (byType.has("QUANTIFIED_ASSEMBLY_COMPONENT_USAGE")) {
    throw new Unsupported("unsupported_encoding", "The file gives assembly quantities explicitly, which this reader does not read.");
  }

  // PRODUCT -> formation -> definition
  const productOf = new Map<number, { name: string; partNumber: string | null; identityCut: boolean }>();
  for (const id of idsOf("PRODUCT")) {
    const args = argsFor(entityOf(cursor, id)!, "PRODUCT");
    const partNumber = strValue(args[0]);
    productOf.set(id, {
      name: strValue(args[1]) || partNumber,
      partNumber: partNumber || null,
      identityCut: isCutString(args[0]) || isCutString(args[1]),
    });
  }
  const formationProduct = new Map<number, number>();
  for (const id of idsOf("PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE")) {
    const product = refId(argsFor(entityOf(cursor, id)!, "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE")[2]);
    if (product !== null) formationProduct.set(id, product);
  }
  const definitions = new Map<number, ProductDef>();
  const definitionIds = idsOf("PRODUCT_DEFINITION", "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS");
  if (definitionIds.length > limits.maxProducts) {
    throw new Unsupported("limits_exceeded", "The file holds more product definitions than the reader allows.");
  }
  for (const id of definitionIds) {
    const entity = entityOf(cursor, id)!;
    const args = argsFor(entity, "PRODUCT_DEFINITION", "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS");
    const formation = refId(args[2]);
    const product = formation !== null ? productOf.get(formationProduct.get(formation) ?? -1) : undefined;
    definitions.set(id, {
      id,
      name: product?.name || `Product ${id}`,
      partNumber: product?.partNumber ?? null,
      identityCut: product?.identityCut ?? false,
      bodies: [],
    });
  }

  // Occurrences
  const occurrences: Occurrence[] = [];
  const usageIds = idsOf("NEXT_ASSEMBLY_USAGE_OCCURRENCE");
  if (usageIds.length > limits.maxOccurrences) {
    throw new Unsupported("limits_exceeded", "The file holds more assembly occurrences than the reader allows.");
  }
  const referenced = new Set<number>();
  for (const id of usageIds) {
    const usage = entityOf(cursor, id)!;
    // A plain occurrence, or a complex one whose relationship part carries the same attributes.
    const args = stepPart(usage, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")?.length
      ? stepPart(usage, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")!
      : (stepPart(usage, "PRODUCT_DEFINITION_RELATIONSHIP") ?? []);
    const parent = refId(args[3]);
    const child = refId(args[4]);
    if (parent === null || child === null || !definitions.has(parent) || !definitions.has(child)) {
      throw new Unsupported("corrupt", `Assembly occurrence #${id} points at a product that is not in the file.`);
    }
    occurrences.push({ parent, child });
    referenced.add(parent);
    referenced.add(child);
  }

  // Shape representations behind each definition
  const definitionOfShape = new Map<number, number>();
  for (const id of idsOf("PRODUCT_DEFINITION_SHAPE")) {
    const definition = refId(inheritedArgs(entityOf(cursor, id)!, "PRODUCT_DEFINITION_SHAPE", "PROPERTY_DEFINITION")[2]);
    if (definition !== null && definitions.has(definition)) definitionOfShape.set(id, definition);
  }
  const ownReps = new Map<number, number[]>();
  const repOwner = new Map<number, number>();
  for (const id of idsOf("SHAPE_DEFINITION_REPRESENTATION")) {
    const args = inheritedArgs(entityOf(cursor, id)!, "SHAPE_DEFINITION_REPRESENTATION", "PROPERTY_DEFINITION_REPRESENTATION");
    const definition = definitionOfShape.get(refId(args[0]) ?? -1);
    if (definition === undefined) continue;
    const rep = refId(args[1]);
    // A link from a known product to no representation would leave the product listed without its body.
    if (rep === null) throw new Unsupported("corrupt", `Shape link #${id} belongs to a product but names no representation.`);
    (ownReps.get(definition) ?? ownReps.set(definition, []).get(definition)!).push(rep);
    repOwner.set(rep, definition);
  }
  // Relationships that place one definition in another are not geometry links.
  const placementRelationships = new Set<number>();
  for (const id of idsOf("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION")) {
    const relationship = refId(stepPart(entityOf(cursor, id)!, "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION")?.[0]);
    if (relationship !== null) placementRelationships.add(relationship);
  }
  // A relationship that carries a transformation but does not place a definition would put the
  // linked bodies in another frame; the reader does not apply transformations here.
  for (const id of idsOf("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")) {
    if (!placementRelationships.has(id)) {
      throw new Unsupported(
        "unsupported_encoding",
        `Relationship #${id} links representations with a transformation, which this reader does not apply.`,
      );
    }
  }
  const linkedReps = new Map<number, number[]>();
  const link = (from: number, to: number) => {
    (linkedReps.get(from) ?? linkedReps.set(from, []).get(from)!).push(to);
  };
  for (const id of new Set(idsOf("SHAPE_REPRESENTATION_RELATIONSHIP", "REPRESENTATION_RELATIONSHIP"))) {
    if (placementRelationships.has(id)) continue;
    const entity = entityOf(cursor, id)!;
    const args = stepPart(entity, "SHAPE_REPRESENTATION_RELATIONSHIP")?.length
      ? stepPart(entity, "SHAPE_REPRESENTATION_RELATIONSHIP")!
      : (stepPart(entity, "REPRESENTATION_RELATIONSHIP") ?? []);
    const a = refId(args[2]);
    const b = refId(args[3]);
    if (a !== null && b !== null) {
      link(a, b);
      link(b, a);
    }
  }

  let bodyCount = 0;
  const complexNames = new Map<number, string[]>();
  let linkSteps = limits.maxLinkSteps;
  const spend = (amount: number) => {
    linkSteps -= amount;
    if (linkSteps < 0) {
      throw new Unsupported("limits_exceeded", "Following the links between representations takes more work than the reader allows.");
    }
  };
  for (const definition of definitions.values()) {
    // Follow links between representations, however many hops, but never into another product's own representation.
    const reps = new Set<number>(ownReps.get(definition.id) ?? []);
    const queue = [...reps];
    for (let i = 0; i < queue.length; i += 1) {
      const neighbours = linkedReps.get(queue[i]!) ?? [];
      spend(1 + neighbours.length);
      for (const other of neighbours) {
        const owner = repOwner.get(other);
        if ((owner === undefined || owner === definition.id) && !reps.has(other)) {
          reps.add(other);
          queue.push(other);
        }
      }
    }
    const seenBodies = new Set<number>();
    for (const repId of reps) {
      const repEntity = entityOf(cursor, repId);
      if (!repEntity) {
        throw new Unsupported("corrupt", `The shape of "${definition.name}" points at entity #${repId}, which is not in the file.`);
      }
      const kind = repEntity.type === "COMPLEX" ? complexRepresentationKind((repEntity.subs ?? []).map((sub) => sub.type)) : representationKind(repEntity.type);
      if (kind === "ignored") continue;
      const rep = kind === "readable" ? representationOf(repEntity) : null;
      if (!rep) {
        throw new Unsupported(
          "unsupported_encoding",
          `A representation of "${definition.name}" (#${repId}, ${repEntity.type}) is not one this reader can read.`,
        );
      }
      spend(1 + rep.items.length);
      for (const item of rep.items) {
        const itemId = refId(item);
        if (itemId === null || seenBodies.has(itemId)) continue;
        const itemRef = index.entities.get(itemId);
        if (!itemRef) {
          throw new Unsupported("corrupt", `A representation of "${definition.name}" lists entity #${itemId}, which is not in the file.`);
        }
        if (itemRef.type === "COMPLEX") {
          let names = complexNames.get(itemId);
          if (!names) {
            spend(itemRef.end - itemRef.start);
            names = complexPartNames(index, itemRef);
            complexNames.set(itemId, names);
          }
          if (names.some((name) => !NON_GEOMETRY_ITEM_TYPES.has(name) && !ITEM_SUPERTYPES.has(name))) {
            throw new Unsupported(
              "unsupported_encoding",
              `Product "${definition.name}" has geometry written as a complex entity, which this reader does not read.`,
            );
          }
          continue;
        }
        if (itemRef.type === "MAPPED_ITEM") {
          // Geometry placed by mapping would be silently left out of the part.
          throw new Unsupported(
            "unsupported_encoding",
            `Product "${definition.name}" places geometry with mapped items, which this reader does not follow.`,
          );
        }
        if (UNREAD_GEOMETRY_TYPES.has(itemRef.type)) {
          throw new Unsupported(
            "unsupported_encoding",
            `Product "${definition.name}" has ${itemRef.type} geometry, which this reader does not read.`,
          );
        }
        const isSolid = SOLID_TYPES.has(itemRef.type);
        if (!isSolid && !SURFACE_TYPES.has(itemRef.type)) {
          if (NON_GEOMETRY_ITEM_TYPES.has(itemRef.type)) continue;
          throw new Unsupported(
            "unsupported_encoding",
            `Product "${definition.name}" has ${itemRef.type} items, which this reader does not read.`,
          );
        }
        seenBodies.add(itemId);
        bodyCount += 1;
        if (bodyCount > limits.maxBodies) {
          throw new Unsupported("limits_exceeded", "The file holds more bodies than the reader allows.");
        }
        const itemEntity = entityOf(cursor, itemId)!;
        definition.bodies.push({
          entityId: itemId,
          representationId: repId,
          name: strValue(itemEntity.args[0]) || `Body ${definition.bodies.length + 1}`,
          kind: isSolid ? "solid" : "surface",
          representationType: "",
          signature: "",
        });
      }
    }
  }

  // Only definitions that take part in the structure count; others are administrative.
  const products = new Map<number, ProductDef>();
  for (const definition of definitions.values()) {
    if (referenced.has(definition.id) || (ownReps.get(definition.id)?.length ?? 0) > 0) {
      products.set(definition.id, definition);
    }
  }
  return { products, occurrences };
}

export function analyzeStepAssembly(
  input: Uint8Array | string,
  options: { limits?: Partial<StepReadLimits> } = {},
): StepAnalysis {
  try {
    const limits = resolveStepReadLimits(options.limits);
    if (input.length === 0) throw new Unsupported("empty", "The file is empty.");
    let index: StepIndex;
    try {
      index = indexStep(toText(input, limits), limits);
    } catch (error) {
      if (error instanceof StepFormatError) {
        throw new Unsupported(error.reason === "limits_exceeded" ? "too_large" : error.reason, error.message);
      }
      throw error;
    }
    // The schema first: a file in a schema this reader does not read is unsupported_encoding, as the
    // extractor says, whatever its product structure looks like.
    if (!isSupportedSchema(index.schema)) {
      throw new Unsupported(
        "unsupported_encoding",
        `The file declares schema ${index.schema === null ? "(none)" : `"${index.schema.slice(0, 80)}"`}; this reader reads AP203, AP214 and AP242 files only.`,
      );
    }
    const cursor: Cursor = { index, cache: new Map(), budget: { values: limits.maxParsedValues } };
    const warnings = new Warn();
    const structure = readStructure(cursor, limits);
    if (structure.products.size === 0) {
      throw new Unsupported("no_product_structure", "The file has no product definitions with geometry or assembly links.");
    }
    return { status: "ok", structure: buildStructure(cursor, structure, limits, warnings) };
  } catch (error) {
    if (error instanceof Unsupported) {
      return { status: "unsupported", reason: error.reason, message: error.message };
    }
    if (error instanceof StepFormatError) {
      return {
        status: "unsupported",
        reason: error.reason === "limits_exceeded" ? "limits_exceeded" : "corrupt",
        message: error.message,
      };
    }
    // Includes RangeError from absurdly deep nesting.
    return { status: "unsupported", reason: "corrupt", message: "The STEP file could not be read." };
  }
}

type LogicalNode =
  | { kind: "part"; key: string; part: StepPartInfo }
  | { kind: "assembly"; key: string; assembly: StepAssemblyInfo };

function buildStructure(cursor: Cursor, structure: Structure, limits: StepReadLimits, warnings: Warn): StepStructure {
  const { products, occurrences } = structure;
  const budget: WalkBudget = { visits: limits.maxGeometryVisits, chars: limits.maxGeometryChars, references: limits.maxReferences };
  const contextOf = new Map<number, number | null>();
  const contextForRepresentation = (representationId: number): number | null => {
    if (!contextOf.has(representationId)) {
      const entity = entityOf(cursor, representationId);
      contextOf.set(representationId, entity ? (representationOf(entity)?.context ?? null) : null);
    }
    return contextOf.get(representationId)!;
  };

  // Body signatures.
  let bodies = 0;
  for (const product of products.values()) {
    for (const body of product.bodies) {
      const checked = geometrySignature(cursor, body.entityId, contextForRepresentation(body.representationId), budget, limits);
      body.signature = checked.signature;
      body.representationType = checked.representationType;
      bodies += 1;
    }
    // A part is written as one file, so its bodies must share one representation context (units and
    // tolerance) and one representation type: the same checks extraction makes, so ok means writable.
    if (product.bodies.length > 0) {
      const contexts = new Set(product.bodies.map((body) => contextForRepresentation(body.representationId)));
      if (contexts.has(null)) throw new Unsupported("corrupt", `"${product.name}" has a shape representation with no context.`);
      if (contexts.size > 1) {
        throw new Unsupported("unsupported_encoding", `"${product.name}" has bodies in different units or contexts, which cannot be written as one part.`);
      }
    }
    const types = new Set(product.bodies.map((body) => body.representationType));
    if (types.size > 1) {
      throw new Unsupported(
        "unsupported_encoding",
        `"${product.name}" mixes bodies (${[...types].sort(byCodeUnit).join(", ")}) that no one B-rep shape representation can hold.`,
      );
    }
  }

  // Occurrences per parent, in file order.
  const childrenOf = new Map<number, number[]>();
  const hasParent = new Set<number>();
  for (const occurrence of occurrences) {
    (childrenOf.get(occurrence.parent) ?? childrenOf.set(occurrence.parent, []).get(occurrence.parent)!).push(occurrence.child);
    hasParent.add(occurrence.child);
  }

  // Logical identity, bottom-up. A leaf is its name plus geometry; an assembly is its name plus its children.
  const nodes = new Map<string, LogicalNode>();
  const keyOfDefinition = new Map<number, string>();
  const state = new Map<number, "visiting" | "done">();
  /** How many levels sit below each resolved definition (0 for a part), so a cached one is depth-checked too. */
  const heightOf = new Map<number, number>();
  let mergedDuplicates = 0;

  const bodiesSignature = (list: StepBodyInfo[]) =>
    list.length === 0 ? null : shortHash(list.map((body) => body.signature).sort(byCodeUnit).join(","));

  const makePart = (product: ProductDef, name: string, list: StepBodyInfo[]): string => {
    const geometry = bodiesSignature(list);
    // Without geometry there is nothing to compare, so only an identical part number can establish identity.
    // A name or part number cut at the reader's length cannot show two products are the same, so it never merges.
    const identity = product.identityCut
      ? `cut:definition-${product.id}`
      : (geometry ?? `none:${product.partNumber ?? `definition-${product.id}`}`);
    const key = `p-${shortHash(`${normalizeName(name)}|${identity}`).slice(0, 16)}`;
    const existing = nodes.get(key);
    if (existing && existing.kind === "part") {
      existing.part.productDefinitionIds.push(product.id);
      mergedDuplicates += 1;
    } else {
      nodes.set(key, {
        kind: "part",
        key,
        part: {
          key,
          name,
          partNumber: product.partNumber,
          bodies: list,
          geometrySignature: geometry,
          productDefinitionIds: [product.id],
          quantity: 0,
          splittable: list.filter((body) => body.kind === "solid").length > 1,
        },
      });
    }
    return key;
  };

  const resolve = (id: number, depth: number): string => {
    const known = keyOfDefinition.get(id);
    if (known !== undefined && state.get(id) === "done") {
      // Reached again deeper than before: its deepest level must still fit, whichever path came first.
      if (depth + (heightOf.get(id) ?? 0) > limits.maxDepth) {
        throw new Unsupported("limits_exceeded", "The assembly is nested deeper than the reader allows.");
      }
      return known;
    }
    if (state.get(id) === "visiting") {
      throw new Unsupported("assembly_cycle", "An assembly contains itself.");
    }
    if (depth > limits.maxDepth) {
      throw new Unsupported("limits_exceeded", "The assembly is nested deeper than the reader allows.");
    }
    const product = products.get(id)!;
    state.set(id, "visiting");
    const childIds = childrenOf.get(id) ?? [];
    let key: string;
    let height = 0;
    if (childIds.length === 0) {
      key = makePart(product, product.name, product.bodies);
    } else {
      const quantities = new Map<string, number>();
      for (const childId of childIds) {
        const childKey = resolve(childId, depth + 1);
        height = Math.max(height, 1 + (heightOf.get(childId) ?? 0));
        quantities.set(childKey, (quantities.get(childKey) ?? 0) + 1);
      }
      if (product.bodies.length > 0) {
        // Loose geometry sitting in an assembly becomes a part of its own, so nothing is dropped.
        const loose = makePart(product, `${product.name} (loose bodies)`, product.bodies);
        quantities.set(loose, (quantities.get(loose) ?? 0) + 1);
        warnings.add(`Assembly "${product.name}" also holds its own bodies; they are listed as a separate part.`);
      }
      const shape = [...quantities.entries()].map(([child, quantity]) => `${child}x${quantity}`).sort(byCodeUnit).join(",");
      const assemblyIdentity = product.identityCut ? `cut:definition-${id}|${shape}` : shape;
      key = `a-${shortHash(`${normalizeName(product.name)}|${assemblyIdentity}`).slice(0, 16)}`;
      const existing = nodes.get(key);
      if (existing && existing.kind === "assembly") {
        existing.assembly.productDefinitionIds.push(id);
        mergedDuplicates += 1;
      } else {
        nodes.set(key, {
          kind: "assembly",
          key,
          assembly: {
            key,
            name: product.name,
            partNumber: product.partNumber,
            children: [...quantities.entries()].map(([childKey, quantity]) => ({
              key: childKey,
              kind: childKey.startsWith("a-") ? ("assembly" as const) : ("part" as const),
              quantity,
            })),
            productDefinitionIds: [id],
            quantity: 0,
          },
        });
      }
    }
    keyOfDefinition.set(id, key);
    heightOf.set(id, height);
    state.set(id, "done");
    return key;
  };

  const rootDefinitions = [...products.keys()].filter((id) => !hasParent.has(id));
  if (rootDefinitions.length === 0) {
    throw new Unsupported("assembly_cycle", "Every product is used inside another one.");
  }
  // Each top-level definition counts once, so two equal top-level products are quantity 2.
  const rootCounts = new Map<string, number>();
  for (const id of rootDefinitions) {
    const key = resolve(id, 0);
    rootCounts.set(key, (rootCounts.get(key) ?? 0) + 1);
  }
  const rootKeys = [...rootCounts.keys()];
  // Anything still unvisited is only reachable through a cycle.
  for (const id of products.keys()) {
    if (state.get(id) !== "done") resolve(id, 0);
  }

  const addQuantity = (map: Map<string, number>, key: string, amount: number) => {
    const next = (map.get(key) ?? 0) + amount;
    if (!Number.isSafeInteger(next)) {
      throw new Unsupported("limits_exceeded", "A quantity in the assembly is too large.");
    }
    map.set(key, next);
  };

  // Quantities per node, one pass in topological order: the work follows the number of links,
  // not the number of paths through a shared subassembly.
  const nodeQuantity = new Map<string, number>(rootCounts);
  const pendingParents = new Map<string, number>();
  for (const node of nodes.values()) {
    if (node.kind === "assembly") {
      for (const child of node.assembly.children) pendingParents.set(child.key, (pendingParents.get(child.key) ?? 0) + 1);
    }
  }
  const ready = [...nodes.keys()].filter((key) => !pendingParents.has(key));
  for (let i = 0; i < ready.length; i += 1) {
    const key = ready[i]!;
    const multiplier = nodeQuantity.get(key) ?? 0;
    const node = nodes.get(key)!;
    if (node.kind !== "assembly") continue;
    for (const child of node.assembly.children) {
      addQuantity(nodeQuantity, child.key, multiplier * child.quantity);
      const left = pendingParents.get(child.key)! - 1;
      pendingParents.set(child.key, left);
      if (left === 0) ready.push(child.key);
    }
  }

  // Bill of materials order: first seen in a depth-first walk from the roots.
  const bomOrder: string[] = [];
  const visited = new Set<string>();
  const walk = [...rootKeys].reverse();
  while (walk.length > 0) {
    const key = walk.pop()!;
    if (visited.has(key)) continue;
    visited.add(key);
    const node = nodes.get(key)!;
    if (node.kind === "part") bomOrder.push(key);
    else for (let i = node.assembly.children.length - 1; i >= 0; i -= 1) walk.push(node.assembly.children[i]!.key);
  }
  const bomTotals = nodeQuantity;

  const parts: StepPartInfo[] = [];
  const assemblies: StepAssemblyInfo[] = [];
  for (const node of nodes.values()) {
    if (node.kind === "part") {
      node.part.quantity = bomTotals.get(node.key) ?? 0;
      parts.push(node.part);
    } else {
      node.assembly.quantity = nodeQuantity.get(node.key) ?? 0;
      assemblies.push(node.assembly);
    }
  }

  const bom: StepBomLine[] = bomOrder.map((key) => {
    const part = (nodes.get(key) as Extract<LogicalNode, { kind: "part" }>).part;
    return {
      key,
      name: part.name,
      partNumber: part.partNumber,
      quantity: bomTotals.get(key) ?? 0,
      bodyCount: part.bodies.length,
      geometrySignature: part.geometrySignature,
    };
  });

  const bySignature = new Map<string, string[]>();
  for (const part of parts) {
    if (part.geometrySignature) {
      (bySignature.get(part.geometrySignature) ?? bySignature.set(part.geometrySignature, []).get(part.geometrySignature)!).push(part.key);
    }
  }
  const similarGeometry = [...bySignature.entries()]
    .filter(([, keys]) => keys.length > 1)
    .map(([geometrySignature, partKeys]) => ({ geometrySignature, partKeys }));

  for (const part of parts) {
    if (part.bodies.length === 0) {
      warnings.add(`"${part.name}" has no geometry in the file; it is listed without a shape.`);
    }
  }

  const hasAssembly = assemblies.length > 0;
  const kind: StepStructure["kind"] = hasAssembly
    ? "assembly"
    : rootDefinitions.length === 1
      ? parts[0]!.splittable
        ? "multi_body_part"
        : "single_part"
      : "part_set";

  return {
    schema: cursor.index.schema,
    kind,
    rootKeys,
    assemblies,
    parts,
    bom,
    similarGeometry,
    warnings: warnings.list,
    stats: {
      entities: cursor.index.entities.size,
      productDefinitions: products.size,
      occurrences: occurrences.length,
      bodies,
      mergedDuplicates,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Extraction

export type ExtractedStep = {
  name: string;
  step: string;
  bodyCount: number;
};

export type StepExtractor = {
  /** One standalone STEP file holding every body of the part. */
  partToStep(part: StepPartInfo): ExtractedStep;
  /** One standalone STEP file holding a single body of a part (for "Split into N parts"). */
  bodyToStep(part: StepPartInfo, bodyIndex: number): ExtractedStep;
};

const stepString = encodeStepString;

/** Topology entity kinds, most specific first: a complex entity takes the first kind among its parts. */
const FACE_KINDS = ["ADVANCED_FACE", "FACE_SURFACE", "ORIENTED_FACE", "SUBFACE", "FACE"] as const;
const SHELL_KINDS = ["ORIENTED_CLOSED_SHELL", "ORIENTED_OPEN_SHELL", "CLOSED_SHELL", "OPEN_SHELL", "CONNECTED_FACE_SET"] as const;
const LOOP_KINDS = ["EDGE_LOOP", "POLY_LOOP", "VERTEX_LOOP", "ORIENTED_PATH", "LOOP"] as const;
/** Topology that none of the B-rep representations written here may hold. */
const FOREIGN_TOPOLOGY = new Set(["CONNECTED_FACE_SUB_SET", "SUBEDGE", "PATH", "OPEN_PATH", "CONNECTED_EDGE_SET", "WIRE_SHELL"]);

type BrepRule = {
  type: string;
  bodies: string[];
  faces: string[];
  shells: string[];
  loops: string[];
  /** When set, the surface every FACE_SURFACE lies on must be one of these (faceted B-reps are planar). */
  faceSurfaces?: string[];
};

/**
 * The rules each written representation type imposes on its bodies (ISO 10303-42/-514/-521/-512 global rules,
 * restricted to what can be checked from entity types): the body type, and the face, shell and loop types
 * every entity reachable from the bodies must have.
 */
const BREP_RULES: BrepRule[] = [
  {
    type: "ADVANCED_BREP_SHAPE_REPRESENTATION",
    bodies: ["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS"],
    faces: ["ADVANCED_FACE"],
    shells: ["CLOSED_SHELL", "ORIENTED_CLOSED_SHELL"],
    loops: ["EDGE_LOOP", "VERTEX_LOOP"],
  },
  {
    type: "FACETED_BREP_SHAPE_REPRESENTATION",
    bodies: ["FACETED_BREP", "FACETED_BREP_WITH_VOIDS"],
    faces: ["FACE_SURFACE"],
    shells: ["CLOSED_SHELL", "ORIENTED_CLOSED_SHELL"],
    loops: ["POLY_LOOP"],
    faceSurfaces: ["PLANE"],
  },
  {
    type: "MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
    bodies: ["SHELL_BASED_SURFACE_MODEL"],
    faces: ["ADVANCED_FACE", "FACE_SURFACE", "ORIENTED_FACE"],
    shells: ["OPEN_SHELL", "CLOSED_SHELL", "ORIENTED_OPEN_SHELL", "ORIENTED_CLOSED_SHELL"],
    // AP214 bounds every face of a manifold surface model with an edge or vertex loop, never a poly loop.
    loops: ["EDGE_LOOP", "VERTEX_LOOP"],
  },
];

const kindOf = (names: string[], kinds: readonly string[]) => kinds.find((kind) => names.includes(kind)) ?? null;

/** The surface a FACE_SURFACE lies on (its face_geometry), simple or complex. */
function faceGeometryOf(cursor: Cursor, id: number): number | null {
  const entity = entityOf(cursor, id);
  if (!entity) return null;
  if (!entity.subs) return refId(entity.args[2]);
  return refId(stepPart(entity, "FACE_SURFACE")?.[0]);
}

/**
 * The shape representation type the standalone file declares. It is chosen from the body types, never
 * copied from the source, and only when every face, shell and loop reachable from the bodies has a type that
 * representation allows (and, for faceted B-reps, every face lies on a plane); anything else is refused with
 * unsupported_encoding. Analysis runs the same check per body, so it only accepts what extraction can write.
 */
function brepRepresentationType(cursor: Cursor, bodyTypes: string[], closureIds: number[]): string {
  const { index } = cursor;
  const distinct = [...new Set(bodyTypes)];
  const rule = BREP_RULES.find((candidate) => distinct.every((type) => candidate.bodies.includes(type)));
  const refuse = (why: string): never => {
    throw new StepFormatError(
      "unsupported_encoding",
      `These bodies do not fit a B-rep shape representation (${why}); extract them one body at a time or leave them unsplit.`,
    );
  };
  if (!rule) return refuse(`body types ${distinct.sort(byCodeUnit).join(", ")} cannot share one representation`);
  let faces = 0;
  for (const id of closureIds) {
    const ref = index.entities.get(id)!;
    if (usesValueInstance(index, ref)) {
      // The value is defined in a REFERENCE section, which a standalone file would not carry.
      throw new StepFormatError("unsupported_encoding", `Entity #${id} uses an @ value instance, which this reader does not copy.`);
    }
    const names = ref.type === "COMPLEX" ? complexPartNames(index, ref) : [ref.type];
    const loop = kindOf(names, LOOP_KINDS);
    // PATH is a supertype of EDGE_LOOP, so an externally mapped edge loop carries a PATH part of its own.
    const foreign = names.find((name) => FOREIGN_TOPOLOGY.has(name) && !(name === "PATH" && loop === "EDGE_LOOP"));
    if (foreign) refuse(`${foreign} topology`);
    const face = kindOf(names, FACE_KINDS);
    if (face) {
      faces += 1;
      if (!rule.faces.includes(face)) refuse(`${face} in ${rule.type}`);
      if (rule.faceSurfaces && face === "FACE_SURFACE") {
        const surfaceId = faceGeometryOf(cursor, id);
        const surface = surfaceId === null ? undefined : index.entities.get(surfaceId);
        const surfaceNames = !surface ? [] : surface.type === "COMPLEX" ? complexPartNames(index, surface) : [surface.type];
        if (!surfaceNames.some((name) => rule.faceSurfaces!.includes(name))) {
          refuse(`face #${id} of ${rule.type} lies on ${surfaceNames.join("+") || "no surface"}, not a plane`);
        }
      }
    }
    const shell = kindOf(names, SHELL_KINDS);
    if (shell && !rule.shells.includes(shell)) refuse(`${shell} in ${rule.type}`);
    if (loop && !rule.loops.includes(loop)) refuse(`${loop} in ${rule.type}`);
  }
  if (faces === 0) refuse("no faces");
  return rule.type;
}

/** Entities #1 to #14 of every extracted file are the new product structure written around the copied bodies. */
const STRUCTURE_ENTITIES = 14;

/**
 * Source schemas whose geometry and topology entities (ISO 10303-42 resources) an AP214 file can carry.
 * Extracted files always declare AP214 to match the AP214 product structure written around the bodies.
 */
const SUPPORTED_SCHEMA = /^(AUTOMOTIVE_DESIGN(_CC2)?|CONFIG_CONTROL_DESIGN|AP203_CONFIGURATION_CONTROLLED_3D_DESIGN_OF_MECHANICAL_PARTS_AND_ASSEMBLY_MIM_LF|AP214_AUTOMOTIVE_DESIGN|AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF|AP242_MANAGED_MODEL_BASED_3D_ENGINEERING)(\s*\{[^{}]*\})?$/i;
const OUTPUT_SCHEMA = "AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }";

function isSupportedSchema(schema: string | null): boolean {
  return schema !== null && SUPPORTED_SCHEMA.test(schema.trim());
}

export function createStepExtractor(
  input: Uint8Array | string,
  options: { limits?: Partial<StepReadLimits>; timestamp?: string } = {},
): StepExtractor {
  const limits = resolveStepReadLimits(options.limits);
  const index = indexStep(toText(input, limits), limits);
  if (!isSupportedSchema(index.schema)) {
    throw new StepFormatError("unsupported_encoding", "The file's schema is not one this reader writes parts from.");
  }
  const cursor: Cursor = { index, cache: new Map(), budget: { values: limits.maxParsedValues } };

  const closure = (roots: number[]): number[] => {
    // A fresh budget per extracted file: one file's closure, charged per reference before it is queued.
    const budget: WalkBudget = { visits: Number.MAX_SAFE_INTEGER, chars: limits.maxGeometryChars, references: limits.maxReferences };
    const fail = (reason: "corrupt" | "limits_exceeded", message: string): never => {
      throw new StepFormatError(reason, reason === "limits_exceeded" ? `The extracted file is too large: ${message}` : message);
    };
    // The cap counts the whole output: the copied entities and the product structure written before them.
    const copyable = limits.maxExtractEntities - STRUCTURE_ENTITIES;
    const order = walkClosure(index, roots, budget, Math.min(copyable, limits.maxClosureEntities * Math.max(1, roots.length)), fail);
    return order.sort((a, b) => a - b);
  };

  const write = (name: string, partNumber: string | null, bodies: StepBodyInfo[]): ExtractedStep => {
    if (bodies.length === 0) {
      throw new StepFormatError("corrupt", "There is no geometry to extract.");
    }
    const first = bodies[0]!;
    const representation = index.entities.get(first.representationId);
    const contextOfBody = (body: StepBodyInfo): number | null => {
      const parsedRepresentation = entityOf(cursor, body.representationId);
      return parsedRepresentation ? (representationOf(parsedRepresentation)?.context ?? null) : null;
    };
    const context = contextOfBody(first);
    if (!representation || context === null) {
      throw new StepFormatError("corrupt", "The part's shape representation has no context.");
    }
    if (bodies.some((body) => contextOfBody(body) !== context)) {
      throw new StepFormatError("corrupt", "The part's bodies use different units or contexts and cannot be written together.");
    }
    const ids = closure([...bodies.map((body) => body.entityId), context]);
    const firstCopied = STRUCTURE_ENTITIES + 1;
    const mapping = new Map<number, number>();
    ids.forEach((id, i) => mapping.set(id, firstCopied + i));
    const renumber = (id: number) => mapping.get(id) ?? 0;
    const repType = brepRepresentationType(cursor, bodies.map((body) => index.entities.get(body.entityId)?.type ?? ""), ids);
    const bodyRefs = bodies.map((body) => `#${renumber(body.entityId)}`).join(",");
    const lines: string[] = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_DESCRIPTION(('Overdrafter split part'),'2;1');",
      `FILE_NAME(${stepString(`${name}.step`)},${stepString(options.timestamp ?? new Date().toISOString().slice(0, 19))},(''),(''),'Overdrafter','Overdrafter','');`,
      // Always AP214: the product structure below is AP214's, whatever schema the source declared.
      `FILE_SCHEMA((${stepString(OUTPUT_SCHEMA)}));`,
      "ENDSEC;",
      "DATA;",
      "#1=APPLICATION_CONTEXT('core data for automotive mechanical design processes');",
      "#2=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);",
      "#3=PRODUCT_CONTEXT('',#1,'mechanical');",
      `#4=PRODUCT(${stepString(partNumber ?? name)},${stepString(name)},'',(#3));`,
      "#5=PRODUCT_DEFINITION_FORMATION('','',#4);",
      "#6=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');",
      "#7=PRODUCT_DEFINITION('design','',#5,#6);",
      "#8=PRODUCT_DEFINITION_SHAPE('','',#7);",
      "#9=SHAPE_DEFINITION_REPRESENTATION(#8,#10);",
      `#10=${repType}(${stepString(name)},(#11,${bodyRefs}),#${renumber(context)});`,
      "#11=AXIS2_PLACEMENT_3D('',#12,#13,#14);",
      "#12=CARTESIAN_POINT('',(0.,0.,0.));",
      "#13=DIRECTION('',(0.,0.,1.));",
      "#14=DIRECTION('',(1.,0.,0.));",
    ];
    for (const id of ids) {
      lines.push(`#${renumber(id)}=${remapEntityText(index, index.entities.get(id)!, renumber)};`);
    }
    lines.push("ENDSEC;", "END-ISO-10303-21;", "");
    return { name, step: lines.join("\n"), bodyCount: bodies.length };
  };

  return {
    partToStep: (part) => write(part.name, part.partNumber, part.bodies),
    bodyToStep: (part, bodyIndex) => {
      const body = part.bodies[bodyIndex];
      if (!body) throw new StepFormatError("corrupt", "There is no such body.");
      return write(`${part.name} - ${body.name}`, part.partNumber, [body]);
    },
  };
}
