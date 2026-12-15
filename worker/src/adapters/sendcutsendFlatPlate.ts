import { readStepEntityParameters, type CanonicalEdgeGeometry, type Vector3 } from "../extraction/stepGeometryMetadata.js";
import { inspectSendCutSendSheetTopology } from "./sendcutsendEnvelope.js";

type Axis = keyof Vector3;
type Entity = { type: string; args: string[] };
type Placement = { origin: Vector3; axis: Vector3 };
type Curve = Placement & { kind: "LINE" | "CIRCLE"; radius: number; sense: number };
type Edge = { start: Vector3; end: Vector3; curve: Curve };
const AXES = ["x", "y", "z"] as const;
const ANGULAR_TOLERANCE = 1e-8;
const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
const subtract = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const length = (a: Vector3) => Math.hypot(a.x, a.y, a.z);

/**
 * Proves an axis-aligned, single closed extrusion from analytic STEP geometry.
 * All vertices lie on the two caps. Actual PLANE/LINE parameters must agree
 * with their topology; circular cap edges must agree with full-depth cylinders.
 * Equal cap vertices alone cannot prove this (a curved wall could bow between them).
 * Transforms, unsupported surfaces, intermediate floors and slopes fail closed.
 */
export function inspectSendCutSendFlatPlate(input: { fileName: string; buffer: Buffer }): number | null {
  try {
    const metadata = inspectSendCutSendSheetTopology(input);
    const body = metadata?.bodies[0];
    const box = body?.boundingBox;
    if (!metadata || !body || !box || body.vertexIds.length > 5_000) return null;
    const scale = metadata.units.length === "millimeter" ? 1 / 25.4 : metadata.units.length === "inch" ? 1 : null;
    if (scale === null) return null;
    const tolerance = Math.min(Math.max(box.size.x, box.size.y, box.size.z) * 1e-6, 0.0001 / scale);
    const thinnest = Math.min(box.size.x, box.size.y, box.size.z);
    if (!Number.isFinite(thinnest) || thinnest <= tolerance) return null;
    const parameters = readStepEntityParameters(input.buffer.toString("utf8"));
    const analytic = new AnalyticStep(parameters);
    const positions = new Map(metadata.vertices.map((vertex) => [vertex.id, vertex.position]));
    const edges = new Map<string, Edge>();
    for (const edge of metadata.edges) {
      const start = positions.get(edge.startVertexId!);
      const end = positions.get(edge.endVertexId!);
      const curve = analytic.curve(edge);
      if (!start || !end || !curve || !onCurve(start, curve, tolerance) || !onCurve(end, curve, tolerance)) return null;
      edges.set(edge.id, { start, end, curve });
    }
    const vertices = metadata.vertices.map((vertex) => vertex.position);
    const valid = AXES.filter((axis) => box.size[axis] - thinnest <= tolerance).some((thin) => {
      const proof = new ExtrusionProof(thin, box, tolerance);
      if (!proof.matchVertices(vertices) || ![...edges.values()].every((edge) => proof.edge(edge))) return false;
      const caps: number[] = [];
      for (const face of metadata.faces) {
        const entity = parameters.get(face.sourceEntityId);
        const surface = entity && parameters.get(entity.args[2]!);
        const placement = surface && analytic.placement(surface.args[1]!);
        if (!surface || !placement) return false;
        const faceEdges = face.edgeIds.map((id) => edges.get(id)!);
        if (surface.type === "PLANE" && proof.parallel(placement.axis)) {
          const cap = proof.cap(placement.origin);
          if (cap === null || !faceEdges.every((edge) => proof.cap(edge.start) === cap && proof.cap(edge.end) === cap)) return false;
          caps.push(cap);
        } else if (!proof.wall(surface, placement, faceEdges)) return false;
        if (!faceEdges.every((edge) => onSurface(edge, surface, placement, proof, tolerance))) return false;
      }
      return caps.length === 2 && caps.includes(0) && caps.includes(1);
    });
    return valid ? thinnest * scale : null;
  } catch {
    return null;
  }
}

