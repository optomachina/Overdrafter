import type { BomLine } from "./rollup";
import { findPartNumber } from "./catalog";
export type PartClass = "make" | "buy" | "hardware";
export type Process = "sheet_metal" | "turned" | "milled" | "weldment";
const PLASTIC = /\b(hdpe|uhmw|nylon|delrin|acetal|pom|abs|polycarbonate|acrylic|pvc|ptfe)\b/i;
export function cylinderDimensions(dims: [number, number, number]): { d: number; length: number } | null {
  for (const [a, b, length] of [[dims[1], dims[2], dims[0]], [dims[0], dims[1], dims[2]]]) {
    if (a > 0 && Math.abs(a - b) / a <= 0.03) return { d: (a + b) / 2, length };
  }
  return null;
}
export function classifyLine(line: BomLine): { class: PartClass; reason: string; process: Process | null } {
  const catalog = findPartNumber(line.key) ?? findPartNumber(line.name);
  if (catalog) return { class: "hardware", reason: `Catalog part number ${catalog.partNumber}`, process: null };
  const hardware = /\b(screw|bolt|nut|washer|rivet|pin|dowel|bearing|caster|wheel|spring|standoff|insert|pem|clip|o-ring|oring|grommet|bushing|hinge|latch|magnet|knob|threaded\s+rod)\b/i.test(line.name);
  if (hardware && (!line.metrics || line.metrics.dims[0] <= 150)) return { class: "hardware", reason: "Hardware keyword", process: null };
  if (!hardware && /\b(placeholder|mockup|mock-up|battery|electronics|pcb|motor|cots|purchased|vendor)\b/i.test(line.name)) return { class: "buy", reason: "Purchased-part keyword", process: null };
  const m = line.metrics;
  if (m && m.area > 0 && m.volume > 0) {
    const t = 2 * m.volume / m.area, box = m.dims[0] * m.dims[1] * m.dims[2];
    // Cylinders first: a long thin rod also has a small volume-to-area thickness.
    const cylinder = cylinderDimensions(m.dims);
    // A square plate or bar also has two equal dims; a real cylinder holds at most ~pi/4 of its box.
    const fill = cylinder ? m.volume / (Math.PI / 4 * cylinder.d ** 2 * cylinder.length) : 0;
    if (cylinder && fill >= 0.6 && fill <= 1.05) return { class: "make", reason: "Cylindrical geometry", process: "turned" };
    if (/\b(weldment|welded|ts\s?\d)/i.test(line.name)) return { class: "make", reason: "Weldment in the name", process: "weldment" };
    if (!PLASTIC.test(line.name) && t <= 6 && m.dims[1] >= 20 * t && (m.dims[2] <= 3 * t + 1 || (box > 0 && m.volume / box < 0.15))) return { class: "make", reason: "Thin geometry", process: "sheet_metal" };
  }
  return { class: "make", reason: hardware ? "Hardware-named part exceeds 150 mm" : "Manufactured part", process: "milled" };
}
