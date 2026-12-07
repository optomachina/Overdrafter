import { useContext, useEffect, useRef, useState } from "react";
import {
  CadPackageNotStoredError,
  retryCadPackageImport,
  type CadPackageImportRetry,
} from "@/features/quotes/api/uploads-api";
import { ExportControlUploadBlockedError } from "@/features/quotes/export-control";
import { useNavigate } from "react-router-dom";
import { QueryClientContext } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ImportStepper } from "@/components/quotes/CadImportProgressCard";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import {
  clearUploadBatch,
  completeImportRetry,
  formatUploadBatchMessage,
  useUploadBatchSnapshot,
} from "@/features/quotes/upload-batch-store";

function retryKey(retry: CadPackageImportRetry): string {
  return "jobId" in retry ? retry.jobId : retry.jobFileId;
}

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
  // Retries whose lookup found no stored file: the next click uploads the retained file again.
  const [notStored, setNotStored] = useState<ReadonlySet<string>>(() => new Set());
  const batchRunning = snapshot?.phase === "running";
  const jobIds = snapshot?.result.jobIds;
  // A job enters jobIds once its files are stored and its package import was requested. Its import
  // card may already be open with an empty read, so refresh it once per job.
  const refreshedJobs = useRef(new Set<string>());

  useEffect(() => {
    if (!jobIds) {
      refreshedJobs.current.clear();
      return;
    }
    for (const jobId of jobIds) {
      if (refreshedJobs.current.has(jobId)) continue;
      refreshedJobs.current.add(jobId);
      void queryClient?.invalidateQueries({ queryKey: ["job-cad-imports", jobId] });
    }
  }, [jobIds, queryClient]);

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

  const runRetry = async (retry: CadPackageImportRetry, reupload: boolean): Promise<void> => {
    if (retrying !== null) return;
    const key = retryKey(retry);
    setRetrying(key);
    setRetryError(null);
    try {
      await retryCadPackageImport(retry, { reupload });
      void queryClient?.invalidateQueries({ queryKey: ["job-cad-imports"] });
      completeImportRetry(snapshot, retry);
    } catch (error) {
      if (error instanceof CadPackageNotStoredError) {
        setNotStored((current) => new Set(current).add(key));
      } else {
        // An export-control stop on the re-upload says why; anything else is retryable.
        setRetryError(error instanceof ExportControlUploadBlockedError
          ? error.message
          : "The import could not be started. Please retry.");
      }
    } finally {
      setRetrying(null);
    }
  };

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
        {snapshot.phase === "running" ? (
          // OVD-1227: uploading is step 1 of the import steps; each part's import card carries on from step 2.
          <div className="min-w-0 flex-1 md:max-w-xl">
            <ImportStepper
              label="Upload progress"
              fileName={formatUploadBatchMessage(snapshot)}
              step={{
                index: 0,
                percent: Math.round((snapshot.finishedGroups / Math.max(snapshot.totalGroups, 1)) * 25),
              }}
            />
          </div>
        ) : (
          <p className="min-w-0 flex-1 font-mono text-[12px]">{formatUploadBatchMessage(snapshot)}</p>
        )}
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
      {snapshot.phase === "complete" ? snapshot.result.failed.map((failure) => {
        const retry = failure.retryImport;
        if (!retry) return null;
        const key = retryKey(retry);
        const reupload = notStored.has(key);
        return (
          <div key={key} className="mt-2 flex items-center gap-3">
            <span>
              {reupload
                ? `${failure.fileNames.join(", ")} was not stored, so it could not be imported. Upload it again into the same part to finish.`
                : `${failure.fileNames.join(", ")} upload or import could not be confirmed.`}
            </span>
            <Button type="button" size="sm" variant="outline" disabled={retrying !== null} onClick={() => {
              void runRetry(retry, reupload);
            }}>
              {retrying === key ? "Retrying…" : reupload ? "Upload again" : "Retry import"}
            </Button>
          </div>
        );
      }) : null}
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
