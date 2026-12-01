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
