// An assembly keeps every BOM row whose part is in Trash, shown as "Deleted part" with Restore and no
// price. The BOM itself renders in the assembly detail (#1095); it maps its rows through this helper.

export type BomPartRef = { jobId: string | null };
export type BomRowState<T> = T & {
  /** The part is in Trash: show "Deleted part", offer Restore, and leave the row out of prices and totals. */
  isDeleted: boolean;
};

export function markDeletedBomParts<T extends BomPartRef>(
  rows: readonly T[],
  trashedJobIds: ReadonlySet<string>,
): BomRowState<T>[] {
  return rows.map((row) => ({ ...row, isDeleted: row.jobId !== null && trashedJobIds.has(row.jobId) }));
}

/** Sums only rows whose part is not in Trash; a deleted part has no price in the assembly. */
export function sumLiveBomPrices<T extends BomPartRef & { isDeleted: boolean }>(
  rows: readonly T[],
  priceOf: (row: T) => number | null,
): number | null {
  let total = 0;
  let priced = false;
  for (const row of rows) {
    if (row.isDeleted) continue;
    const price = priceOf(row);
    if (price === null) continue;
    total += price;
    priced = true;
  }
  return priced ? total : null;
}
