import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PartThumbnail } from "./PartThumbnail";
import { resolvePartPreviewSource } from "@/features/quotes/part-preview-source";
import type { CadPreviewAssetRecord } from "@/features/quotes/types";
import { downloadStoredFileBlob } from "@/lib/stored-file";

vi.mock("@/lib/stored-file", () => ({ downloadStoredFileBlob: vi.fn(), downloadStoredFileBytes: vi.fn() }));
vi.mock("@/components/CadIsoThumbnail", () => ({ CadIsoThumbnail: ({ source }: { source: { fileName: string } }) => <canvas aria-label={`Geometry ${source.fileName}`} /> }));

const file = (id: string, original_name: string, derived_from_job_file_id: string | null = null) => ({ id, original_name, derived_from_job_file_id, storage_bucket: "files", storage_path: id });
const files = [file("a", "a.sldprt"), file("b", "b.sldprt"), file("step", "a.step", "a")];
const asset = { storage_bucket: "files", storage_path: "preview", mime_type: "image/svg+xml" } as CadPreviewAssetRecord;

function show(fileId: string, preview: CadPreviewAssetRecord | null = null) {
  const result = resolvePartPreviewSource({ fileId, files, asset: preview });
  render(<PartThumbnail asset={preview} source={result.source} state={result.kind} />);
  return result;
}

describe("native preview contract", () => {
  it("renders geometry only for the matching derived STEP", () => {
    expect(show("a").kind).toBe("derived-step");
    expect(screen.getByLabelText("Geometry a.step").tagName).toBe("CANVAS");
  });
  it.each(["b", "missing"]) ("does not use another native file's conversion for %s", (id) => {
    show(id);
    expect(screen.queryByLabelText("Geometry a.step")).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAccessibleName(id === "b" ? "Preview not generated yet" : "Part preview unavailable");
  });
  it("renders a downloaded persisted asset", async () => {
    vi.mocked(downloadStoredFileBlob).mockResolvedValueOnce(new Blob(["image"]));
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:preview" });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    expect(show("b", asset).kind).toBe("persisted-asset");
    expect((await screen.findByRole("img", { name: "Isometric CAD sketch preview" })).querySelector("img")).toBeInTheDocument();
  });
  it("shows unavailable when asset download fails", async () => {
    vi.mocked(downloadStoredFileBlob).mockRejectedValueOnce(new Error("download failed"));
    show("b", asset);
    expect(await screen.findByRole("img", { name: "Part preview unavailable" })).not.toContainElement(document.querySelector("canvas"));
  });
  it("distinguishes a conversion in progress", () => {
    const result = resolvePartPreviewSource({ fileId: "b", files, asset: null, converting: true });
    render(<PartThumbnail asset={null} source={result.source} state={result.kind} />);
    expect(screen.getByRole("img", { name: "Preview converting" })).toBeInTheDocument();
  });
});
