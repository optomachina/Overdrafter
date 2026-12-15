import { Box } from "lucide-react";
import { CadPreviewThumbnail } from "@/components/CadPreviewThumbnail";
import type { CadPreviewAssetRecord } from "@/features/quotes/types";
import type { CadPreviewSource } from "@/lib/cad-preview";

export function PartThumbnail({ asset, source }: Readonly<{
  asset: CadPreviewAssetRecord | null;
  source: CadPreviewSource | null | undefined;
}>) {
  if (source || asset) {
    return <CadPreviewThumbnail asset={asset} fallbackSource={source ?? null} />;
  }

  return (
    <>
      <Box className="h-7 w-7" aria-hidden="true" />
      <span className="sr-only">Part preview unavailable</span>
    </>
  );
}
