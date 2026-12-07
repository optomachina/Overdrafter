import { readStoredFilePrefix } from "@/lib/stored-file";
import type { JobFileRecord } from "./types";

export type CadUnits = "inch" | "millimeter";

const MM_UNIT = /SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/i;
const INCH_UNIT = /CONVERSION_BASED_UNIT\s*\(\s*'INCH'\s*,/i;

function lengthUnitOf(body: string): CadUnits | null {
  if (!/LENGTH_UNIT/i.test(body)) return null;
  if (INCH_UNIT.test(body)) return "inch";
  return MM_UNIT.test(body) ? "millimeter" : null;
}

// An inch file also declares millimeter SI_UNIT as the base of its inch conversion, so both
// patterns can legitimately appear. Resolve the length unit the geometric context assigns;
// without a context, only a single declared unit is trusted.
export function parseStepUnits(text: string): CadUnits | null {
  const entities = new Map<string, string>();
  for (const match of text.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) entities.set(match[1], match[2]);
  const assigned = new Set<CadUnits>();
  for (const body of entities.values()) {
    const list = /GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/i.exec(body)?.[1];
    if (!list) continue;
    for (const ref of list.matchAll(/#(\d+)/g)) {
      const unit = lengthUnitOf(entities.get(ref[1]) ?? "");
      if (unit) assigned.add(unit);
    }
  }
  if (assigned.size === 1) return [...assigned][0];
  if (assigned.size > 1) return null;
  const mm = MM_UNIT.test(text);
  const inch = INCH_UNIT.test(text);
  return mm === inch ? null : inch ? "inch" : "millimeter";
}

// Native conversion does not report units: its completion contract, converter script and
// persisted conversion record would all need a units field before a hint can be supplied.
export async function detectCadUnits(file: JobFileRecord | null, cadUnits?: CadUnits | null): Promise<CadUnits | null> {
  if (cadUnits) return cadUnits;
  if (!file || !/\.st(?:ep|p)$/i.test(file.original_name)) return null;
  try {
    return parseStepUnits(new TextDecoder().decode(await readStoredFilePrefix(file, 256 * 1024)));
  } catch {
    return null;
  }
}
