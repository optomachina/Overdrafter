import { supabase } from "@/integrations/supabase/client";
import type {
  ManualQuoteArtifactInput,
  PrepareJobFileUploadResult,
  UploadFilesToJobSummary,
} from "@/features/quotes/types";
import type { JobFileKind, Json } from "@/integrations/supabase/types";
import { toast } from "sonner";
import { buildDraftTitleFromPrompt, getEmptyQuoteFileMessage } from "@/features/quotes/file-validation";
import { RpcTimeoutError } from "@/features/quotes/api/shared/rpc";
import { getUserFacingErrorMessage } from "@/lib/error-message";
import { parseRequestIntake } from "@/features/quotes/request-intake";
import {
  beginUploadBatch,
  clearUploadBatch,
  completeUploadBatch,
  publishUploadBatchProgress,
  readUploadBatchSeal,
  type UploadBatchResult,
  type UploadGroupFailure,
} from "@/features/quotes/upload-batch-store";
import {
  beginUploadResume,
  clearUploadResume,
  noteUploadResumeProgress,
} from "@/features/quotes/upload-resume-store";
import {
  buildAutoProjectName,
  buildRefreshedAutoProjectName,
  findSameStemCadCollisions,
  groupUploadFiles,
  isStepUploadFile,
  orderUploadBatch,
  sameStemCadCollisionWarning,
  type UploadFileGroup,
} from "@/features/quotes/upload-groups";
import { callUntypedRpc } from "./shared/rpc";
import { ensureData } from "./shared/response";
import { archiveJob } from "./archive-api";
import { createClientDraft } from "./jobs-api";
import { createProject, fetchJobsByProject, fetchProject, updateProject } from "./projects-api";
import { reconcileJobParts, requestExtraction } from "./extraction-api";
import { findAssemblyJobIds, findUploadedCadPackage, requestCadPackageImport } from "./cad-imports-api";
import {
  assertCadPackagesWithinCap,
  isMultiProductStep,
  type CadPackageKind,
  type CadPackageUpload,
} from "@/features/quotes/cad-package-import";
import {
  EXPORT_CONTROL_TERMS_VERSION,
  ExportControlUploadBlockedError,
  evaluateExportControlAnswer,
  isExportControlUploadBlockReason,
  requestExportControlAnswer,
  type ExportControlAnswer,
  type ExportControlPromptScope,
} from "@/features/quotes/export-control";
import {
  announceExportControlPreference,
  exportControlPreferenceToAnswer,
  getSessionUserId,
  ITAR_PREFERENCE_BLOCK_MESSAGE,
  readExportControlPreferenceOrAsk,
} from "@/features/quotes/export-control-preference";

const CAD_EXTENSIONS = new Set([
  "step",
  "stp",
  "iges",
  "igs",
  "sldprt",
  "prt",
  "sldasm",
  "asm",
  "x_t",
  "xt",
  // A SOLIDWORKS Pack and Go. Only the package import path lets a .zip through validation.
  "zip",
]);

const DRAWING_EXTENSIONS = new Set(["pdf"]);

type HashedUploadFile = {
  file: File;
  contentSha256: string;
};

