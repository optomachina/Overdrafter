import { readStoredFilePrefix, readStoredFileTail } from "@/lib/stored-file";
import type { JobFileRecord } from "./types";

export type CadUnits = "inch" | "millimeter";

const UNIT_WINDOW_BYTES = 256 * 1024;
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
// `partial` marks text that does not cover the whole file: without a resolvable context the
// stray-pattern fallback could pick the wrong unit, so the user must choose.
export function parseStepUnits(text: string, options: { partial?: boolean } = {}): CadUnits | null {
  const entities = new Map<string, string>();
  for (const match of text.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) entities.set(match[1], match[2]);
  const assigned = new Set<CadUnits>();
  let hasContext = false;
  for (const body of entities.values()) {
    const list = /GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/i.exec(body)?.[1];
    if (!list) continue;
    hasContext = true;
    for (const ref of list.matchAll(/#(\d+)/g)) {
      const unit = lengthUnitOf(entities.get(ref[1]) ?? "");
      if (unit) assigned.add(unit);
    }
  }
  if (assigned.size === 1) return [...assigned][0];
  // A context that assigns a length unit we do not recognize (e.g. FOOT on an SI millimeter
  // base) must not fall back to the stray base-unit pattern.
  if (assigned.size > 1 || options.partial || hasContext) return null;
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
    // Many exporters write unit entities near the end, so read the head and the tail.
    const head = await readStoredFilePrefix(file, UNIT_WINDOW_BYTES);
    if (head.length < UNIT_WINDOW_BYTES) return parseStepUnits(new TextDecoder().decode(head));
    const tail = await readStoredFileTail(file, UNIT_WINDOW_BYTES);
    const decoder = new TextDecoder();
    return parseStepUnits(`${decoder.decode(head)}\n${tail ? decoder.decode(tail) : ""}`, { partial: true });
  } catch {
    return null;
  }
}
