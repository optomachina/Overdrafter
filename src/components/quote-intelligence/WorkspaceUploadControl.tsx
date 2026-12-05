import type { ChangeEvent, RefObject } from "react";
import { PlusSquare } from "lucide-react";

type WorkspaceUploadControlProps = Readonly<{
  inputRef: RefObject<HTMLInputElement | null>;
  accept: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  onOpen: () => void;
  inputAriaLabel?: string;
}>;

export function WorkspaceUploadControl({
  inputRef,
  accept,
  onChange,
  onOpen,
  inputAriaLabel = "Choose part files to upload",
}: WorkspaceUploadControlProps) {
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple
        tabIndex={-1}
        className="sr-only"
        onChange={onChange}
        aria-hidden="true"
        aria-label={inputAriaLabel}
      />
      <button
        type="button"
        aria-label="Upload"
        onClick={onOpen}
        className="inline-flex h-11 w-11 items-center justify-center gap-2 border border-paper-hairline bg-paper-surface text-[12px] font-medium transition-colors hover:bg-paper-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red sm:h-auto sm:min-h-10 sm:w-auto sm:px-3"
      >
        <PlusSquare className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">Upload</span>
      </button>
    </>
  );
}