function sanitizeStorageFileName(fileName: string): string {
  return fileName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function inferFileKind(fileName: string): JobFileKind {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";

  if (DRAWING_EXTENSIONS.has(extension)) {
    return "drawing";
  }

  if (CAD_EXTENSIONS.has(extension)) {
    return "cad";
  }

  return "other";
}

// A File's bytes never change, so its digest is computed once per batch even when a package is
// hashed for deduplication before its upload hashes it again.
const fileSha256Cache = new WeakMap<File, Promise<string>>();

function computeFileSha256(file: File): Promise<string> {
  const cached = fileSha256Cache.get(file);
  if (cached !== undefined) return cached;
  const digest = readFileSha256(file);
  fileSha256Cache.set(file, digest);
  // A failed read is not cached, so the next caller reads the file again.
  digest.catch(() => {
    if (fileSha256Cache.get(file) === digest) fileSha256Cache.delete(file);
  });
  return digest;
}

async function readFileSha256(file: File): Promise<string> {
  const fileBuffer =
    typeof file.arrayBuffer === "function"
      ? await file.arrayBuffer()
      : new TextEncoder().encode(await file.text()).buffer;
  const hashBuffer = await crypto.subtle.digest("SHA-256", fileBuffer);
  return Array.from(new Uint8Array(hashBuffer), (value) => value.toString(16).padStart(2, "0")).join("");
}

async function hashUploadFiles(files: File[]): Promise<HashedUploadFile[]> {
  return Promise.all(
    files.map(async (file) => ({
      file,
      contentSha256: await computeFileSha256(file),
    })),
  );
}

export async function findDuplicateUploadSelections(files: File[]): Promise<string[]> {
  const hashedFiles = await hashUploadFiles(files);
  const seenHashes = new Set<string>();
  const duplicates: string[] = [];

  for (const hashedFile of hashedFiles) {
    if (seenHashes.has(hashedFile.contentSha256)) {
      duplicates.push(hashedFile.file.name);
      continue;
    }

    seenHashes.add(hashedFile.contentSha256);
  }

  return duplicates;
}

function toJobFileUploadError(error: unknown, fileName: string): unknown {
  const message = error && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
  if (message === "storage_cleanup_in_progress") {
    return new Error("File is being cleaned up, try again in a moment");
  }
  if (message === "file_upload_empty") {
    return new Error(getEmptyQuoteFileMessage(fileName));
  }
  // OVD-723: finalize found no object this user wrote under the exact upload
  // grant (wrong path, size, owner, or an expired or used grant).
  if (message === "file_upload_grant_missing") {
    return new Error(`${fileName} could not be verified after upload. Upload it again.`);
  }

  return error;
}

function ensureJobFileUploadData<T>(
  data: T | null,
  error: { message: string } | null | undefined,
  fileName: string,
): T {
  if (error) {
    throw toJobFileUploadError(error, fileName);
  }

  return ensureData(data, error);
}

function isStorageObjectExistsError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const value = error as { message?: unknown; statusCode?: unknown; error?: unknown };
  const message = typeof value.message === "string" ? value.message.toLowerCase() : "";
  const errorCode = typeof value.error === "string" ? value.error.toLowerCase() : "";
  const statusCode = typeof value.statusCode === "string" ? value.statusCode : "";

  return (
    statusCode === "409" ||
    message.includes("already exists") ||
    message.includes("duplicate") ||
    errorCode.includes("duplicate")
  );
}

export type ExportControlUploadOptions = {
  /** Answer already collected by the caller. When absent, the registered prompt asks. */
  exportControlAnswer?: ExportControlAnswer | null;
  /**
   * The signed-in user the pre-collected answer belongs to. Required when passing an
   * answer: a missing or changed user blocks the upload, so a later declaration cannot
   * apply someone else's answer.
   */
  exportControlAnsweredAs?: string | null;
  /** Fired once a file is stored or reused, so a later failure can tell an empty draft from one that has files. */
  onFileStored?: (fileName: string, jobFileId: string | null) => void;
  onFileHashed?: (fileName: string, contentSha256: string) => void;
};

/** A clean answer together with the user it was collected or remembered for. */
export type CleanExportControlResolution = {
  answer: "not_controlled";
  userId: string;
};

export const EXPORT_CONTROL_SESSION_CHANGED_MESSAGE =
  "Upload stopped. The signed-in user changed, so this export-control answer no longer applies. Answer again, then retry the upload.";

/** Fails closed unless the session still belongs to the user the answer was collected for. */
export async function requireExportControlAnswerUser(expectedUserId: string | null | undefined): Promise<string> {
  const current = await getSessionUserId();
  if (typeof expectedUserId !== "string" || expectedUserId.length === 0 || current !== expectedUserId) {
    throw new ExportControlUploadBlockedError("export_declaration_missing", EXPORT_CONTROL_SESSION_CHANGED_MESSAGE);
  }
  return current;
}

export type { UploadBatchResult, UploadGroupFailure };

const GROUP_FAILURE_FALLBACK = "This part didn't finish uploading.";

