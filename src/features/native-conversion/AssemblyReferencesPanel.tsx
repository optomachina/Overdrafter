import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { createJobsFromUploadFiles } from "@/features/quotes/api/uploads-api";
import { useClientJobFilePicker } from "@/features/quotes/use-client-job-file-picker";
import { cn } from "@/lib/utils";
import { requestNativeReconversion } from "./reconvert-api";
import {
  isConversionInProgress,
  referenceKey,
  shouldShowReferenceReport,
  type AssemblyReferenceReport,
  type ConversionStatus,
  type DroppedReportEntry,
  type ReferenceReportEntry,
  type ReferenceTier,
} from "./reference-report";
import { nativeConversionQueryKey } from "./use-native-conversion";

/**
 * What the part page knows about the signed-in user. Reconvert needs edit rights on the part (user_can_edit_job);
 * uploads also need user_can_edit_project on one of the part's projects, which projectId names.
 */
export type AssemblyReferenceActions = Readonly<{
  canEdit: boolean;
  /** A project the database permits the user to edit; null when there is none. */
  projectId: string | null;
  /** Whether the part is in any project, so a viewer-only member gets the right explanation. */
  inProject: boolean;
  isSignedIn: boolean;
  isVerifiedAuth: boolean;
  organizationId?: string;
  userId?: string;
  onRequireAuth?: () => void;
  onUploaded?: () => Promise<void>;
}>;

type Props = Readonly<{
  sourceJobFileId: string;
  status: ConversionStatus | null;
  report: AssemblyReferenceReport;
  /** The configuration SOLIDWORKS exported, when the runner reported it. */
  exportedConfiguration?: string | null;
  actions?: AssemblyReferenceActions;
  className?: string;
}>;

const NATIVE_ACCEPT = ".sldprt,.sldasm";
const NO_PROJECT_HINT = "Add this part to a project first. Uploaded files land in the assembly's project, where the converter looks for them.";
const VIEWER_HINT = "Only an owner or editor of this part's project can upload files into it, where the converter looks for them.";
const tierLabel: Record<ReferenceTier, string> = { project: "this project", owner: "your other project" };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const partPath = (jobId: string) => `/parts/${jobId}`;
const linkClass = "break-all underline underline-offset-2 hover:text-foreground";
const DROPPED_HINT = "Change the configuration or unsuppress these parts in SOLIDWORKS, save, then upload the assembly again.";

