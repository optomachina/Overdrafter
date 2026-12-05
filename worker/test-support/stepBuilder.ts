/**
 * Builds small, valid AP214 STEP text for tests: products with box solids, assemblies with
 * occurrences, and (optionally) the placement entities a CAD system writes.
 */

export type StepBox = {
  name?: string;
  size: [number, number, number];
  /** Write the box as a FACETED_BREP of FACE_SURFACE faces bounded by POLY_LOOPs instead of an advanced B-rep. */
  faceted?: boolean;
};

export type StepProductSpec = {
  /** How `children` refer to this product; defaults to the name. Lets two products share a name. */
  id?: string;
  name: string;
  partNumber?: string;
  boxes?: StepBox[];
  /** Ids (or names) of child products, one entry per occurrence. */
  children?: string[];
  /** Put the geometry in its own representation linked from the product's (as some exporters do). */
  linkedGeometry?: boolean;
  /** Like linkedGeometry, with an intermediate representation between the two. */
  chainedGeometry?: boolean;
  /** SI prefix of the length unit in the product's context, for example ".CENTI.". Defaults to ".MILLI.". */
  lengthPrefix?: string;
  /** Adds a MAPPED_ITEM to the product's representation. */
  mappedItem?: boolean;
};

export type BuildStepOptions = {
  products: StepProductSpec[];
  /** Write CONTEXT_DEPENDENT_SHAPE_REPRESENTATION and a complex relationship per occurrence. */
  placements?: boolean;
  /** A text added to the file as a comment (for the comment-skipping test). */
  comment?: string;
};

class Writer {
  private next = 1;
  readonly lines: string[] = [];
  add(body: string): number {
    const id = this.next;
    this.next += 1;
    this.lines.push(`#${id}=${body};`);
    return id;
  }
  reserve(): number {
    const id = this.next;
    this.next += 1;
    return id;
  }
  set(id: number, body: string) {
    this.lines.push(`#${id}=${body};`);
  }
}

const num = (value: number) => (Number.isInteger(value) ? `${value}.` : String(value));
const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

const VERTICES: Array<[number, number, number]> = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const EDGES: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
const FACES: number[][] = [
  [0, 3, 2, 1],
  [4, 5, 6, 7],
  [0, 1, 5, 4],
  [3, 7, 6, 2],
  [0, 4, 7, 3],
  [1, 2, 6, 5],
];

function planeFor(w: Writer, scale: (v: [number, number, number]) => [number, number, number], cycle: number[]): number {
  const p0 = scale(VERTICES[cycle[0]!]!);
  const p1 = scale(VERTICES[cycle[1]!]!);
  const p2 = scale(VERTICES[cycle[2]!]!);
  const e1: [number, number, number] = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const e2: [number, number, number] = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
  const n: [number, number, number] = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const nl = Math.hypot(...n);
  const el = Math.hypot(...e1);
  const origin = w.add(`CARTESIAN_POINT('',(${num(p0[0])},${num(p0[1])},${num(p0[2])}))`);
  const axis = w.add(`DIRECTION('',(${num(n[0] / nl)},${num(n[1] / nl)},${num(n[2] / nl)}))`);
  const ref = w.add(`DIRECTION('',(${num(e1[0] / el)},${num(e1[1] / el)},${num(e1[2] / el)}))`);
  const placement = w.add(`AXIS2_PLACEMENT_3D('',#${origin},#${axis},#${ref})`);
  return w.add(`PLANE('',#${placement})`);
}

