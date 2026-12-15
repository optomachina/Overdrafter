import type { CadPreviewAssetRecord, JobFileRecord } from "@/features/quotes/types";
import { createCadPreviewSourceFromJobFile, isStepPreviewableFile, type CadPreviewSource } from "@/lib/cad-preview";

type PreviewFile = Pick<JobFileRecord, "id" | "original_name" | "storage_bucket" | "storage_path" | "derived_from_job_file_id">;
export type PartPreviewResolution = {
  kind: "persisted-asset" | "derived-step" | "native-converting" | "native-unconverted-or-failed" | "unavailable";
  source: CadPreviewSource | null;
};

export function resolvePartPreviewSource({ fileId, files, asset, fallbackSource, sourcesByFileId, converting = false }: {
  fileId?: string | null;
  files: readonly PreviewFile[];
  asset: CadPreviewAssetRecord | null;
  fallbackSource?: CadPreviewSource | null;
  sourcesByFileId?: ReadonlyMap<string, CadPreviewSource>;
  converting?: boolean;
}): PartPreviewResolution {
  const file = files.find((item) => item.id === fileId);
  const native = file && /\.(sldprt|sldasm)$/i.test(file.original_name);
  const step = native && files.find((item) => item.derived_from_job_file_id === file.id && isStepPreviewableFile(item.original_name));
  const source = step ? sourcesByFileId?.get(step.id) ?? createCadPreviewSourceFromJobFile(step) : native ? null : fallbackSource ?? null;
  if (asset) return { kind: "persisted-asset", source };
  if (source) return { kind: "derived-step", source };
  if (native) return { kind: converting ? "native-converting" : "native-unconverted-or-failed", source: null };
  return { kind: "unavailable", source: null };
}