function groupFailureReason(error: unknown): string {
  return getUserFacingErrorMessage(error, GROUP_FAILURE_FALLBACK);
}

/**
 * Finalize is raced against a client timeout that does not cancel the request.
 * A timeout means the file may already be stored, so the draft must stay.
 * A rejected finalize, with nothing stored, is still an empty draft.
 */
function finalizeMayHaveStoredFile(error: unknown): boolean {
  return error instanceof RpcTimeoutError && error.message.includes("api_finalize_job_file_upload");
}

/** An unfinished draft with no stored file should not stay in the project as a part. */
async function discardUnfinishedDraft(jobId: string): Promise<void> {
  try {
    await archiveJob(jobId);
  } catch {
    // The group is already reported as failed. Cleanup must not stop the next group.
  }
}

/**
 * OVD-723: resolves the export-control answer for an upload and stops on
 * anything but `not_controlled`. Runs before any job, project, or file is
 * created, so a blocked answer stores nothing.
 */
export async function resolveCleanExportControlAnswer(
  options: ExportControlUploadOptions,
  scope: ExportControlPromptScope = {},
): Promise<CleanExportControlResolution> {
  let fromSavedItarSetting = false;
  let answer: ExportControlAnswer | null;
  let resolvedUserId: string | null = null;
  if (options.exportControlAnswer === undefined) {
    const { preference, userId } = await readExportControlPreferenceOrAsk();
    let remembered = exportControlPreferenceToAnswer(preference);
    // The setting belongs to the user it was read for. If this tab's session moved to someone else
    // in the meantime, or the read did not name a user, it says nothing about the current user, so ask instead.
    const currentAfterRead = await getSessionUserId();
    if (remembered !== null && (userId === null || currentAfterRead !== userId)) {
      remembered = null;
    }
    if (remembered === null) {
      // The answer belongs to the user who was asked. If the session changed while the popup was open,
      // or we never learned who was signed in, it is not an answer for whoever is signed in now.
      const askedAs = await getSessionUserId();
      answer = await requestExportControlAnswer("upload", scope);
      const currentAfterPrompt = await getSessionUserId();
      if (answer !== null && (askedAs === null || currentAfterPrompt !== askedAs)) {
        answer = null;
      } else {
        resolvedUserId = askedAs;
      }
    } else {
      // A saved setting answers exactly like the popup would, and says so.
      answer = remembered;
      resolvedUserId = userId;
      fromSavedItarSetting = preference === "itar";
      announceExportControlPreference(preference);
    }
  } else {
    answer = options.exportControlAnswer;
    resolvedUserId = options.exportControlAnsweredAs ?? null;
  }
  const evaluation = evaluateExportControlAnswer(answer);

  if ("reasonCode" in evaluation) {
    throw new ExportControlUploadBlockedError(
      evaluation.reasonCode,
      fromSavedItarSetting ? ITAR_PREFERENCE_BLOCK_MESSAGE : undefined,
    );
  }

  return { answer: evaluation.answer, userId: await requireExportControlAnswerUser(resolvedUserId) };
}

/**
 * Records the declaration for the job and returns its id, which every
 * prepare and finalize call must carry. Any error or unexpected response
 * stops the upload.
 */
async function declareCleanJobExportStatus(jobId: string): Promise<string> {
  const { data, error } = await callUntypedRpc("api_declare_job_export_status", {
    p_job_id: jobId,
    p_answer: "not_controlled",
    p_terms_version: EXPORT_CONTROL_TERMS_VERSION,
  });

  if (error) {
    const message = (error as { message?: unknown }).message;
    if (isExportControlUploadBlockReason(message)) {
      throw new ExportControlUploadBlockedError(message);
    }
    throw error;
  }

  const result = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const declarationId = result?.declarationId;

  if (result?.uploadAllowed !== true || typeof declarationId !== "string" || declarationId.length === 0) {
    throw new ExportControlUploadBlockedError(
      isExportControlUploadBlockReason(result?.reasonCode) ? result.reasonCode : "export_declaration_missing",
    );
  }

  return declarationId;
}