function writeBox(w: Writer, box: StepBox, fallbackName: string): number {
  const [sx, sy, sz] = box.size;
  const scale = (v: [number, number, number]): [number, number, number] => [v[0] * sx, v[1] * sy, v[2] * sz];
  const points = VERTICES.map((v) => {
    const [x, y, z] = scale(v);
    return w.add(`CARTESIAN_POINT('',(${num(x)},${num(y)},${num(z)}))`);
  });
  const vertexPoints = points.map((p) => w.add(`VERTEX_POINT('',#${p})`));
  const edgeCurves = EDGES.map(([a, b]) => {
    const pa = scale(VERTICES[a]!);
    const pb = scale(VERTICES[b]!);
    const d: [number, number, number] = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const length = Math.hypot(...d);
    const direction = w.add(`DIRECTION('',(${num(d[0] / length)},${num(d[1] / length)},${num(d[2] / length)}))`);
    const vector = w.add(`VECTOR('',#${direction},${num(length)})`);
    const line = w.add(`LINE('',#${points[a]},#${vector})`);
    return w.add(`EDGE_CURVE('',#${vertexPoints[a]},#${vertexPoints[b]},#${line},.T.)`);
  });
  if (box.faceted) {
    const facetedFaces = FACES.map((cycle) => {
      const loop = w.add(`POLY_LOOP('',(${cycle.map((i) => `#${points[i]}`).join(",")}))`);
      const bound = w.add(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      return w.add(`FACE_SURFACE('',(#${bound}),#${planeFor(w, scale, cycle)},.T.)`);
    });
    const facetedShell = w.add(`CLOSED_SHELL('',(${facetedFaces.map((id) => `#${id}`).join(",")}))`);
    return w.add(`FACETED_BREP(${quote(box.name ?? fallbackName)},#${facetedShell})`);
  }
  const faces = FACES.map((cycle) => {
    const oriented = cycle.map((from, i) => {
      const to = cycle[(i + 1) % cycle.length]!;
      const forward = EDGES.findIndex(([a, b]) => a === from && b === to);
      if (forward >= 0) return w.add(`ORIENTED_EDGE('',*,*,#${edgeCurves[forward]},.T.)`);
      const backward = EDGES.findIndex(([a, b]) => a === to && b === from);
      return w.add(`ORIENTED_EDGE('',*,*,#${edgeCurves[backward]},.F.)`);
    });
    const loop = w.add(`EDGE_LOOP('',(${oriented.map((id) => `#${id}`).join(",")}))`);
    const bound = w.add(`FACE_OUTER_BOUND('',#${loop},.T.)`);
    const plane = planeFor(w, scale, cycle);
    return w.add(`ADVANCED_FACE('',(#${bound}),#${plane},.T.)`);
  });
  const shell = w.add(`CLOSED_SHELL('',(${faces.map((id) => `#${id}`).join(",")}))`);
  return w.add(`MANIFOLD_SOLID_BREP(${quote(box.name ?? fallbackName)},#${shell})`);
}

export function buildStepText(options: BuildStepOptions): string {
  const w = new Writer();
  const appContext = w.add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  w.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appContext})`);
  const productContext = w.add(`PRODUCT_CONTEXT('',#${appContext},'mechanical')`);
  const definitionContext = w.add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appContext},'design')`);
  const contexts = new Map<string, number>();
  const contextFor = (prefix: string): number => {
    const known = contexts.get(prefix);
    if (known !== undefined) return known;
    const lengthUnit = w.reserve();
    const angleUnit = w.reserve();
    const solidAngleUnit = w.reserve();
    const uncertainty = w.reserve();
    const context = w.reserve();
    w.set(lengthUnit, `(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(${prefix},.METRE.))`);
    w.set(angleUnit, "(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))");
    w.set(solidAngleUnit, "(NAMED_UNIT(*) SOLID_ANGLE_UNIT() SI_UNIT($,.STERADIAN.))");
    w.set(uncertainty, `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#${lengthUnit},'distance_accuracy_value','confusion accuracy')`);
    w.set(
      context,
      `(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lengthUnit},#${angleUnit},#${solidAngleUnit})) REPRESENTATION_CONTEXT('ctx','3D'))`,
    );
    contexts.set(prefix, context);
    return context;
  };

  const definitions = new Map<string, { definition: number; representation: number; spec: StepProductSpec }>();
  const axisFor = () => {
    const p = w.add("CARTESIAN_POINT('',(0.,0.,0.))");
    const z = w.add("DIRECTION('',(0.,0.,1.))");
    const x = w.add("DIRECTION('',(1.,0.,0.))");
    return w.add(`AXIS2_PLACEMENT_3D('',#${p},#${z},#${x})`);
  };
  for (const spec of options.products) {
    const product = w.add(`PRODUCT(${quote(spec.partNumber ?? spec.name)},${quote(spec.name)},'',(#${productContext}))`);
    const formation = w.add(`PRODUCT_DEFINITION_FORMATION('','',#${product})`);
    const definition = w.add(`PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`);
    const shape = w.add(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`);
    const axis = axisFor();
    const solids = (spec.boxes ?? []).map((box, i) => writeBox(w, box, `Body${i + 1}`));
    const context = contextFor(spec.lengthPrefix ?? ".MILLI.");
    if (spec.mappedItem && (spec.linkedGeometry || spec.chainedGeometry)) {
      // The linked forms below never list the item, so the analyzer would not reach it and a test could not fail on it.
      throw new Error(`Product ${spec.name}: mappedItem cannot be combined with linkedGeometry or chainedGeometry.`);
    }
    const mapped = spec.mappedItem ? `,#${w.add(`MAPPED_ITEM('',#${axis},#${axis})`)}` : "";
    let representation: number;
    if (spec.chainedGeometry && solids.length > 0) {
      representation = w.add(`SHAPE_REPRESENTATION('',(#${axis}),#${context})`);
      const middle = w.add(`SHAPE_REPRESENTATION('',(#${axisFor()}),#${context})`);
      const geometry = w.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${axisFor()},${solids.map((id) => `#${id}`).join(",")}),#${context})`);
      w.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${representation},#${middle})`);
      w.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${middle},#${geometry})`);
    } else if (spec.linkedGeometry && solids.length > 0) {
      representation = w.add(`SHAPE_REPRESENTATION('',(#${axis}),#${context})`);
      const geometry = w.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${axisFor()},${solids.map((id) => `#${id}`).join(",")}),#${context})`);
      w.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${representation},#${geometry})`);
    } else if (solids.length > 0) {
      representation = w.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${axis},${solids.map((id) => `#${id}`).join(",")}${mapped}),#${context})`);
    } else {
      representation = w.add(`SHAPE_REPRESENTATION('',(#${axis}${mapped}),#${context})`);
    }
    w.add(`SHAPE_DEFINITION_REPRESENTATION(#${shape},#${representation})`);
    definitions.set(spec.id ?? spec.name, { definition, representation, spec });
  }
  let occurrence = 0;
  for (const { definition, representation, spec } of definitions.values()) {
    for (const childName of spec.children ?? []) {
      const child = definitions.get(childName);
      if (!child) throw new Error(`Unknown child product ${childName}`);
      occurrence += 1;
      const usage = w.add(
        `NEXT_ASSEMBLY_USAGE_OCCURRENCE(${quote(String(occurrence))},${quote(`${childName}:${occurrence}`)},'',#${definition},#${child.definition},$)`,
      );
      if (options.placements) {
        const usageShape = w.add(`PRODUCT_DEFINITION_SHAPE('Placement','',#${usage})`);
        const a1 = axisFor();
        const a2 = axisFor();
        const transform = w.add(`ITEM_DEFINED_TRANSFORMATION('','',#${a1},#${a2})`);
        const relationship = w.add(
          `(REPRESENTATION_RELATIONSHIP('','',#${child.representation},#${representation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${transform}) SHAPE_REPRESENTATION_RELATIONSHIP())`,
        );
        w.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${relationship},#${usageShape})`);
      }
    }
  }
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('test.step','2026-01-01T00:00:00',(''),(''),'test','test','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...(options.comment ? [`/* ${options.comment} */`] : []),
    ...w.lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}
