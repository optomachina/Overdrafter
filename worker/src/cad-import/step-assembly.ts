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
  entityRefs,
  indexStep,
  parseStepEntity,
  refId,
  remapEntityText,
  StepFormatError,
  stepPart,
  strValue,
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
};

export type StepUnsupportedReason =
  | "empty"
  | "not_step"
  | "too_large"
  | "no_product_structure"
  | "unsupported_encoding"
  | "assembly_cycle"
  | "limits_exceeded"
  | "corrupt";

export type StepBodyInfo = {
  /** The solid's entity number in the source file. */
  entityId: number;
  /** The shape representation holding it. */
  representationId: number;
  name: string;
  kind: "solid" | "surface";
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

type ProductDef = {
  id: number;
  name: string;
  partNumber: string | null;
  bodies: StepBodyInfo[];
};

type Occurrence = { parent: number; child: number };

/**
 * Hashes the geometry reachable from a body, independent of entity numbering, together with the
 * representation context (units and tolerance) so the same numbers in different units never match.
 */
function geometrySignature(
  cursor: Cursor,
  bodyId: number,
  contextId: number | null,
  budget: { visits: number; chars: number },
): string {
  const order: number[] = [];
  const position = new Map<number, number>();
  const stack: number[] = contextId === null ? [bodyId] : [contextId, bodyId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (position.has(id)) continue;
    const ref = cursor.index.entities.get(id);
    if (!ref) {
      // An incomplete graph must not be hashed and merged as if it were whole.
      throw new Unsupported("corrupt", `A body refers to entity #${id}, which is not in the file.`);
    }
    budget.visits -= 1;
    budget.chars -= ref.end - ref.start;
    if (budget.visits < 0 || budget.chars < 0) {
      throw new Unsupported("limits_exceeded", "Hashing the geometry reads more of the file than the reader allows.");
    }
    position.set(id, order.length);
    order.push(id);
    const refs = entityRefs(cursor.index, ref);
    for (let i = refs.length - 1; i >= 0; i -= 1) {
      if (!position.has(refs[i]!)) stack.push(refs[i]!);
    }
  }
  const hash = createHash("sha256");
  for (const id of order) {
    hash.update(canonicalEntityText(cursor.index, cursor.index.entities.get(id)!, (target) => position.get(target) ?? -1));
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 32);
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
  if (type === "COMPLEX" || type === "REPRESENTATION" || type === "DEFINITIONAL_REPRESENTATION") return "readable";
  if (type === "SHAPE_REPRESENTATION" || type.endsWith("_SHAPE_REPRESENTATION")) {
    return type === "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION" ? "unknown" : "readable";
  }
  return "unknown";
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
  const productOf = new Map<number, { name: string; partNumber: string | null }>();
  for (const id of idsOf("PRODUCT")) {
    const args = argsFor(entityOf(cursor, id)!, "PRODUCT");
    const partNumber = strValue(args[0]);
    productOf.set(id, { name: strValue(args[1]) || partNumber, partNumber: partNumber || null });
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
    const definition = refId(argsFor(entityOf(cursor, id)!, "PRODUCT_DEFINITION_SHAPE")[2]);
    if (definition !== null && definitions.has(definition)) definitionOfShape.set(id, definition);
  }
  const ownReps = new Map<number, number[]>();
  const repOwner = new Map<number, number>();
  for (const id of idsOf("SHAPE_DEFINITION_REPRESENTATION")) {
    const args = argsFor(entityOf(cursor, id)!, "SHAPE_DEFINITION_REPRESENTATION");
    const definition = definitionOfShape.get(refId(args[0]) ?? -1);
    const rep = refId(args[1]);
    if (definition === undefined || rep === null) continue;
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
      const kind = representationKind(repEntity.type);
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
  const budget = { visits: limits.maxGeometryVisits, chars: limits.maxGeometryChars };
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
      body.signature = geometrySignature(cursor, body.entityId, contextForRepresentation(body.representationId), budget);
      bodies += 1;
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
  let mergedDuplicates = 0;

  const bodiesSignature = (list: StepBodyInfo[]) =>
    list.length === 0 ? null : shortHash(list.map((body) => body.signature).sort().join(","));

  const makePart = (product: ProductDef, name: string, list: StepBodyInfo[]): string => {
    const geometry = bodiesSignature(list);
    // Without geometry there is nothing to compare, so only an identical part number can establish identity.
    const identity = geometry ?? `none:${product.partNumber ?? `definition-${product.id}`}`;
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
    if (known !== undefined && state.get(id) === "done") return known;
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
    if (childIds.length === 0) {
      key = makePart(product, product.name, product.bodies);
    } else {
      const quantities = new Map<string, number>();
      for (const childId of childIds) {
        const childKey = resolve(childId, depth + 1);
        quantities.set(childKey, (quantities.get(childKey) ?? 0) + 1);
      }
      if (product.bodies.length > 0) {
        // Loose geometry sitting in an assembly becomes a part of its own, so nothing is dropped.
        const loose = makePart(product, `${product.name} (loose bodies)`, product.bodies);
        quantities.set(loose, (quantities.get(loose) ?? 0) + 1);
        warnings.add(`Assembly "${product.name}" also holds its own bodies; they are listed as a separate part.`);
      }
      const shape = [...quantities.entries()].map(([child, quantity]) => `${child}x${quantity}`).sort().join(",");
      key = `a-${shortHash(`${normalizeName(product.name)}|${shape}`).slice(0, 16)}`;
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
  },
  {
    type: "MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
    bodies: ["SHELL_BASED_SURFACE_MODEL"],
    faces: ["ADVANCED_FACE", "FACE_SURFACE", "ORIENTED_FACE"],
    shells: ["OPEN_SHELL", "CLOSED_SHELL", "ORIENTED_OPEN_SHELL", "ORIENTED_CLOSED_SHELL"],
    loops: ["EDGE_LOOP", "POLY_LOOP", "VERTEX_LOOP"],
  },
];

const kindOf = (names: string[], kinds: readonly string[]) => kinds.find((kind) => names.includes(kind)) ?? null;

/**
 * The shape representation type the standalone file declares. It is chosen from the bodies themselves,
 * never copied from the source, and only when every face, shell and loop reachable from the bodies has a
 * type that representation allows; anything else is refused with unsupported_encoding.
 */
function brepRepresentationType(index: StepIndex, bodies: StepBodyInfo[], closureIds: number[]): string {
  const bodyTypes = new Set(bodies.map((body) => index.entities.get(body.entityId)?.type ?? ""));
  const rule = BREP_RULES.find((candidate) => [...bodyTypes].every((type) => candidate.bodies.includes(type)));
  const refuse = (why: string): never => {
    throw new StepFormatError(
      "unsupported_encoding",
      `These bodies do not fit a B-rep shape representation (${why}); extract them one body at a time or leave them unsplit.`,
    );
  };
  if (!rule) return refuse(`body types ${[...bodyTypes].sort().join(", ")} cannot share one representation`);
  let faces = 0;
  for (const id of closureIds) {
    const ref = index.entities.get(id)!;
    const names = ref.type === "COMPLEX" ? complexPartNames(index, ref) : [ref.type];
    const foreign = names.find((name) => FOREIGN_TOPOLOGY.has(name));
    if (foreign) refuse(`${foreign} topology`);
    const face = kindOf(names, FACE_KINDS);
    if (face) {
      faces += 1;
      if (!rule.faces.includes(face)) refuse(`${face} in ${rule.type}`);
    }
    const shell = kindOf(names, SHELL_KINDS);
    if (shell && !rule.shells.includes(shell)) refuse(`${shell} in ${rule.type}`);
    const loop = kindOf(names, LOOP_KINDS);
    if (loop && !rule.loops.includes(loop)) refuse(`${loop} in ${rule.type}`);
  }
  if (faces === 0) refuse("no faces");
  return rule.type;
}

export function createStepExtractor(
  input: Uint8Array | string,
  options: { limits?: Partial<StepReadLimits>; timestamp?: string } = {},
): StepExtractor {
  const limits = resolveStepReadLimits(options.limits);
  const index = indexStep(toText(input, limits), limits);
  const cursor: Cursor = { index, cache: new Map(), budget: { values: limits.maxParsedValues } };

  const closure = (roots: number[]): number[] => {
    const seen = new Set<number>();
    let chars = limits.maxGeometryChars;
    const stack = [...roots];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      const ref = index.entities.get(id);
      if (!ref) throw new StepFormatError("corrupt", `Entity #${id} is not in the file.`);
      seen.add(id);
      chars -= ref.end - ref.start;
      if (chars < 0) {
        throw new StepFormatError("limits_exceeded", "The extracted file would read more of the source than the reader allows.");
      }
      if (seen.size > limits.maxExtractEntities) {
        throw new StepFormatError("limits_exceeded", "The extracted file would hold more entities than the reader allows.");
      }
      for (const target of entityRefs(index, ref)) if (!seen.has(target)) stack.push(target);
    }
    return [...seen].sort((a, b) => a - b);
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
    const firstCopied = 15; // entities 1 to 14 are the new product structure
    const mapping = new Map<number, number>();
    ids.forEach((id, i) => mapping.set(id, firstCopied + i));
    const renumber = (id: number) => mapping.get(id) ?? 0;
    const repType = brepRepresentationType(index, bodies, ids);
    const bodyRefs = bodies.map((body) => `#${renumber(body.entityId)}`).join(",");
    const lines: string[] = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_DESCRIPTION(('Overdrafter split part'),'2;1');",
      `FILE_NAME(${stepString(`${name}.step`)},${stepString(options.timestamp ?? new Date().toISOString().slice(0, 19))},(''),(''),'Overdrafter','Overdrafter','');`,
      `FILE_SCHEMA((${stepString(index.schema ?? "AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }")}));`,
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
