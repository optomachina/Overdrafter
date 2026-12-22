import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { confirmQuoteSelection, packageReceiptKey, projectReceiptsKey, publishedReceiptKey, supersedePendingReceipt } from "./use-quote-selection-queue";
import { workspaceQueryKeys } from "./workspace-navigation";

it.each([
  { route: "part review", key: ["part-review", "job", "buyer"] },
  { route: "project review", key: ["project-review-workspace", ["other", "job"], "buyer"] },
  { route: "published package", key: ["client-package", "package", "buyer"] },
  { route: "part", key: workspaceQueryKeys.partDetail("job", "buyer") },
  { route: "project", key: workspaceQueryKeys.projectJobs("project", "buyer") },
  { route: "workspace", key: workspaceQueryKeys.clientQuoteWorkspace(["job", "other"], "buyer") },
])("replaces the outstanding first $route read after a selection on another screen", async ({ key }) => {
  const client = new QueryClient();
  let release!: (value: string) => void;
  const before = new Promise<string>((resolve) => { release = resolve; });
  const request = vi.fn().mockReturnValueOnce(before).mockResolvedValue("new");
  const observer = new QueryObserver(client, { queryKey: key, queryFn: request });
  const unsubscribe = observer.subscribe(() => {});
  const other = workspaceQueryKeys.partDetail("job", "different-buyer");
  const prefetch = client.prefetchQuery({ queryKey: other, queryFn: () => before });
  try {
    expect(request).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(key)).toBeUndefined();
    const confirmation = confirmQuoteSelection(client, "buyer", "job");
    release("old");
    await Promise.all([confirmation, prefetch]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(key)).toBe("new");
    expect(client.getQueryData(other)).toBe("old");
  } finally {
    release("old");
    unsubscribe();
    client.clear();
  }
});

it("clears the old review if confirmation fails and preserves unrelated jobs and buyers", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["part-review", "job", "buyer"];
  const others = [
    ["client-package", "package", "another-buyer"],
    ["project-review-workspace", ["other"], "buyer"],
    ["part-review", "another-job", "buyer"],
  ];
  for (const entry of [key, ...others]) client.setQueryData(entry, "old");
  const observer = new QueryObserver(client, {
    queryKey: key, staleTime: Infinity, queryFn: async () => { throw new Error("offline"); },
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await confirmQuoteSelection(client, "buyer", "job");
    expect(client.getQueryData(key)).toBeUndefined();
    expect(client.getQueryState(key)?.status).toBe("error");
    for (const other of others) expect(client.getQueryData(other)).toBe("old");
  } finally {
    unsubscribe();
    client.clear();
  }
});

it("only supersedes an outstanding receipt for this job and buyer", () => {
  const client = new QueryClient();
  const key = publishedReceiptKey("buyer", "job");
  const previous = { id: "one", package_id: "package", option_id: "choice" };
  const replacement = { ...previous, id: "two", option_id: "other" };
  supersedePendingReceipt(client, "buyer", "job", previous);
  expect(client.getQueryData(key)).toBeUndefined();
  const projectKey = projectReceiptsKey("buyer");
  expect(client.getQueryData(projectKey)).toBeUndefined();
  client.setQueryData(projectKey, { job: previous });
  const packageKey = packageReceiptKey("buyer", "package");
  expect(client.getQueryData(packageKey)).toBeUndefined();
  const note = { ...previous, jobId: "job", note: "Old note" };
  client.setQueryData(packageKey, note);
  client.setQueryData(key, previous);
  supersedePendingReceipt(client, "other", "job", replacement);
  supersedePendingReceipt(client, "buyer", "other", replacement);
  supersedePendingReceipt(client, "buyer", "job", { ...replacement, package_id: "earlier" });
  expect(client.getQueryData(key)).toEqual(previous);
  expect(client.getQueryData(projectKey)).toEqual({ job: previous });
  expect(client.getQueryData(packageKey)).toEqual(note);
  supersedePendingReceipt(client, "buyer", "job", replacement);
  expect(client.getQueryData(key)).toEqual(replacement);
  expect(client.getQueryData(projectKey)).toEqual({ job: replacement });
  expect(client.getQueryData(packageKey)).toEqual({ ...replacement, jobId: "job", note: "" });
  client.clear();
});

it("retains an acknowledged choice until the buyer first visits Review", () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 300_000 } } });
  try {
    const receipt = { id: "saved", package_id: "package", option_id: "choice" };
    supersedePendingReceipt(client, "buyer", "job", receipt);
    vi.advanceTimersByTime(600_000);
    expect(client.getQueryData(["review-receipts", "buyer"])).toEqual({ job: { package: receipt } });
  } finally {
    client.clear();
    vi.useRealTimers();
  }
});
