import { Box } from "lucide-react";
import { CadPreviewThumbnail } from "@/components/CadPreviewThumbnail";
import type { CadPreviewAssetRecord } from "@/features/quotes/types";
import type { PartPreviewResolution } from "@/features/quotes/part-preview-source";
import type { CadPreviewSource } from "@/lib/cad-preview";

export function PartThumbnail({ asset, source, state = "unavailable" }: Readonly<{
  asset: CadPreviewAssetRecord | null;
  source: CadPreviewSource | null | undefined;
  state?: PartPreviewResolution["kind"];
}>) {
  if (source || asset) {
    return <CadPreviewThumbnail asset={asset} fallbackSource={source ?? null} />;
  }

  const label = state === "native-converting" ? "Preview converting" : state === "native-unconverted-or-failed" ? "Preview not generated yet" : "Part preview unavailable";
  return (
    <span role="img" aria-label={label} title={label}>
      <Box className="h-7 w-7" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