function toExportControlUploadError(error: unknown): unknown {
  const message = error && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
  return isExportControlUploadBlockReason(message) ? new ExportControlUploadBlockedError(message) : error;
}

/** Recounts an auto-generated project name after parts were added to an existing project. */
async function refreshAutoProjectName(projectId: string): Promise<void> {
  const [project, jobs] = await Promise.all([fetchProject(projectId), fetchJobsByProject(projectId)]);
  const earliestJob = [...jobs].sort(
    (left, right) => left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
  )[0];
  const name = buildRefreshedAutoProjectName(project.name, earliestJob?.title ?? null, jobs.length);
  if (name === null || !earliestJob) {
    return;
  }
  // An assembly-named project carries its assembly's title, which may itself read like the auto
  // form. The name came from an assembly when the lead job is one, or when an assembly job's title
  // is the whole name (a package is created after the loose parts). A failed lookup leaves the name
  // alone too.
  const titledLikeName = jobs.filter((job) => job.id !== earliestJob.id && job.title.trim().slice(0, 120) === project.name);
  const sourceJobIds = [earliestJob.id, ...titledLikeName.map((job) => job.id)];
  const assemblyJobIds = await findAssemblyJobIds(sourceJobIds).catch(() => null);
  if (!assemblyJobIds || sourceJobIds.some((jobId) => assemblyJobIds.has(jobId))) {
    return;
  }
  // Re-read right before writing so a rename that landed in the meantime is not overwritten.
  const freshProject = await fetchProject(projectId);
  if (freshProject.name !== project.name) {
    return;
  }
  await updateProject({ projectId, name, description: freshProject.description ?? undefined });
}

function cadPackageGroup({ file }: CadPackageUpload): UploadFileGroup {
  const displayStem = file.name.replace(/\.[^.]+$/, "");
  return { normalizedStem: displayStem.trim().toLowerCase(), displayStem, files: [file], hasCad: true, hasDrawing: false };
}

/**
 * OVD-1205 S5: a package is stored like any part file, then imported as one package
 * instead of being reconciled and extracted as a single part.
 */
async function requestUploadedCadPackageImport(jobFileId: string | null, kind: CadPackageKind): Promise<void> {
  if (!jobFileId) {
    throw new Error("The package was not stored, so it could not be imported.");
  }
  await requestCadPackageImport(jobFileId, kind);
}

export type CadPackageImportRetry = NonNullable<UploadGroupFailure["retryImport"]>;

/** The finalize that timed out never stored the package, so there is nothing to import yet. */
export class CadPackageNotStoredError extends Error {
  constructor(fileName: string) {
    super(`${fileName} was not stored, so it could not be imported. Upload it again to finish the import.`);
    this.name = "CadPackageNotStoredError";
  }
}

/**
 * Finishes a package whose import was not confirmed. A stored file is only queued. A file whose
 * finalize never committed throws CadPackageNotStoredError unless `reupload` is set; then the
 * retained File goes through the ordinary upload path (export-control answer included) into the
 * same draft, so no second part is created. If the first finalize committed after all, prepare
 * reports it as already attached and the stored row is imported instead.
 */
export async function retryCadPackageImport(
  retry: CadPackageImportRetry,
  options: { reupload?: boolean } = {},
): Promise<void> {
  if (!("jobId" in retry)) {
    await requestCadPackageImport(retry.jobFileId, retry.kind);
    return;
  }
  let jobFileId = await findUploadedCadPackage(retry.jobId, retry.contentSha256, retry.fileName);
  if (jobFileId === null) {
    if (!options.reupload) throw new CadPackageNotStoredError(retry.fileName);
    const stored: { id: string | null } = { id: null };
    await uploadFilesToJob(retry.jobId, [retry.file], {
      onFileStored: (_fileName, id) => { stored.id = id; },
    });
    jobFileId = stored.id ?? await findUploadedCadPackage(retry.jobId, retry.contentSha256, retry.fileName);
    if (jobFileId === null) throw new CadPackageNotStoredError(retry.fileName);
  }
  await requestCadPackageImport(jobFileId, retry.kind);
}

