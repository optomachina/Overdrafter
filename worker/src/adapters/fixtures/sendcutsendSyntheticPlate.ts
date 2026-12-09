/** Small, entirely synthetic analytic STEP B-reps; millimeters, no CAD kernel or network. */
export function sendCutSendSyntheticPlate(thicknessInch: number, feature: "round" | "round_arcs" | "cutout" | "blind" | "countersink" | "counterbore" | "none" = "round") {
  const entities: string[] = [];
  const add = (value: string) => { const id = `#${entities.length + 1}`; entities.push(`${id}=${value};`); return id; };
  const vertices = new Map<string, number[]>();
  const point = (position: number[]) => add(`CARTESIAN_POINT('',(${position.join(",")}))`);
  const vertex = (position: number[]) => { const id = add(`VERTEX_POINT('',${point(position)})`); vertices.set(id, position); return id; };
  const direction = (values: number[]) => add(`DIRECTION('',(${values.join(",")}))`);
  const placement = (position: number[], normal = [0, 0, 1]) => add(`AXIS2_PLACEMENT_3D('',${point(position)},${direction(normal)},${direction(normal[0] ? [0, 1, 0] : [1, 0, 0])})`);
  const line = (a: string, b: string) => {
    const start = vertices.get(a)!;
    const end = vertices.get(b)!;
    const vector = add(`VECTOR('',${direction(end.map((value, index) => value - start[index]!))},1.)`);
    return add(`EDGE_CURVE('',${a},${b},${add(`LINE('',${point(start)},${vector})`)},.T.)`);
  };
  const bound = (edges: Array<[string, boolean]>, outer = true) => {
    const oriented = edges.map(([edge, forward]) => add(`ORIENTED_EDGE('',*,*,${edge},.${forward ? "T" : "F"}.)`));
    return add(`${outer ? "FACE_OUTER_BOUND" : "FACE_BOUND"}('',${add(`EDGE_LOOP('',(${oriented.join(",")}))`)},.T.)`);
  };
  const reversed = (edges: Array<[string, boolean]>): Array<[string, boolean]> => [...edges].reverse().map(([edge, forward]) => [edge, !forward]);
  const faces: string[] = [];
  const face = (bounds: string[], surface: string, sameSense = true) => { const id = add(`ADVANCED_FACE('',(${bounds.join(",")}),${surface},.${sameSense ? "T" : "F"}.)`); faces.push(id); return id; };
  const plane = (position: number[], normal: number[]) => add(`PLANE('',${placement(position, normal)})`);
  const thickness = thicknessInch * 25.4;
  const lowBounds: string[] = [];
  const highBounds: string[] = [];
  const polygon = (profile: number[][], outer: boolean) => {
    const low = profile.map(([x, y]) => vertex([x!, y!, 0]));
    const high = profile.map(([x, y]) => vertex([x!, y!, thickness]));
    const lowEdges = low.map((a, index) => line(a, low[(index + 1) % low.length]!));
    const highEdges = high.map((a, index) => line(a, high[(index + 1) % high.length]!));
    const sideEdges = low.map((a, index) => line(a, high[index]!));
    const lowProfile: Array<[string, boolean]> = lowEdges.map((edge) => [edge, true]);
    const highProfile: Array<[string, boolean]> = highEdges.map((edge) => [edge, true]);
    lowBounds.push(bound(outer ? reversed(lowProfile) : lowProfile, outer));
    highBounds.push(bound(outer ? highProfile : reversed(highProfile), outer));
    profile.forEach(([x, y], index) => {
      const next = (index + 1) % profile.length;
      const [nx, ny] = profile[next]!;
      const wall: Array<[string, boolean]> = [[lowEdges[index]!, true], [sideEdges[next]!, true], [highEdges[index]!, false], [sideEdges[index]!, false]];
      const normal = [ny! - y!, x! - nx!, 0].map((coordinate) => outer ? coordinate : -coordinate);
      face([bound(outer ? wall : reversed(wall))], plane([x!, y!, 0], normal));
    });
  };
  polygon([[0, 0], [609.6, 0], [609.6, 609.6], [0, 609.6]], true);
  if (feature === "cutout") polygon([[100, 100], [150, 100], [150, 175], [100, 175]], false);
  if (!["cutout", "none"].includes(feature)) {
    for (const [x, y] of [[50, 50], [550, 50], [550, 550], [50, 550]]) {
      const rings = (feature === "countersink" ? [[0, 3], [thickness / 2, 3], [thickness, 5]]
        : feature === "counterbore" ? [[0, 3], [thickness / 2, 3], [thickness / 2, 5], [thickness, 5]]
          : [[feature === "blind" ? thickness / 2 : 0, 3], [thickness, 3]])
        .map(([z, radius]) => {
          const v = vertex([x! + radius!, y!, z!]);
          const circle = add(`CIRCLE('',${placement([x!, y!, z!])},${radius})`);
          const back = feature === "round_arcs" ? vertex([x! - radius!, y!, z!]) : v;
          const edge = add(`EDGE_CURVE('',${v},${back},${circle},.T.)`);
          const backEdge = feature === "round_arcs" ? add(`EDGE_CURVE('',${back},${v},${circle},.T.)`) : null;
          return { z: z!, radius: radius!, v, back, edge, backEdge };
        });
      if (feature === "blind") face([bound([[rings[0]!.edge, true]])], plane([x!, y!, rings[0]!.z], [0, 0, 1]));
      else lowBounds.push(bound([[rings[0]!.edge, true], ...(rings[0]!.backEdge ? [[rings[0]!.backEdge, true] as [string, boolean]] : [])], false));
      highBounds.push(bound(reversed([[rings.at(-1)!.edge, true], ...(rings.at(-1)!.backEdge ? [[rings.at(-1)!.backEdge!, true] as [string, boolean]] : [])]), false));
      rings.slice(0, -1).forEach((low, index) => {
        const high = rings[index + 1]!;
        if (low.z === high.z) {
          face([bound([[high.edge, true]]), bound([[low.edge, false]], false)], plane([x!, y!, low.z], [0, 0, 1]));
          return;
        }
        const seam = line(low.v, high.v);
        const surface = low.radius === high.radius
          ? add(`CYLINDRICAL_SURFACE('',${placement([x!, y!, low.z])},${low.radius})`)
          : add(`CONICAL_SURFACE('',${placement([x!, y!, low.z])},${low.radius},${Math.atan((high.radius - low.radius) / (high.z - low.z))})`);
        const backSeam = low.backEdge ? line(low.back, high.back) : seam;
        face([bound(reversed([[low.edge, true], [backSeam, true], [high.edge, false], [seam, false]]))], surface, false);
        if (low.backEdge && high.backEdge) face([bound(reversed([[low.backEdge, true], [seam, true], [high.backEdge, false], [backSeam, false]]))], surface, false);
      });
    }
  }
  face(lowBounds, plane([0, 0, 0], [0, 0, -1]));
  face(highBounds, plane([0, 0, thickness], [0, 0, 1]));
  const shell = add(`CLOSED_SHELL('',(${faces.join(",")}))`);
  add(`MANIFOLD_SOLID_BREP('',${shell})`);
  add("(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))");
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${entities.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
