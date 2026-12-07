import { readStoredFilePrefix } from "@/lib/stored-file";
import type { JobFileRecord } from "./types";

export type CadUnits = "inch" | "millimeter";

export function parseStepUnits(text: string): CadUnits | null {
  const mm = /SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/i.test(text);
  const inch = /CONVERSION_BASED_UNIT\s*\(\s*'INCH'\s*,/i.test(text);
  return inch ? "inch" : mm ? "millimeter" : null;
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
