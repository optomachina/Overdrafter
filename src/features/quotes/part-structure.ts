import { isAssemblyUploadFile } from "./upload-groups";

/** What is known about one part's structure. */
export type PartStructureSignal = {
  /**
   * Kind of the root item of the part's latest finished CAD import (`items.kind`), when it has one.
   * A Pack and Go zip and a multi-product STEP import as `assembly`; a single-product STEP as `part`.
   */
  importedRootKind?: string | null;
  /** The part's uploaded file names, used only when no import says what the part is. */
  fileNames?: readonly string[] | null;
};

/**
 * A part is an assembly when its structure says so: an imported root of kind assembly. Only when
 * nothing was imported does a native assembly file name (`.sldasm`, `.asm`) decide. Parts,
 * Assemblies and Trash all classify through this, so they agree.
 */
export function isAssemblyPart({ importedRootKind, fileNames }: PartStructureSignal): boolean {
  if (importedRootKind) return importedRootKind === "assembly";
  return (fileNames ?? []).some(isAssemblyUploadFile);
}

/**
 * The native assembly file (`.sldasm`, `.asm`) among a part's files. Native conversions record
 * assembly usage against this file, so it is the usage source; it does not classify the part.
 */
export function findNativeAssemblyFile<T extends { original_name: string }>(files: readonly T[] | null | undefined): T | undefined {
  return (files ?? []).find((file) => isAssemblyUploadFile(file.original_name));
}