function dropReasonText(entry: DroppedReportEntry, configuration: string | null) {
  if (entry.reason === "excluded") return "envelope, not exported";
  if (entry.reason === "failed_load") return "SOLIDWORKS couldn't load it";
  return configuration ? `suppressed in configuration ${configuration}` : "suppressed in the saved configuration";
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function ReferencedBy({ entry }: Readonly<{ entry: ReferenceReportEntry }>) {
  if (!entry.referencedBy?.length) return null;
  return <span className="block text-xs text-muted-foreground">referenced by {entry.referencedBy.join(", ")}</span>;
}

function MissingItem({ entry }: Readonly<{ entry: ReferenceReportEntry }>) {
  return (
    <li className="min-w-0">
      <span className="block break-all font-medium text-foreground">{entry.name}</span>
      <ReferencedBy entry={entry} />
      {entry.notLoaded ? (
        <span className="block text-xs text-muted-foreground">
          Found in{" "}
          {entry.jobId ? <Link className={linkClass} to={partPath(entry.jobId)}>{entry.tier ? tierLabel[entry.tier] : "your files"}</Link> : entry.tier ? tierLabel[entry.tier] : "your files"}
          , but SOLIDWORKS couldn't load it.
        </span>
      ) : null}
    </li>
  );
}

function AmbiguousItem({ entry }: Readonly<{ entry: ReferenceReportEntry }>) {
  return (
    <li className="min-w-0">
      <p className="break-words font-medium">
        More than one file named <span className="break-all">{entry.name}</span> in your projects — not used
      </p>
      <ReferencedBy entry={entry} />
      {entry.candidates.length > 0 ? (
        <ul className="mt-1 space-y-0.5 text-xs">
          {entry.candidates.map((candidate, index) => {
            const added = formatDate(candidate.createdAt);
            // Owner-tier candidates carry no ids, so they are listed without a link.
            return (
              <li key={candidate.jobFileId ?? `${candidate.createdAt}-${index}`} className="min-w-0">
                {candidate.jobId ? <Link className={linkClass} to={partPath(candidate.jobId)}>{candidate.fileName}</Link> : <span className="break-all">{candidate.fileName}</span>}
                {added ? <span className="text-muted-foreground"> · added {added}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function FoundList({ entries }: Readonly<{ entries: ReferenceReportEntry[] }>) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (entries.length === 0) return null;
  return (
    <div>
      <Button type="button" variant="ghost" size="sm" className="h-auto px-0 py-1 text-xs" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((value) => !value)}>
        {open ? "Hide" : "Show"} found files ({entries.length})
      </Button>
      {open ? (
        <ul id={listId} className="mt-1 space-y-1">
          {entries.map((entry) => (
            <li key={entry.name} className="min-w-0">
              {entry.jobId ? <Link className={linkClass} to={partPath(entry.jobId)}>{entry.name}</Link> : <span className="break-all">{entry.name}</span>}
              {entry.tier ? <span className="text-xs text-muted-foreground"> · {tierLabel[entry.tier]}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function DroppedItem({ entry, configuration }: Readonly<{ entry: DroppedReportEntry; configuration: string | null }>) {
  return (
    <li className="min-w-0">
      {entry.jobId
        ? <Link className={cn(linkClass, "font-medium text-foreground")} to={partPath(entry.jobId)}>{entry.name}</Link>
        : <span className="block break-all font-medium text-foreground">{entry.name}</span>}
      <span className="block text-xs text-muted-foreground">{dropReasonText(entry, configuration)}</span>
    </li>
  );
}

type UploadSummary = { uploaded: number; failed: number; unlisted: string[] };

function ReferenceActions({ actions, sourceJobFileId, status, report }: Readonly<{
  actions: AssemblyReferenceActions;
  sourceJobFileId: string;
  status: ConversionStatus | null;
  report: AssemblyReferenceReport;
}>) {
  const queryClient = useQueryClient();
  const hintId = useId();
  const uploadHint = actions.inProject ? VIEWER_HINT : NO_PROJECT_HINT;
  const [upload, setUpload] = useState<UploadSummary | null>(null);
  const [reconvert, setReconvert] = useState<"idle" | "pending" | "queued" | "unavailable" | "cooldown">("idle");
  const expected = useMemo(
    () => new Set([...report.missing, ...report.ambiguous].map((entry) => referenceKey(entry.name))),
    [report],
  );
  const picker = useClientJobFilePicker({
    isSignedIn: actions.isSignedIn,
    isVerifiedAuth: actions.isVerifiedAuth,
    organizationId: actions.organizationId,
    userId: actions.userId,
    onRequireAuth: actions.onRequireAuth,
    onFilesSelected: async (files) => {
      if (!actions.projectId) throw new Error(uploadHint);
      const native = files.filter((file) => /\.(sldprt|sldasm)$/i.test(file.name));
      if (native.length === 0) throw new Error("Only .sldprt and .sldasm files can be uploaded here.");
      const result = await createJobsFromUploadFiles({ files: native, projectId: actions.projectId });
      await actions.onUploaded?.();
      setUpload({
        uploaded: result.jobIds.length,
        failed: result.failed.length,
        unlisted: native.map((file) => file.name).filter((name) => !expected.has(referenceKey(name))),
      });
      setReconvert("idle");
    },
  });

  const finished = status === "succeeded" || status === "failed";
  const unresolved = report.missing.length + report.ambiguous.length > 0;
  const runReconvert = async () => {
    setReconvert("pending");
    try {
      const outcome = await requestNativeReconversion(sourceJobFileId);
      setReconvert(outcome === "unavailable" ? "unavailable" : outcome === "succeeded" || outcome === "failed" ? "cooldown" : "queued");
      if (outcome !== "unavailable") await queryClient.invalidateQueries({ queryKey: nativeConversionQueryKey(sourceJobFileId) });
    } catch (error) {
      console.error("Failed to requeue native conversion", error);
      setReconvert("idle");
      toast.error("Couldn't start the reconversion. Try again.");
    }
  };

  const messages: string[] = [];
  if (upload) {
    messages.push(`Uploaded ${plural(upload.uploaded, "file")}.`);
    if (upload.failed) messages.push(`${plural(upload.failed, "file")} didn't upload.`);
    if (status === "queued" && reconvert !== "queued") messages.push("The converter will use them when it starts this assembly.");
    if (status === "claimed") messages.push("The converter is running now. Reconvert when it finishes to use the new files.");
  }
  if (reconvert === "queued" && isConversionInProgress(status)) messages.push("Reconversion queued. This list updates when it finishes.");
  if (reconvert === "cooldown") messages.push("Please wait two minutes after the last conversion before trying again.");
  if (reconvert === "unavailable") messages.push("Reconvert isn't available yet.");

  const uploadButton = (
    <Button type="button" variant="outline" size="sm" disabled={!actions.projectId} onClick={() => void picker.openFilePicker()} aria-describedby={actions.projectId ? undefined : hintId}>
      Upload missing files
    </Button>
  );
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <input ref={picker.inputRef} type="file" multiple hidden accept={NATIVE_ACCEPT} onChange={(event) => void picker.handleFileInputChange(event)} data-testid="assembly-reference-file-input" />
      <div className="flex flex-wrap gap-2">
        {actions.projectId ? uploadButton : (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A disabled button gets no pointer or focus events, so the wrapper carries the tooltip. */}
                <span tabIndex={0} className="inline-flex rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">{uploadButton}</span>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">{uploadHint}</TooltipContent>
            </Tooltip>
            <span id={hintId} className="sr-only">{uploadHint}</span>
          </TooltipProvider>
        )}
        {finished && (upload || unresolved) ? (
          <Button type="button" size="sm" disabled={reconvert === "pending"} onClick={() => void runReconvert()}>
            Reconvert assembly
          </Button>
        ) : null}
      </div>
      {upload?.unlisted.length ? (
        <p className="break-words text-xs text-muted-foreground">
          Not in the missing list, uploaded anyway: {upload.unlisted.join(", ")}
        </p>
      ) : null}
      {messages.length > 0 ? <p role="status" className="text-xs text-muted-foreground">{messages.join(" ")}</p> : null}
    </div>
  );
}

/**
 * Which files a native SOLIDWORKS assembly references and whether the converter found them. Never renders an
 * alert role: it is advisory, and Playwright journeys assert that a page has no alert.
 */
export function AssemblyReferencesPanel({ sourceJobFileId, status, report, exportedConfiguration = null, actions, className }: Props) {
  const headingId = useId();
  if (!shouldShowReferenceReport(status, report)) return null;
  const inProgress = isConversionInProgress(status);
  if (report.needed === 0) {
    return (
      <section aria-label="Assembly references" className={cn("rounded-[12px] border border-border bg-background p-3 text-sm", className)}>
        <p role="status" className="text-muted-foreground">Checking references…</p>
      </section>
    );
  }
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0 space-y-3 rounded-[12px] border border-border bg-background p-3 text-sm", className)}>
      <div>
        <h3 id={headingId} className="font-medium text-foreground">
          {report.needed === 1 ? "This assembly needs 1 file" : `This assembly needs these ${report.needed} files`}
        </h3>
        <p role="status" className="font-mono text-xs text-muted-foreground">
          {report.found.length} found · {report.missing.length} missing · {report.ambiguous.length} not sure
          {report.dropped.length > 0 ? ` · ${report.dropped.length} not in 3D view` : null}
        </p>
        {exportedConfiguration ? <p className="break-words text-xs text-muted-foreground">Configuration: {exportedConfiguration}</p> : null}
        {inProgress ? <p className="text-xs text-muted-foreground">Still converting. This list can change.</p> : null}
      </div>
      {report.missing.length > 0 ? (
        <div>
          <h4 className="text-xs uppercase tracking-[0.14em] text-muted-foreground">Missing</h4>
          <ul className="mt-1 space-y-1.5">{report.missing.map((entry) => <MissingItem key={entry.name} entry={entry} />)}</ul>
        </div>
      ) : null}
      {report.ambiguous.length > 0 ? (
        <div className="rounded-[8px] border border-amber-600/40 bg-amber-500/10 p-2 text-amber-950 dark:text-amber-100">
          <h4 className="font-mono text-xs uppercase tracking-[0.14em]">Not sure</h4>
          <ul className="mt-1 space-y-2">{report.ambiguous.map((entry) => <AmbiguousItem key={entry.name} entry={entry} />)}</ul>
          <p className="mt-2 text-xs">
            The converter skips a file when your projects hold different files with that name. Remove or rename the
            duplicates, or upload the right file into this assembly's project.
          </p>
        </div>
      ) : null}
      {report.dropped.length > 0 ? (
        <div>
          <h4 className="text-xs uppercase tracking-[0.14em] text-muted-foreground">Not in the 3D view</h4>
          <ul className="mt-1 space-y-1.5">
            {report.dropped.map((entry) => <DroppedItem key={entry.name} entry={entry} configuration={exportedConfiguration} />)}
          </ul>
          <p className="mt-1 text-xs text-muted-foreground">{DROPPED_HINT}</p>
        </div>
      ) : null}
      <FoundList entries={report.found} />
      {actions?.canEdit ? <ReferenceActions actions={actions} sourceJobFileId={sourceJobFileId} status={status} report={report} /> : null}
    </section>
  );
}