/**
 * Two selections of the same package (for example, picked twice before the composer finished
 * checking them) would create two parts and two imports. Packages are hashed one at a time, so at
 * most one is held in memory, and only the first of each content is kept.
 */
async function dedupeCadPackagesByContent(
  cadPackages: readonly CadPackageUpload[],
): Promise<{ packages: CadPackageUpload[]; warnings: string[] }> {
  if (cadPackages.length < 2) return { packages: [...cadPackages], warnings: [] };
  const keptByHash = new Map<string, CadPackageUpload>();
  const packages: CadPackageUpload[] = [];
  const warnings: string[] = [];
  for (const cadPackage of cadPackages) {
    const hash = await computeFileSha256(cadPackage.file);
    const kept = keptByHash.get(hash);
    if (kept) {
      warnings.push(`${cadPackage.file.name} has the same contents as ${kept.file.name} and was imported once.`);
      continue;
    }
    keptByHash.set(hash, cadPackage);
    packages.push(cadPackage);
  }
  return { packages, warnings };
}

export async function createJobsFromUploadFiles(input: {
  files: File[];
  /** Pack and Go zips and assembly STEPs, each uploaded to its own part and imported as one package. */
  cadPackages?: readonly CadPackageUpload[];
  prompt?: string;
  projectId?: string | null;
} & ExportControlUploadOptions): Promise<UploadBatchResult> {
  assertCadPackagesWithinCap(input.cadPackages ?? []);
  const { packages: cadPackages, warnings: duplicatePackageWarnings } = await dedupeCadPackagesByContent(
    input.cadPackages ?? [],
  );
  const partGroups = orderUploadBatch(groupUploadFiles(input.files));
  const packageKinds = new Map<UploadFileGroup, CadPackageKind>(
    cadPackages.map((cadPackage) => [cadPackageGroup(cadPackage), cadPackage.kind]),
  );
  const groups = [...partGroups, ...packageKinds.keys()];
  const isCadPackageGroup = (group: UploadFileGroup) => packageKinds.has(group);
  const requestIntake = parseRequestIntake(input.prompt ?? "");

  if (groups.length === 0) {
    return { jobIds: [], projectId: input.projectId ?? null, failed: [], warnings: [] };
  }

  const sealAtStart = readUploadBatchSeal();
  const { answer: exportControlAnswer, userId: exportControlAnsweredAs } = await resolveCleanExportControlAnswer(input, {
    fileNames: groups.flatMap((group) => group.files.map((file) => file.name)),
    fileSetCount: groups.length,
  });

  const warnings = [
    ...duplicatePackageWarnings,
    ...findSameStemCadCollisions(partGroups)
      .map((collision) => sameStemCadCollisionWarning(collision.fileNames))
      .filter((warning) => warning.length > 0),
  ];

  // A multi-part upload from home gets one project. Its name is corrected
  // after the loop to the groups that actually finished.
  const ownsProject = !input.projectId && groups.length > 1;
  let targetProjectId = input.projectId ?? null;

  if (ownsProject) {
    targetProjectId = await createProject({
      name: buildAutoProjectName(input.prompt ?? "", groups, { isCadPackageGroup }),
    });
  }

  const batchId = beginUploadBatch(sealAtStart, {
    totalGroups: groups.length,
    warnings,
    projectId: targetProjectId,
  });

  const expectedNames = groups.flatMap((group) => group.files.map((file) => file.name));
  // A null batch id means the session changed (for example a sign-out) while the
  // export-control answer or the project was pending. Writing a resume record then
  // would leave the previous user's file names in this tab.
  if (targetProjectId && batchId !== null) {
    beginUploadResume({ projectId: targetProjectId, expectedNames });
  }

  const jobIds: string[] = [];
  const failed: UploadGroupFailure[] = [];
  const succeededGroups: UploadFileGroup[] = [];
  // Files that landed inside a group that later failed. One entry per stored file,
  // so a same-named file in the failed part of the group stays unfinished.
  const partiallyStoredNames: string[] = [];

  try {
    for (const [groupIndex, group] of groups.entries()) {
      const fileNames = group.files.map((file) => file.name);
      const packageKind = packageKinds.get(group) ?? null;
      let draftId: string | null = null;
      let storedCount = 0;
      let storedJobFileId: string | null = null;
      let packageHash: string | null = null;
      const groupStoredNames: string[] = [];

      try {
        const title = buildDraftTitleFromPrompt("", group.files);
        const hashedGroupFiles = packageKind ? [] : await hashUploadFiles(group.files);
        const cadHash = hashedGroupFiles.find(
          ({ file }) => inferFileKind(file.name) === "cad",
        )?.contentSha256 ?? null;
        const drawingHash = hashedGroupFiles.find(
          ({ file }) => inferFileKind(file.name) === "drawing",
        )?.contentSha256 ?? null;

        if (cadHash) {
          const prepareResponse = await callUntypedRpc("api_prepare_part_intake", {
            p_cad_content_sha256: cadHash,
            p_drawing_content_sha256: drawingHash,
          });
          const missingPrepareRpc = prepareResponse.error
            && String((prepareResponse.error as { message?: unknown }).message ?? "")
              .toLowerCase()
              .includes("api_prepare_part_intake");
          if (prepareResponse.error && !missingPrepareRpc) {
            throw prepareResponse.error;
          }
          // The browser digest is only a preflight hint. Every package uploads so
          // the worker can verify the downloaded bytes before assigning or reusing
          // a canonical version.
          void prepareResponse.data;
        }

        draftId = await createClientDraft({
          title,
          description: input.prompt?.trim() || undefined,
          projectId: targetProjectId,
          tags: [],
          requestedServiceKinds: requestIntake.requestedServiceKinds,
          primaryServiceKind: requestIntake.primaryServiceKind,
          serviceNotes: requestIntake.serviceNotes,
          requestedQuoteQuantities: requestIntake.requestedQuoteQuantities,
          // OVD-992: a need-by date parsed from the prompt is a display filter only. Saving it into
          // jobs.requested_by_date copies it into the approved requirement, which every controlled
          // dispatch denies. The prompt text itself is still kept as the description.
        });

        await uploadFilesToJob(draftId, group.files, {
          exportControlAnswer,
          exportControlAnsweredAs,
          onFileHashed: (_name, hash) => { packageHash = hash; },
          onFileStored: (fileName, jobFileId) => {
            storedCount += 1;
            groupStoredNames.push(fileName);
            storedJobFileId = jobFileId;
          },
        });

        if (packageKind) {
          await requestUploadedCadPackageImport(storedJobFileId, packageKind);
        } else {
          // The part exists once its files are stored. Reconcile and extraction
          // can fail without dropping the job or stopping the next group.
          try {
            await reconcileJobParts(draftId);
          } catch {
            // Kept in jobIds below.
          }
          try {
            await requestExtraction(draftId);
          } catch {
            // Kept in jobIds below.
          }
        }

        jobIds.push(draftId);
        succeededGroups.push(group);
      } catch (error) {
        if (draftId && storedCount === 0 && !finalizeMayHaveStoredFile(error)) {
          await discardUnfinishedDraft(draftId);
        }
        if (draftId && packageKind && (storedJobFileId || (packageHash && finalizeMayHaveStoredFile(error)))) {
          jobIds.push(draftId);
          succeededGroups.push(group);
          const retryImport = storedJobFileId
            ? { jobFileId: storedJobFileId, kind: packageKind }
            : {
                jobFileId: null, jobId: draftId, contentSha256: packageHash!, fileName: fileNames[0], kind: packageKind,
                file: group.files[0],
              };
          failed.push({ fileNames, reason: groupFailureReason(error), retryImport });
        } else {
          failed.push({ fileNames, reason: groupFailureReason(error) });
          partiallyStoredNames.push(...groupStoredNames);
        }
      }

      if (batchId !== null) {
        publishUploadBatchProgress(batchId, {
          finishedGroups: groupIndex + 1,
          projectId: targetProjectId,
          jobIds,
          failed,
        });
      }
      if (targetProjectId) {
        // Keep one entry per finished file: unfinishedUploadNames counts occurrences,
        // so two files with the same name are tracked separately.
        noteUploadResumeProgress([
          ...succeededGroups.flatMap((group) => group.files.map((file) => file.name)),
          ...partiallyStoredNames,
        ]);
      }
    }

    if (ownsProject && targetProjectId) {
      try {
        await updateProject({
          projectId: targetProjectId,
          name: buildAutoProjectName(input.prompt ?? "", succeededGroups, { isCadPackageGroup }),
        });
      } catch {
        // The parts are already in the project. A rename failure is not a group failure.
      }
    }

    if (!ownsProject && targetProjectId && succeededGroups.length > 0) {
      try {
        await refreshAutoProjectName(targetProjectId);
      } catch {
        // Same as above: the parts are in the project whatever happens to its name.
      }
    }

    if (targetProjectId && failed.length === 0) {
      clearUploadResume();
    }

    const result: UploadBatchResult = {
      jobIds,
      projectId: targetProjectId,
      failed,
      warnings,
    };
    if (batchId !== null) {
      completeUploadBatch(result, batchId);
    }
    return result;
  } catch (error) {
    if (batchId !== null) {
      clearUploadBatch(batchId);
    }
    throw error;
  }
}

