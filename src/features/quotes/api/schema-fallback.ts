/** True only for errors indicating an unavailable database object or schema-cache entry. */
export function isMissingSchemaObjectError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === "string" && ["PGRST204", "PGRST202", "PGRST205", "42703", "42883", "42P01"].includes(code)) return true;
  if (code != null || typeof message !== "string") return false;
  return /^(?:column|function|relation) .+ does not exist$/i.test(message)
    || /^Could not find (?:the )?(?:column|function|table) .+ in the schema cache$/i.test(message)
    || /^Could not find the '.+' column of '.+' in the schema cache$/i.test(message);
}

/** Retry only when the first operation reports a missing schema object. */
export async function withSchemaFallback<T>(primary: () => PromiseLike<T>, fallback: () => PromiseLike<T>): Promise<T> {
  try {
    return await primary();
  } catch (error) {
    if (!isMissingSchemaObjectError(error)) throw error;
    return await fallback();
  }
}
