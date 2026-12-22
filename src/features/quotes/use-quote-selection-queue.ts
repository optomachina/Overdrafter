import { UncertainQuoteSave } from "./api/shared/selection-outcome";
import { type QueryClient, skipToken, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateClientWorkspaceQueries } from "./use-client-workspace-data";
import type { ClientQuoteSelectionOption } from "./selection";
import { currentPackageId } from "./sourcing-result";
import type { ClientSelectionRecord, ClientQuoteWorkspaceItem, PartDetailAggregate } from "./types";

export type ExpectedReceipt = Pick<ClientSelectionRecord, "id" | "package_id" | "option_id">;

export const publishedReceiptKey = (scope: string, jobId: string) =>
  ["unverified-published-receipt", scope, jobId] as const;

// Project and Part load different snapshots. Verifying one must not release the other.
export type ProjectReceipts = Record<string, ExpectedReceipt>;
export const projectReceiptsKey = (scope: string) => ["unverified-project-receipts", scope] as const;

export function matchesReceipt(expected: ExpectedReceipt, detail: PartDetailAggregate | ClientQuoteWorkspaceItem | null | undefined) {
  const selection = detail?.publishedQuoteSelection;
  return selection?.id === expected.id &&
    selection.package_id === expected.package_id &&
    selection.option_id === expected.option_id &&
    currentPackageId(detail) === expected.package_id;
}

// The package can include an edited decision note and has its own read.
export type PackageReceipt = ExpectedReceipt & { jobId: string; note: string };
export const packageReceiptKey = (scope: string, packageId: string) =>
  ["unverified-package-receipt", scope, packageId] as const;

// Review reads use independent caches. Remember only acknowledged identities
// for this buyer's running session so browser Back cannot revive an older choice.
type ReviewReceipts = Record<string, Record<string, ExpectedReceipt>>;
const reviewReceiptsKey = (scope: string) => ["review-receipts", scope] as const;

export function useReviewReceiptMismatch(
  scope: string,
  jobIds: string[],
  rows: ClientQuoteWorkspaceItem[] | undefined,
) {
  const { data: receipts } = useQuery<ReviewReceipts>({
    queryKey: reviewReceiptsKey(scope), queryFn: skipToken, gcTime: Infinity,
  });
  if (!receipts) return false;
  const items = new Map(rows?.map((item) => [item.job.id, item]));
  return jobIds.some((jobId) => {
    const saved = receipts[jobId];
    if (!saved) return false;
    const item = items.get(jobId);
    // A note can be saved on a historical package. Ignore its receipt only
    // when this same job's read proves that a newer publication exists.
    return Object.values(saved).some((receipt) =>
      receipt.package_id === currentPackageId(item)
        ? !matchesReceipt(receipt, item)
        : !item?.previousPublishedQuotePackageIds?.includes(receipt.package_id),
    );
  });
}

// A successful replacement or note only supersedes a pending receipt
// for the same publication. An older package can still accept a note.
export function supersedePendingReceipt(
  client: QueryClient,
  scope: string,
  jobId: string,
  receipt: ExpectedReceipt,
) {
  // A first write may precede the Review query observer by more than five minutes.
  client.setQueryDefaults(["review-receipts"], { gcTime: Infinity });
  client.setQueryData<ReviewReceipts>(reviewReceiptsKey(scope), (current) => ({
    ...current,
    [jobId]: { ...current?.[jobId], [receipt.package_id]: receipt },
  }));
  client.setQueryData<ExpectedReceipt | null>(publishedReceiptKey(scope, jobId), (current) =>
    current?.package_id === receipt.package_id ? receipt : undefined,
  );
  client.setQueryData<ProjectReceipts>(projectReceiptsKey(scope), (current) =>
    current?.[jobId]?.package_id === receipt.package_id ? { ...current, [jobId]: receipt } : undefined,
  );
  client.setQueryData<PackageReceipt | null>(packageReceiptKey(scope, receipt.package_id), (current) =>
    current?.jobId === jobId ? { ...receipt, jobId, note: "" } : undefined,
  );
}