/**
 * Records whether an uploaded STEP file holds an assembly, so it lists under Assemblies even when no
 * CAD import ran. The scan reads statements only (no geometry) and the answer is a display hint, so
 * a failed scan or call never fails the upload.
 */
async function recordStepStructure(jobFileId: string | null, file: File): Promise<void> {
  if (!jobFileId || !isStepUploadFile(file.name)) return;
  try {
    const structure = (await isMultiProductStep(file)) ? "assembly" : "part";
    await callUntypedRpc("api_record_step_structure", { p_job_file_id: jobFileId, p_structure: structure });
  } catch {
    // Not scanned stays null; the listing falls back to the file extension.
  }
}

export async function uploadFilesToJob(
  jobId: string,
  files: File[],
  options: ExportControlUploadOptions = {},
): Promise<UploadFilesToJobSummary> {
  if (files.length === 0) {
    return { uploadedCount: 0, reusedCount: 0, duplicateNames: [] };
  }

  const { userId } = await resolveCleanExportControlAnswer(options, {
    fileNames: files.map((file) => file.name),
    fileSetCount: 1,
  });
  // Re-check immediately before the server declaration, so a session change during
  // project or draft creation cannot apply this answer to a different user.
  await requireExportControlAnswerUser(userId);
  const exportDeclarationId = await declareCleanJobExportStatus(jobId);
  const hashedFiles = await hashUploadFiles(files);
  const seenHashes = new Set<string>();
  const duplicateNames: string[] = [];
  let uploadedCount = 0;
  let reusedCount = 0;
  const stepScans: Promise<void>[] = [];

  try {
    for (const hashedFile of hashedFiles) {
      const { file, contentSha256 } = hashedFile;
      options.onFileHashed?.(file.name, contentSha256);

      if (seenHashes.has(contentSha256)) {
        duplicateNames.push(file.name);
        toast.error(`${file.name} is duplicated in this upload batch and was skipped.`);
        continue;
      }

      seenHashes.add(contentSha256);

      const fileKind = inferFileKind(file.name);
      // p_export_declaration_id is added by the OVD-723 draft and is not in the
      // generated types yet, so these two calls are untyped.
      const { data, error } = await callUntypedRpc("api_prepare_job_file_upload", {
        p_job_id: jobId,
        p_original_name: file.name,
        p_file_kind: fileKind,
        p_mime_type: file.type || null,
        p_size_bytes: file.size,
        p_content_sha256: contentSha256,
        p_export_declaration_id: exportDeclarationId,
      });

      if (error) {
        throw toExportControlUploadError(toJobFileUploadError(error, file.name));
      }

      const prepareResult = ensureJobFileUploadData(data, error, file.name) as PrepareJobFileUploadResult;

      if (prepareResult.status === "duplicate_in_job") {
        duplicateNames.push(file.name);
        toast.error(`${file.name} is already attached to this part.`);
        continue;
      }

      if (prepareResult.status === "reused") {
        reusedCount += 1;
        options.onFileStored?.(file.name, prepareResult.fileId);
        stepScans.push(recordStepStructure(prepareResult.fileId, file));
        continue;
      }

      const { error: storageError } = await supabase.storage
        .from(prepareResult.storageBucket)
        .upload(prepareResult.storagePath, file, { upsert: false });

      if (storageError && !isStorageObjectExistsError(storageError)) {
        throw storageError;
      }

      const { data: finalizedFileId, error: finalizeError } = await callUntypedRpc("api_finalize_job_file_upload", {
        p_job_id: jobId,
        p_storage_bucket: prepareResult.storageBucket,
        p_storage_path: prepareResult.storagePath,
        p_original_name: file.name,
        p_file_kind: fileKind,
        p_mime_type: file.type || null,
        p_size_bytes: file.size,
        p_content_sha256: contentSha256,
        p_export_declaration_id: exportDeclarationId,
      });

      if (finalizeError) {
        throw toExportControlUploadError(toJobFileUploadError(finalizeError, file.name));
      }

      uploadedCount += 1;
      const storedFileId = typeof finalizedFileId === "string" ? finalizedFileId : null;
      options.onFileStored?.(file.name, storedFileId);
      stepScans.push(recordStepStructure(storedFileId, file));
    }
  } finally {
    // Settled before the caller refreshes its lists (or handles a later file's failure), so a stored
    // STEP assembly lists under Assemblies at once. allSettled never rejects, so the loop's error stands.
    await Promise.allSettled(stepScans);
  }

  if (reusedCount > 0) {
    toast.success(`Reused ${reusedCount} existing file${reusedCount === 1 ? "" : "s"} from your workspace.`);
  }

  return {
    uploadedCount,
    reusedCount,
    duplicateNames,
  };
}

