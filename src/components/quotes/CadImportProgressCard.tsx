import { useImportedPartInvalidation } from "@/features/quotes/imported-part-invalidation";
import { useQuery } from "@tanstack/react-query";
import { Boxes } from "lucide-react";
import { fetchJobCadImports, type CadImport } from "@/features/quotes/api/cad-imports-api";
import { cadPackageTooLargeMessage, isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { useUploadBatchSnapshot, type UploadBatchSnapshot } from "@/features/quotes/upload-batch-store";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";

const POLL_MS = 5_000;
/** No row yet: 3 s, doubling to 30 s, at most 20 reads (about 8 minutes). */
const EMPTY_POLL_FIRST_MS = 3_000;
const EMPTY_POLL_MAX_MS = 30_000;
const EMPTY_POLL_MAX_READS = 20;

/** DESIGN.md: state is a plain mono word, not a color. */
type CadImportCopy = { state: "QUEUE" | "RUN" | "OK" | "PART" | "FAIL"; title: string; detail: string };

const SOURCE_LABEL: Record<CadImport["sourceKind"], string> = {
  packgo_zip: "Pack and Go",
  step_assembly: "assembly STEP",
};

/** The worker's error text is internal; only these codes get their own line. */
function failureDetail(error: string | null): string {
  if (error === "no_solidworks_files") {
    return "The zip has no SOLIDWORKS parts or assemblies. Add .SLDPRT/.SLDASM files and upload it again.";
  }
  if (error?.startsWith("source_too_large")) {
    return cadPackageTooLargeMessage("The package");
  }
  if (error?.startsWith("export_control:")) {
    return "The package is held for export-control review.";
  }
  return "The import did not finish. Upload the package again to retry.";
}

export function getCadImportCopy(cadImport: CadImport): CadImportCopy {
  const source = SOURCE_LABEL[cadImport.sourceKind];
  const entries = cadImport.partsTotal === 1 ? "entry" : "entries";
  const checked = `Checked ${cadImport.partsDone} of ${cadImport.partsTotal} ${entries}.`;
  switch (cadImport.status) {
    case "queued":
      return { state: "QUEUE", title: `Importing ${source}`, detail: "Waiting to start." };
    case "running":
      return {
        state: "RUN",
        title: `Importing ${source}`,
        detail: cadImport.partsTotal > 0 ? checked : "Reading the package.",
      };
    case "succeeded":
      return { state: "OK", title: `${source} imported`, detail: `${cadImport.partsDone} ${cadImport.partsDone === 1 ? "entry" : "entries"} processed.` };
    case "partial":
      return {
        state: "PART",
        title: `${source} partly imported`,
        detail: "Check the package for missing, unreadable or duplicate files.",
      };
    case "failed":
      return { state: "FAIL", title: `${source} import failed`, detail: failureDetail(cadImport.error) };
  }
}

function isOpen(cadImport: CadImport | undefined): boolean {
  return cadImport?.status === "queued" || cadImport?.status === "running";
}

/** OVD-1227: the four steps an upload goes through, shown as one stepped bar. */
export const IMPORT_STEPS = ["Uploading", "Reading", "Building parts list", "Making 3D previews"] as const;

export type ImportStep = Readonly<{ index: number; percent: number }>;

/**
 * The step an open import is on, from the row's status and part counts. Uploading (step 0) is the upload strip's;
 * a row exists only once the file is stored. Closed imports have no step.
 */
export function getCadImportStep(cadImport: CadImport): ImportStep | null {
  if (cadImport.status === "queued" || (cadImport.status === "running" && cadImport.partsTotal <= 0)) {
    return { index: 1, percent: 25 };
  }
  if (cadImport.status !== "running") return null;
  if (cadImport.partsDone < cadImport.partsTotal) {
    return { index: 2, percent: Math.round(((2 + cadImport.partsDone / cadImport.partsTotal) / IMPORT_STEPS.length) * 100) };
  }
  return { index: 3, percent: 75 };
}

/** Four labelled segments, filled through the current step, with the step count and percentage. */
export function ImportStepper({ step, fileName, label = "Import progress" }: Readonly<{
  step: ImportStep;
  fileName?: string | null;
  label?: string;
}>) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 font-mono text-[11px]">
        <span className="min-w-0 truncate text-foreground" title={fileName ?? undefined}>{fileName ?? IMPORT_STEPS[step.index]}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {step.index + 1}/{IMPORT_STEPS.length} · {step.percent}%
        </span>
      </div>
      <progress className="sr-only" max={100} value={step.percent} aria-label={label} />
      <ol className="mt-1.5 grid grid-cols-4 gap-1" aria-label="Import steps">
        {IMPORT_STEPS.map((name, index) => (
          <li
            key={name}
            aria-current={index === step.index ? "step" : undefined}
            className={cn(
              "border-t-2 pt-1 font-mono text-[10px] uppercase leading-tight tracking-[0.06em]",
              index < step.index && "border-foreground text-muted-foreground",
              index === step.index && "border-paper-red text-foreground",
              index > step.index && "border-border text-muted-foreground/70",
            )}
          >
            {name}
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * A job opened while its package is still uploading has no `cad_imports` row until the upload
 * reaches `cad_import_request`. Keep looking only while an upload batch is running, or the
 * finished batch created this job.
 */
function mayGetImport(batch: UploadBatchSnapshot | null, jobId: string): boolean {
  return batch !== null && (batch.phase === "running" || batch.result.jobIds.includes(jobId));
}

function emptyPollInterval(reads: number): number | false {
  if (reads >= EMPTY_POLL_MAX_READS) return false;
  return Math.min(EMPTY_POLL_FIRST_MS * 2 ** Math.max(reads - 1, 0), EMPTY_POLL_MAX_MS);
}

type CadImportProgressCardProps = {
  jobId: string;
  /** The uploaded package's name, shown on the stepped bar. */
  fileName?: string | null;
  className?: string;
};

/**
 * OVD-1205 S5: status of the latest Pack and Go or assembly-STEP import of this part, read from
 * `cad_imports` (readable by anyone who can access the job). Shows nothing when the flag is off,
 * or the part has no import.
 */
export function CadImportProgressCard({ jobId, fileName, className }: CadImportProgressCardProps) {
  const enabled = isCadPackageImportEnabled() && Boolean(jobId);
  const awaitingImport = mayGetImport(useUploadBatchSnapshot(), jobId);
  const importsQuery = useQuery({
    queryKey: ["job-cad-imports", jobId],
    queryFn: () => fetchJobCadImports(jobId),
    enabled,
    retry: false,
    refetchInterval: (query) => {
      if (query.state.status === "error") {
        return Math.min(POLL_MS * 2 ** Math.min(query.state.errorUpdateCount - 1, 4), 80_000);
      }
      const latest = query.state.data?.[0];
      if (latest) return isOpen(latest) ? POLL_MS : false;
      return awaitingImport && query.state.status === "success" ? emptyPollInterval(query.state.dataUpdateCount) : false;
    },
  });

  const latest = enabled ? importsQuery.data?.[0] : undefined;
  useImportedPartInvalidation(latest ? [latest] : undefined, jobId);
  if (!latest) {
    return enabled && importsQuery.isError ? (
      <div role="status" aria-label="Assembly import" className={cn(STATUS_TONE.callout, "px-3 py-2", className)}>
        Unable to refresh assembly import status. Retrying.
      </div>
    ) : null;
  }
  const copy = getCadImportCopy(latest);
  const step = getCadImportStep(latest);

  return (
    <div
      role="status"
      aria-label="Assembly import"
      className={cn(STATUS_TONE.callout, "px-3 py-2", className)}
    >
      <div className="flex items-start gap-2">
        <Boxes className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            <span className="mr-2 font-mono text-xs">{copy.state}</span>
            {copy.title}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">{importsQuery.isError ? "Unable to refresh assembly import status. Retrying." : copy.detail}</p>
          {step ? <div className="mt-2"><ImportStepper step={step} fileName={fileName} /></div> : null}
        </div>
      </div>
    </div>
  );
}
