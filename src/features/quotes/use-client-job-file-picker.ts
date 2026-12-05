import { useRef, type ChangeEvent } from "react";
import { toast } from "sonner";
import {
  ALLOWED_QUOTE_UPLOAD_EXTENSIONS,
  validateQuoteFiles,
} from "@/features/quotes/file-validation";
import { WorkspaceNotReadyError } from "@/lib/workspace-errors";
import { containsSensitiveErrorDetail } from "@/lib/error-message";
import {
  getFoundingBetaStatusFromRefetch,
  getFoundingBetaUploadMessage,
  isFoundingBetaEnforcementError,
} from "@/features/quotes/founding-beta-access";
import { useFoundingBetaAccess } from "@/features/quotes/use-founding-beta-access";
import {
  CAD_PACKAGE_ACCEPT,
  assertNoCadPackages,
  sortCadPackageFiles,
  type CadPackageUpload,
} from "@/features/quotes/cad-package-import";

type UseClientJobFilePickerOptions = {
  isSignedIn: boolean;
  isVerifiedAuth: boolean;
  organizationId?: string;
  userId?: string;
  onRequireAuth?: () => void;
  /** Accept Pack and Go zips and assembly STEPs as package imports (OVD-1205 S5). */
  acceptCadPackages?: boolean;
  /** Refuse package imports on existing-part attachment paths. */
  rejectCadPackages?: boolean;
  /** `cadPackages` is always empty unless `acceptCadPackages` is set. */
  onFilesSelected: (files: File[], cadPackages: CadPackageUpload[]) => Promise<void>;
};

const UPLOAD_ERROR_FALLBACK = "Unable to create a new job right now.";

// Server-provided upload errors can carry tokens or stack frames; those never reach the toast.
function withoutSensitiveDetail(message: string): string {
  return containsSensitiveErrorDetail(message) ? UPLOAD_ERROR_FALLBACK : message;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return withoutSensitiveDetail(error.message);
  }

  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return withoutSensitiveDetail((error as { message: string }).message);
  }

  return UPLOAD_ERROR_FALLBACK;
}

export function useClientJobFilePicker({
  isSignedIn,
  isVerifiedAuth,
  organizationId,
  userId,
  onRequireAuth,
  acceptCadPackages = false,
  rejectCadPackages = false,
  onFilesSelected,
}: UseClientJobFilePickerOptions) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadPendingRef = useRef(false);
  const betaAccess = useFoundingBetaAccess({
    organizationId,
    userId,
    enabled: isSignedIn && isVerifiedAuth,
  });

  const requireUploadAccess = async () => {
    const refreshed = await betaAccess.refetch();
    const refreshedStatus = getFoundingBetaStatusFromRefetch(refreshed);
    if (refreshedStatus === "eligible") {
      return true;
    }

    toast.error(getFoundingBetaUploadMessage(refreshedStatus));
    return false;
  };

  const openFilePicker = async () => {
    if (uploadPendingRef.current) {
      toast.error("An upload is already in progress. Please wait before adding more files.");
      return;
    }
    if (!isSignedIn) {
      onRequireAuth?.();
      return;
    }
    if (!isVerifiedAuth) {
      toast.error("Please verify your email before uploading.");
      return;
    }

    if (!(await requireUploadAccess())) {
      return;
    }

    inputRef.current?.click();
  };

  const handleFileInputChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const incomingFiles = Array.from(event.target.files ?? []);

    if (inputRef.current) {
      inputRef.current.value = "";
    }

    if (incomingFiles.length === 0) {
      return;
    }

    if (uploadPendingRef.current) {
      toast.error("An upload is already in progress. Please wait before adding more files.");
      return;
    }

    // Claim the selection before any async access check so repeated input events
    // cannot start overlapping intake attempts.
    uploadPendingRef.current = true;
    try {
      if (!(await requireUploadAccess())) {
        return;
      }

      if (rejectCadPackages) await assertNoCadPackages(incomingFiles);
      const { packages, others, errors: packageErrors } = acceptCadPackages
        ? await sortCadPackageFiles(incomingFiles)
        : { packages: [], others: incomingFiles, errors: [] };
      const { accepted, errors } = validateQuoteFiles(others);
      [...packageErrors, ...errors].forEach((error) => toast.error(error));

      if (accepted.length === 0 && packages.length === 0) {
        return;
      }

      await onFilesSelected(accepted, packages);
    } catch (error) {
      if (isFoundingBetaEnforcementError(error)) {
        const refreshed = await betaAccess.refetch();
        const refreshedStatus = getFoundingBetaStatusFromRefetch(refreshed);
        toast.error(getFoundingBetaUploadMessage(refreshedStatus));
      } else if (error instanceof WorkspaceNotReadyError) {
        toast.error(getErrorMessage(error), { id: error.toastId });
      } else {
        toast.error(getErrorMessage(error));
      }
    } finally {
      uploadPendingRef.current = false;
    }
  };

  return {
    accept: [...ALLOWED_QUOTE_UPLOAD_EXTENSIONS, ...(acceptCadPackages ? [CAD_PACKAGE_ACCEPT] : [])].join(","),
    inputRef,
    openFilePicker,
    handleFileInputChange,
    betaAccess,
  };
}