export async function uploadManualQuoteEvidence(
  jobId: string,
  files: File[],
  completionScope?: {
    quoteRequestId: string;
    quoteRunId: string;
  },
): Promise<ManualQuoteArtifactInput[]> {
  const uploadedArtifacts: ManualQuoteArtifactInput[] = [];

  for (const file of files) {
    const uniqueFileName =
      `${Date.now()}-${crypto.randomUUID()}-${sanitizeStorageFileName(file.name)}`;
    const storagePath = completionScope
      ? [
          "manual-completions",
          completionScope.quoteRequestId,
          completionScope.quoteRunId,
          jobId,
          uniqueFileName,
        ].join("/")
      : `manual-quotes/${jobId}/${uniqueFileName}`;

    const { error: storageError } = await supabase.storage
      .from("quote-artifacts")
      .upload(storagePath, file, {
        upsert: false,
        contentType: file.type || undefined,
      });

    if (storageError) {
      if (completionScope && uploadedArtifacts.length > 0) {
        try {
          await removeUnregisteredManualQuoteEvidence(uploadedArtifacts);
        } catch {
          // Preserve the upload failure. The short-lived orphan cleanup policy
          // remains the final server-side boundary for any partial upload.
        }
      }

      throw storageError;
    }

    uploadedArtifacts.push({
      artifactType: "uploaded_evidence",
      storageBucket: "quote-artifacts",
      storagePath,
      metadata: {
        originalName: file.name,
        mimeType: file.type || null,
        sizeBytes: file.size,
        uploadedAt: new Date().toISOString(),
      } satisfies Json,
    });
  }

  return uploadedArtifacts;
}

export async function removeUnregisteredManualQuoteEvidence(
  artifacts: ManualQuoteArtifactInput[],
): Promise<void> {
  const storagePaths = artifacts
    .filter((artifact) => artifact.storageBucket === "quote-artifacts")
    .map((artifact) => artifact.storagePath);

  if (storagePaths.length === 0) {
    return;
  }

  const { error } = await supabase.storage
    .from("quote-artifacts")
    .remove(storagePaths);

  if (error) {
    throw error;
  }
}
