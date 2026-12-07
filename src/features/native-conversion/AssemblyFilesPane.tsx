import { useMemo } from "react";
import type { JobFileRecord } from "@/features/quotes/types";
import { AssemblyReferencesPanel, type AssemblyReferenceActions } from "./AssemblyReferencesPanel";
import { buildAssemblyReferenceReport, shouldShowReferenceReport, type AssemblyReferenceReport, type ConversionStatus } from "./reference-report";
import { useNativeConversion } from "./use-native-conversion";

export type AssemblyReferenceState = Readonly<{
  /** The report has something to say: the page shows its Files tab. */
  show: boolean;
  report: AssemblyReferenceReport;
  status: ConversionStatus | null;
  exportedConfiguration: string | null;
  /** Missing or ambiguous references, the files the user still has to upload. */
  unresolved: number;
}>;

/**
 * OVD-1227: the native assembly's referenced-file report, read through the CAD panel's cached conversion query,
 * so the one-screen page can show it in a Files tab instead of under the viewer.
 */
export function useAssemblyReferences(cadFile: JobFileRecord | null | undefined): AssemblyReferenceState {
  const isAssembly = Boolean(cadFile && /\.sldasm$/i.test(cadFile.original_name));
  const conversion = useNativeConversion(cadFile?.id ?? null, isAssembly);
  const row = conversion.data?.conversion ?? null;
  const report = useMemo(() => buildAssemblyReferenceReport(row), [row]);
  const status = row?.status ?? null;
  return {
    show: isAssembly && shouldShowReferenceReport(status, report),
    report,
    status,
    exportedConfiguration: row?.exportedConfiguration ?? null,
    unresolved: report.missing.length + report.ambiguous.length,
  };
}

/** The Files tab: what the assembly needs, with Upload missing files and Reconvert. */
export function AssemblyFilesPane({ cadFile, references, actions }: Readonly<{
  cadFile: JobFileRecord | null | undefined;
  references: AssemblyReferenceState;
  actions?: AssemblyReferenceActions;
}>) {
  if (!cadFile || !references.show) return null;
  return (
    <AssemblyReferencesPanel
      sourceJobFileId={cadFile.id}
      status={references.status}
      report={references.report}
      exportedConfiguration={references.exportedConfiguration}
      actions={actions}
      className="border-0 bg-transparent p-0"
    />
  );
}
