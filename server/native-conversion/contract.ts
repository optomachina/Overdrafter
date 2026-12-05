export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const workerPattern = /^[A-Za-z0-9._-]{1,100}$/;
export const safeStepName = /^[A-Za-z0-9._-]+\.step$/i;

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function validWorker(value: unknown): value is string {
  return typeof value === "string" && workerPattern.test(value);
}
export function validId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}
/** A bare SOLIDWORKS file name as stored in an assembly reference: no path, no "..", .sldprt or .sldasm. */
export function referenceName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 255 && /\.(sldprt|sldasm)$/i.test(value)
    && !/[/\\]/.test(value) && !value.includes("..") && ![...value].some(char => char < " ");
}
/** Optional resolve field: for names in the request, the bare names (1–20 each) of the job-folder files that reference them. */
export function referencedByMap(value: unknown, names: string[]): value is Record<string, string[]> {
  return record(value) && Object.entries(value).every(([name, files]) => names.includes(name) && Array.isArray(files)
    && files.length >= 1 && files.length <= 20 && files.every(referenceName));
}
export const dropReasons = ["suppressed", "excluded", "failed_load"] as const;
export type DroppedReference = { name: string; reason: (typeof dropReasons)[number]; instances: number };
/** C0 and C1 control characters and DEL, which the database rejects as [[:cntrl:]]. */
function hasControl(value: string): boolean {
  return [...value].some(char => char < " " || (char >= "\u007f" && char <= "\u009f"));
}
/** Optional complete field: the configuration SOLIDWORKS exported (null when unknown). */
export function exportedConfiguration(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || (typeof value === "string" && value.length >= 1 && value.length <= 255 && !hasControl(value));
}
/** Optional complete field: referenced files present in the job folder that contributed no geometry to the STEP. */
export function droppedReferences(value: unknown): value is DroppedReference[] | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 500 && value.every(item => record(item)
    && referenceName(item.name) && !hasControl(item.name) && dropReasons.includes(item.reason as DroppedReference["reason"])
    && typeof item.instances === "number" && Number.isInteger(item.instances) && item.instances >= 1 && item.instances <= 100_000));
}
/** Resolution key: the full file name, case-insensitive (so .SLDPRT matches .sldprt). */
export function referenceKey(name: string): string {
  return name.toLowerCase();
}
export function stepPath(id: string, value: unknown): value is string {
  if (typeof value !== "string") return false;
  const prefix = `derived/${id}/`;
  const name = value.slice(prefix.length);
  return value.startsWith(prefix) && safeStepName.test(name) && name !== ".step" && !name.startsWith(".");
}
/** Unique per claim (`tag`), so a retry never collides with an object an earlier attempt already uploaded. */
export function stepFileName(source: string, tag: string): string {
  const stem = source.replace(/\.(sldprt|sldasm)$/i, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120).replace(/^\.+/, "");
  return `${stem || "converted"}-${tag}.step`;
}