// Projects, Parts and Quotes share the same write order for a buyer and part.
// Keep the cache subscription broad so changing routes only needs a new render.
export function useQuoteSelectionQueue(accessScope: string, jobId: string | null | undefined) {
  const client = useQueryClient();
  const unknownKey = ["uncertain-quote-saves", accessScope] as const;
  const { data: unknown = [] } = useQuery<string[]>({
    queryKey: unknownKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  // Read the cache again when a queued write starts. Its original render
  // can predate an older request losing its response.
  const assertConfirmed = () => {
    if (jobId && client.getQueryData<string[]>(unknownKey)?.includes(jobId)) throw new UncertainQuoteSave();
  };
  const recordUncertainSave = (error: unknown) => {
    if (jobId && error instanceof UncertainQuoteSave) {
      client.setQueryData<string[]>(unknownKey, (ids = []) => ids.includes(jobId) ? ids : [...ids, jobId]);
    }
  };
  const selectionKey = ["quote-selection", accessScope, jobId] as const;
  const selectionScope = JSON.stringify(selectionKey);
  const selections = useMutationState({
    filters: { mutationKey: ["quote-selection"], status: "pending" },
    select: (mutation) => ({
      scope: mutation.options.scope?.id,
      key: (mutation.state.variables as ClientQuoteSelectionOption | null)?.key ?? null,
    }),
  });
  const latestByScope = new Map(selections.map((choice) => [choice.scope, choice]));
  const pendingSelection = latestByScope.get(selectionScope);
  const isSavingAny = (jobIds: readonly string[]) =>
    latestByScope.size > 0 && jobIds.some((id) =>
      latestByScope.has(JSON.stringify(["quote-selection", accessScope, id])),
    );
  return {
    selectionKey, selectionScope, pendingSelection, isSavingAny, assertConfirmed, recordUncertainSave,
    uncertainChoice: Boolean(jobId && unknown.includes(jobId)),
    hasUncertainChoice: (ids: readonly string[]) => unknown.some((id) => ids.includes(id)),
  };
}

// An offer may expire while it waits behind a slower write.
export function assertQuoteStillValid(option: ClientQuoteSelectionOption) {
  if (option.validUntil == null) return;
  const expiry = Date.parse(option.validUntil);
  if (!Number.isFinite(expiry) || expiry < Date.now()) {
    throw new Error("This quote has expired. Choose another quote.");
  }
}

// Invalidation alone reuses an outstanding first read when there is no cached
// data. It may have captured the old choice before the save, even on another
// route. Cancel those reads before requesting confirmation for this workspace.
export async function confirmQuoteSelection(
  client: QueryClient,
  accessScope: string,
  jobId: string,
  projectId?: string,
) {
  // A review opened through history must not reuse the old receipt if the
  // post-save read fails. Reset cancels first reads and drops any old data.
  const refreshReceipts = client.resetQueries({
    predicate: ({ queryKey: [kind, id, scope], state }) => {
      if (scope !== accessScope) return false;
      if (kind === "part-review") return id === jobId;
      if (kind === "project-review-workspace") return Array.isArray(id) && id.includes(jobId);
      if (kind !== "client-package") return false;
      // A first package read has no known job yet.
      const packageJob = (state.data as { job?: { id?: string } } | undefined)?.job?.id;
      return !packageJob || packageJob === jobId;
    },
  });
  await client.cancelQueries({
    predicate: ({ queryKey: [kind, id, scope], state }) => {
      if (state.fetchStatus === "idle") return false;
      if (kind === "client-quote-workspace") {
        return id === accessScope && Array.isArray(scope) && scope.includes(jobId);
      }
      // A project can be opening for the first time and its jobs are not yet known.
      return kind === "project-jobs" && scope === accessScope;
    },
  });
  await Promise.all([refreshReceipts, invalidateClientWorkspaceQueries(client, {
    jobId,
    projectId,
    selectionAccessScope: accessScope,
    clientQuoteWorkspaceJobIds: [jobId],
  })]);
}
