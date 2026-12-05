import { useContext, useEffect, useState } from "react";
import { requestCadPackageImport, resolveUploadedCadPackage } from "@/features/quotes/api/cad-imports-api";
import { useNavigate } from "react-router-dom";
import { QueryClientContext } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import {
  clearUploadBatch,
  completeImportRetry,
  formatUploadBatchMessage,
  useUploadBatchSnapshot,
} from "@/features/quotes/upload-batch-store";

/**
 * The batch lives in a module store, so this strip survives a route change
 * that unmounts the page which started the upload.
 */
export function UploadBatchOutcome() {
  const snapshot = useUploadBatchSnapshot();
  const navigate = useNavigate();
  // Rendered app-wide (DiagnosticsBootstrap), sometimes outside a QueryClientProvider: refresh the
  // import cards when a client exists, and never require one.
  const queryClient = useContext(QueryClientContext);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const batchRunning = snapshot?.phase === "running";

  useEffect(() => {
    if (!batchRunning) {
      return;
    }
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [batchRunning]);

  if (!snapshot) {
    return null;
  }

  const projectId = snapshot.result.projectId;
  const canAdd =
    snapshot.phase === "complete" && snapshot.result.failed.some((failure) => !failure.retryImport) && Boolean(projectId);

  return (
    <div
      role="status"
      aria-label="Upload result"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card px-4 py-3 text-[13px] leading-relaxed text-foreground md:px-6"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 font-mono text-[12px]">{formatUploadBatchMessage(snapshot)}</p>
        {canAdd && projectId ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              navigate(withLocalFixtureContext(`/projects/${projectId}?addParts=1`));
            }}
          >
            Add them to this project
          </Button>
        ) : null}
        {snapshot.phase === "complete" ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => clearUploadBatch()}>
            Dismiss
          </Button>
        ) : null}
      </div>
      {snapshot.phase === "complete" ? snapshot.result.failed.map((failure) => failure.retryImport ? (
        <div key={"jobId" in failure.retryImport ? failure.retryImport.jobId : failure.retryImport.jobFileId} className="mt-2 flex items-center gap-3">
          <span>{failure.fileNames.join(", ")} upload or import could not be confirmed.</span>
          <Button type="button" size="sm" variant="outline" disabled={retrying !== null} onClick={async () => {
            const retry = failure.retryImport;
            if (!retry || retrying !== null) return;
            const retryKey = "jobId" in retry ? retry.jobId : retry.jobFileId;
            setRetrying(retryKey);
            setRetryError(null);
            try {
              const fileId = "jobId" in retry ? await resolveUploadedCadPackage(retry.jobId, retry.contentSha256, retry.fileName) : retry.jobFileId;
              await requestCadPackageImport(fileId, retry.kind);
              void queryClient?.invalidateQueries({ queryKey: ["job-cad-imports"] });
              completeImportRetry(snapshot, retry);
            } catch {
              setRetryError("The import could not be started. Please retry.");
            } finally {
              setRetrying(null);
            }
          }}>
            {retrying === ("jobId" in failure.retryImport ? failure.retryImport.jobId : failure.retryImport.jobFileId) ? "Retrying…" : "Retry import"}
          </Button>
        </div>
      ) : null) : null}
      {retryError ? <p role="alert">{retryError}</p> : null}
      {snapshot.result.warnings.length > 0 ? (
        <ul className="mt-2 space-y-1 text-muted-foreground">
          {snapshot.result.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