class AnalyticStep {
  constructor(private entities: Map<string, Entity>) {}

  vector(ref: string, type: "CARTESIAN_POINT" | "DIRECTION"): Vector3 | null {
    const entity = this.entities.get(ref);
    const tuple = entity?.args[1];
    if (entity?.type !== type || !tuple?.startsWith("(") || !tuple.endsWith(")")) return null;
    const numbers = tuple.slice(1, -1).split(",").map((value) => value.trim() ? Number(value) : NaN);
    if (numbers.length !== 3 || !numbers.every(Number.isFinite)) return null;
    const vector = { x: numbers[0]!, y: numbers[1]!, z: numbers[2]! };
    if (type === "CARTESIAN_POINT") return vector;
    const magnitude = length(vector);
    return magnitude > 0 ? { x: vector.x / magnitude, y: vector.y / magnitude, z: vector.z / magnitude } : null;
  }

  placement(ref: string): Placement | null {
    const entity = this.entities.get(ref);
    if (entity?.type !== "AXIS2_PLACEMENT_3D") return null;
    const origin = this.vector(entity.args[1]!, "CARTESIAN_POINT");
    const axis = entity.args[2] === "$" ? { x: 0, y: 0, z: 1 } : this.vector(entity.args[2]!, "DIRECTION");
    const reference = entity.args[3] === "$" ? { x: 1, y: 0, z: 0 } : this.vector(entity.args[3]!, "DIRECTION");
    return origin && axis && reference && Math.abs(dot(axis, reference)) < 1 - ANGULAR_TOLERANCE ? { origin, axis } : null;
  }

  curve(edge: CanonicalEdgeGeometry): Curve | null {
    const definition = this.entities.get(edge.sourceEntityId);
    const curve = definition && this.entities.get(definition.args[3]!);
    if (!curve || ![".T.", ".F."].includes(definition!.args[4]!)) return null;
    const sense = definition!.args[4] === ".T." ? 1 : -1;
    if (curve.type === "CIRCLE") {
      const placement = this.placement(curve.args[1]!);
      const radius = Number(curve.args[2]);
      return placement && Number.isFinite(radius) && radius > 0 ? { ...placement, kind: "CIRCLE", radius, sense } : null;
    }
    if (curve.type !== "LINE") return null;
    const origin = this.vector(curve.args[1]!, "CARTESIAN_POINT");
    const vector = this.entities.get(curve.args[2]!);
    const axis = vector?.type === "VECTOR" ? this.vector(vector.args[1]!, "DIRECTION") : null;
    const magnitude = Number(vector?.args[2]);
    return origin && axis && Number.isFinite(magnitude) && magnitude > 0 ? { origin, axis, kind: "LINE", radius: 0, sense } : null;
  }
}

function onCurve(point: Vector3, curve: Curve, tolerance: number) {
  const delta = subtract(point, curve.origin);
  const along = dot(delta, curve.axis);
  const radial = length({ x: delta.x - along * curve.axis.x, y: delta.y - along * curve.axis.y, z: delta.z - along * curve.axis.z });
  return curve.kind === "LINE" ? radial <= tolerance : Math.abs(along) <= tolerance && Math.abs(radial - curve.radius) <= tolerance;
}

class ExtrusionProof {
  private profile: Axis[];
  constructor(readonly thin: Axis, private box: { min: Vector3; max: Vector3 }, readonly tolerance: number) {
    this.profile = AXES.filter((axis) => axis !== thin);
  }
  near(a: number, b: number) { return Math.abs(a - b) <= this.tolerance; }
  parallel(axis: Vector3) { return this.profile.every((coordinate) => Math.abs(axis[coordinate]) <= ANGULAR_TOLERANCE); }
  cap(point: Vector3): number | null {
    if (this.near(point[this.thin], this.box.min[this.thin])) return 0;
    if (this.near(point[this.thin], this.box.max[this.thin])) return 1;
    return null;
  }
  sameProfile(a: Vector3, b: Vector3) { return this.profile.every((axis) => this.near(a[axis], b[axis])); }
  matchVertices(vertices: Vector3[]) {
    if (vertices.some((point) => this.cap(point) === null)) return false;
    const low = vertices.filter((point) => this.cap(point) === 0);
    const high = vertices.filter((point) => this.cap(point) === 1);
    if (low.length < 3 || low.length !== high.length) return false;
    return low.every((point) => {
      const index = high.findIndex((other) => this.sameProfile(point, other));
      if (index < 0) return false;
      high.splice(index, 1);
      return true;
    });
  }
  edge(edge: Edge) {
    return edge.curve.kind === "CIRCLE"
      ? this.cap(edge.start) === this.cap(edge.end) && this.cap(edge.curve.origin) === this.cap(edge.start) && this.parallel(edge.curve.axis)
      : this.cap(edge.start) === this.cap(edge.end) || this.parallel(edge.curve.axis);
  }
  sameEdge(a: Edge, b: Edge) {
    if (a.curve.kind !== b.curve.kind) return false;
    const forward = this.sameProfile(a.start, b.start) && this.sameProfile(a.end, b.end);
    const reverse = this.sameProfile(a.start, b.end) && this.sameProfile(a.end, b.start);
    if (!forward && !reverse) return false;
    if (a.curve.kind === "LINE") return true;
    if (!this.near(a.curve.radius, b.curve.radius) || !this.sameProfile(a.curve.origin, b.curve.origin)) return false;
    if (this.sameProfile(a.start, a.end)) return true; // Full circles have no complementary arc.
    const direction = a.curve.axis[this.thin] * a.curve.sense * b.curve.axis[this.thin] * b.curve.sense;
    return (forward && direction > 0) || (reverse && direction < 0);
  }
  wall(surface: Entity, placement: Placement, edges: Edge[]) {
    if (surface.type === "PLANE") {
      if (Math.abs(placement.axis[this.thin]) > ANGULAR_TOLERANCE || edges.some((edge) => edge.curve.kind !== "LINE")) return false;
    } else if (surface.type !== "CYLINDRICAL_SURFACE" || !this.parallel(placement.axis)) return false;
    const low = edges.filter((edge) => this.cap(edge.start) === 0 && this.cap(edge.end) === 0);
    const high = edges.filter((edge) => this.cap(edge.start) === 1 && this.cap(edge.end) === 1);
    if (low.length === 0 || low.length !== high.length) return false;
    return low.every((edge) => {
      const index = high.findIndex((other) => this.sameEdge(edge, other));
      if (index < 0) return false;
      high.splice(index, 1);
      return true;
    });
  }
}

function onSurface(edge: Edge, surface: Entity, placement: Placement, proof: ExtrusionProof, tolerance: number) {
  if (surface.type === "PLANE") {
    if (![edge.start, edge.end].every((point) => Math.abs(dot(subtract(point, placement.origin), placement.axis)) <= tolerance)) return false;
    return edge.curve.kind === "LINE" || (proof.parallel(placement.axis) && Math.abs(dot(subtract(edge.curve.origin, placement.origin), placement.axis)) <= tolerance);
  }
  const radius = Number(surface.args[2]);
  if (!Number.isFinite(radius) || radius <= 0) return false;
  const radialDistance = (point: Vector3) => {
    const delta = subtract(point, placement.origin);
    delta[proof.thin] = 0;
    return length(delta);
  };
  if (![edge.start, edge.end].every((point) => Math.abs(radialDistance(point) - radius) <= tolerance)) return false;
  return edge.curve.kind === "LINE" ? proof.parallel(edge.curve.axis)
    : proof.sameProfile(edge.curve.origin, placement.origin) && proof.near(edge.curve.radius, radius);
}
