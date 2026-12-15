import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { useImportedPartCollection } from "@/features/quotes/use-imported-part-collection";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FolderKanban, Search } from "lucide-react";
import { resolvePartPreviewSource, type PartPreviewResolution } from "@/features/quotes/part-preview-source";
import { PartThumbnail } from "@/components/PartThumbnail";
import { TrashMatchesLink } from "@/components/bulk/TrashMatchesLink";
import { useTrashMatchCount } from "@/features/trash/use-trash-match-count";
import { isAssemblyPart } from "@/features/quotes/part-structure";
import { BulkSelectList } from "@/components/bulk/BulkSelectList";
import { UnusedBadge, UnusedFilter } from "@/components/bulk/UnusedFilter";
import { usePartCollectionBulk } from "@/features/trash/use-part-collection-bulk";
import { ClientWorkspaceListFrame } from "@/components/quote-intelligence/ClientWorkspaceListFrame";
import {
  buildAppAwareHref,
  buildPartCollection,
  filterPartCollection,
  parseEngineeringQuery,
} from "@/features/quotes/quote-intelligence-view-model";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { summarizeLinkedPartQuotes } from "@/features/quotes/linked-part-quotes";
import {
  PART_QUOTE_FILTER_PARAM,
  filterPartsByQuoteState,
  parsePartQuoteFilter,
  type PartQuoteFilter,
} from "@/features/quotes/part-quote-filter";
import { useClientHomeController } from "@/features/quotes/use-client-home-controller";
import { useQuoteIntelligenceWorkspace } from "@/features/quotes/use-quote-intelligence-workspace";
import type { CadPreviewAssetRecord } from "@/features/quotes/types";
import {
  createCadPreviewSourceFromJobFile,
  isStepPreviewableFile,
  type CadPreviewSource,
} from "@/lib/cad-preview";

export type PartCollectionScope = "parts" | "assemblies";

const SCOPE_COPY: Record<
  PartCollectionScope,
  {
    bootstrapMessage: string;
    searchLabel: string;
    loading: string;
    loadError: string;
    emptyTitle: string;
    emptyDescription: string;
    noMatchTitle: string;
    noMatchDescription: string;
    needsQuoteEmpty: string;
    quotedEmpty: string;
  }
> = {
  parts: {
    bootstrapMessage: "Restoring your parts workspace.",
    searchLabel: "Search parts",
    loading: "Loading accessible parts…",
    loadError: "Parts could not be loaded.",
    emptyTitle: "No parts yet",
    emptyDescription: "Upload a part package to add accessible artifacts.",
    noMatchTitle: "No matching parts",
    noMatchDescription: "Change the search or upload a part package to add accessible artifacts.",
    needsQuoteEmpty: "No parts need a quote.",
    quotedEmpty: "No quoted parts yet.",
  },
  assemblies: {
    bootstrapMessage: "Restoring your assemblies workspace.",
    searchLabel: "Search assemblies",
    loading: "Loading assemblies…",
    loadError: "Assemblies could not be loaded.",
    emptyTitle: "No assemblies yet",
    emptyDescription: "Upload an assembly with its parts to see it here.",
    noMatchTitle: "No matching assemblies",
    noMatchDescription: "Change the search or upload an assembly with its parts.",
    needsQuoteEmpty: "No assemblies need a quote.",
    quotedEmpty: "No quoted assemblies yet.",
  },
};

// The Library is one destination over every item; Parts and Assemblies are its type filters (OVD-1258).
const LIBRARY_TYPES: ReadonlyArray<{ scope: PartCollectionScope; href: string; label: string }> = [
  { scope: "parts", href: "/parts", label: "Parts" },
  { scope: "assemblies", href: "/assemblies", label: "Assemblies" },
];

const QUOTE_FILTERS: Array<{ value: PartQuoteFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "needs", label: "Needs quote" },
  { value: "quoted", label: "Quoted" },
];

function PartPreview({
  asset,
  kind,
  source,
  state,
}: Readonly<{
  asset: CadPreviewAssetRecord | null;
  kind: "part" | "project_group";
  source: CadPreviewSource | null | undefined;
  state?: PartPreviewResolution["kind"];
}>) {
  if (kind === "project_group") {
    return (
      <>
        <FolderKanban className="h-7 w-7" aria-hidden="true" />
        <span className="sr-only">Project group</span>
      </>
    );
  }

  return <PartThumbnail asset={asset} source={source} state={state} />;
}

// Matches the sidebar's hover intent, so sweeping the pointer across the list does not
// prefetch every row it passes over.
const ROW_PREFETCH_DELAY_MS = 75;

/**
 * Prefetches one row's detail page when the pointer rests on it or it takes focus, instead of
 * warming several part and project pages on landing (OVD-1033 P2-11).
 */
function useRowPrefetch(prefetch: (kind: "part" | "project_group", id: string) => void) {
  const pendingRef = useRef<{ key: string; timeoutId: number } | null>(null);
  const prefetchRef = useRef(prefetch);
  prefetchRef.current = prefetch;

  const cancel = useCallback(() => {
    if (pendingRef.current) {
      window.clearTimeout(pendingRef.current.timeoutId);
      pendingRef.current = null;
    }
  }, []);

  const schedule = useCallback(
    (kind: "part" | "project_group", id: string) => {
      const key = `${kind}:${id}`;

      if (pendingRef.current?.key === key) {
        return;
      }

      cancel();
      const timeoutId = window.setTimeout(() => {
        pendingRef.current = null;
        prefetchRef.current(kind, id);
      }, ROW_PREFETCH_DELAY_MS);
      pendingRef.current = { key, timeoutId };
    },
    [cancel],
  );

  useEffect(() => cancel, [cancel]);

  return { schedule, cancel };
}

function formatUpdatedAt(value: string | null): string {
  if (!value) {
    return "Update unavailable";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Update unavailable"
    : `Updated ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date)}`;
}

/** One list over the part collection: assemblies (see `isAssemblyPart`) on /assemblies, everything else on /parts. */
export function PartCollectionPage({ scope }: Readonly<{ scope: PartCollectionScope }>) {
  const copy = SCOPE_COPY[scope];
  const controller = useClientHomeController({ warmWorkspaceNavigation: false });
  const rowPrefetch = useRowPrefetch((kind, id) =>
    kind === "part" ? controller.prefetchPart(id) : controller.prefetchProject(id),
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const showPurchased = searchParams.get("purchased") === "show";
  const appMode = searchParams.get("app") === "ios" ? "ios" : null;
  const requestedQuoteFilter = parsePartQuoteFilter(searchParams.get(PART_QUOTE_FILTER_PARAM));
  const setQuoteFilter = (next: PartQuoteFilter) =>
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (next === "all") params.delete(PART_QUOTE_FILTER_PARAM);
      else params.set(PART_QUOTE_FILTER_PARAM, next);
      return params;
    }, { replace: true });
  const [query, setQuery] = useState("");
  const archivedJobs = useMemo(() => controller.archivedJobsQuery.data?.filter((entry) =>
    isAssemblyPart(entry) === (scope === "assemblies"),
  ), [controller.archivedJobsQuery.data, scope]);
  const trashMatchCount = useTrashMatchCount(archivedJobs, undefined, query);
  const parsedQuery = useMemo(() => parseEngineeringQuery(query), [query]);
  const jobIds = useMemo(() => controller.accessibleJobs.map((job) => job.id), [controller.accessibleJobs]);
  const quoteWorkspace = useQuoteIntelligenceWorkspace(
    jobIds,
    Boolean(controller.user),
    controller.workspaceAccessScope,
  );
  const cadPreviewSourcesByJobId = useMemo(() => {
    const sources = new Map<string, ReturnType<typeof createCadPreviewSourceFromJobFile>>();

    (quoteWorkspace.workspaceQuery.data ?? []).forEach((item) => {
      const primaryCadFile = item.part?.cadFile;
      const cadFile =
        primaryCadFile && isStepPreviewableFile(primaryCadFile.original_name)
          ? primaryCadFile
          : item.files.find(
              (file) => file.file_kind === "cad" && isStepPreviewableFile(file.original_name),
            );

      if (cadFile) {
        sources.set(item.job.id, createCadPreviewSourceFromJobFile(cadFile));
      }
    });

    return sources;
  }, [quoteWorkspace.workspaceQuery.data]);
  const cadPreviewAssetsByJobId = useMemo(() => {
    const assets = new Map<string, CadPreviewAssetRecord>();

    (quoteWorkspace.workspaceQuery.data ?? []).forEach((item) => {
      if (item.part?.cadPreview) {
        assets.set(item.job.id, item.part.cadPreview);
      }
    });

    return assets;
  }, [quoteWorkspace.workspaceQuery.data]);
  const cadPreviewSourcesByFileId = useMemo(() => {
    const sources = new Map<string, CadPreviewSource>();
    for (const item of quoteWorkspace.workspaceQuery.data ?? []) {
      const nativeIds = new Set(item.files.filter((file) => /\.(sldprt|sldasm)$/i.test(file.original_name)).map((file) => file.id));
      for (const file of item.files) {
        if (!isStepPreviewableFile(file.original_name)) continue;
        const source = createCadPreviewSourceFromJobFile(file);
        sources.set(file.id, source);
        // Only native conversions replace their source; split STEP children also point at their package.
        if (file.derived_from_job_file_id && nativeIds.has(file.derived_from_job_file_id)) {
          sources.set(file.derived_from_job_file_id, source);
        }
      }
    }
    return sources;
  }, [quoteWorkspace.workspaceQuery.data]);
  const importedCollection = useImportedPartCollection(jobIds, Boolean(controller.user), controller.workspaceAccessScope);
  const projects = useMemo(
    () =>
      controller.sidebarProjects.map((project) => ({
        id: project.id,
        name: project.name,
        partCount: project.partCount,
        updatedAt: project.updatedAt,
      })),
    [controller.sidebarProjects],
  );
  const collection = useMemo(
    () =>
      buildPartCollection({
        jobs: controller.accessibleJobs,
        summariesByJobId: controller.summariesByJobId,
        projects,
        projectIdsByJobId: controller.navigationModel.partToProjectIds,
        metadataByJobId: quoteWorkspace.metadataByJobId,
        appMode,
        importedAssemblies: importedCollection.data,
      }),
    [
      appMode,
      importedCollection.data,
      controller.accessibleJobs,
      controller.navigationModel.partToProjectIds,
      controller.summariesByJobId,
      projects,
      quoteWorkspace.metadataByJobId,
    ],
  );
  // Quote state comes only from the workspace rows already loaded for this list.
  const quoteStateReady = jobIds.length === 0 || Boolean(quoteWorkspace.workspaceQuery.data);
  const quotedJobIds = useMemo(
    () => summarizeLinkedPartQuotes(quoteWorkspace.workspaceQuery.data ?? []),
    [quoteWorkspace.workspaceQuery.data],
  );
  // Until quote data loads, only All can be answered; the URL keeps the requested filter for when it does.
  const quoteFilter = quoteStateReady ? requestedQuoteFilter : "all";
  const quoteFilterUnavailableTitle = quoteStateReady
    ? undefined
    : quoteWorkspace.workspaceQuery.isError
      ? "Quote data could not be loaded, so quote filters are unavailable."
      : "Checking quotes…";
  const [showUnusedOnly, setShowUnusedOnly] = useState(false);
  const bulk = usePartCollectionBulk({
    scope,
    collection,
    workspaceItems: quoteWorkspace.workspaceQuery.data,
    projectIdsByJobId: controller.navigationModel.partToProjectIds,
    onCreateProject: controller.handleCreateProjectFromSelection,
  });
  const rows = useMemo(
    () =>
      filterPartsByQuoteState(filterPartCollection(collection, scope, parsedQuery), quoteFilter, quotedJobIds)
        .filter((row) => scope !== "parts" || showPurchased || !row.purchased)
        .filter((row) => !showUnusedOnly || bulk.unusedIds.has(row.id))
        .map(bulk.toBulkRow),
    [bulk.toBulkRow, bulk.unusedIds, collection, scope, parsedQuery, quoteFilter, quotedJobIds, showUnusedOnly, showPurchased],
  );

  function renderParts() {
    const isLoading =
      controller.accessibleJobsQuery.isLoading || importedCollection.isPending ||
      (jobIds.length > 0 && quoteWorkspace.workspaceQuery.isLoading);

    if (isLoading) {
      return (
        <p className="border-b border-paper-hairline py-12 text-center text-body-sm text-paper-muted" role="status">
          {copy.loading}
        </p>
      );
    }

    // Assembly classification reads the workspace file metadata, so a failed metadata read
    // must not fall through to an empty Assemblies list or assemblies listed as parts.
    const failedQuery = controller.accessibleJobsQuery.isError
      ? controller.accessibleJobsQuery
      : jobIds.length > 0 && quoteWorkspace.workspaceQuery.isError
        ? quoteWorkspace.workspaceQuery
        : null;

    if (failedQuery) {
      return (
        <div className="border-b border-paper-hairline py-12 text-center" role="alert">
          <p className="text-body-sm">{copy.loadError}</p>
          <button
            type="button"
            onClick={() => void failedQuery.refetch()}
            className="mt-4 min-h-11 border border-paper-ink px-4 text-[12px] font-semibold"
          >
            Try again
          </button>
        </div>
      );
    }

    const isFiltered = query.trim().length > 0 || showUnusedOnly;

    if (rows.length === 0) {
      if (!isFiltered && quoteFilter !== "all") {
        return (
          <div className="border-b border-paper-hairline py-14 text-center">
            <p className="font-display text-subsection">
              {quoteFilter === "needs" ? copy.needsQuoteEmpty : copy.quotedEmpty}
            </p>
          </div>
        );
      }

      return (
        <div className="border-b border-paper-hairline py-14 text-center">
          <p className="font-display text-subsection">{isFiltered ? copy.noMatchTitle : copy.emptyTitle}</p>
          <p className="mx-auto mt-2 max-w-lg text-body-sm text-paper-muted">
            {isFiltered ? copy.noMatchDescription : copy.emptyDescription}
          </p>
        </div>
      );
    }

    return (
      <BulkSelectList
        items={rows}
        noun={bulk.noun}
        isFiltered={isFiltered}
        onDelete={bulk.onDelete}
        getDeleteWarning={bulk.getDeleteWarning}
        projects={projects}
        onAddToProject={bulk.onAddToProject}
        onCreateProject={bulk.onCreateProject}
        renderRow={(row) => {
          const previewSource = row.kind === "part" ? row.previewJobFileId
            ? cadPreviewSourcesByFileId.get(row.previewJobFileId)
            : cadPreviewSourcesByJobId.get(row.id) : null;
          const previewAsset = row.kind === "part" ? row.importedPreview ?? cadPreviewAssetsByJobId.get(row.id) ?? null : null;

          const files = (quoteWorkspace.workspaceQuery.data ?? []).flatMap((item) => item.files);
          const resolution = resolvePartPreviewSource({ fileId: row.kind === "part" ? row.previewJobFileId ?? (quoteWorkspace.workspaceQuery.data ?? []).find((item) => item.job.id === row.id)?.part?.cadFile?.id : null, files, asset: previewAsset, fallbackSource: previewSource, sourcesByFileId: cadPreviewSourcesByFileId });

          return (
            <div>
            <Link
              data-control-id={row.isAssembly ? "assembly-row" : row.importedItemId ? "imported-part-row" : "made-part-row"}
              to={withLocalFixtureContext(row.href)}
              onMouseEnter={() => rowPrefetch.schedule(row.kind, row.sourceJobId ?? row.id)}
              onMouseLeave={rowPrefetch.cancel}
              onFocus={() => rowPrefetch.schedule(row.kind, row.sourceJobId ?? row.id)}
              onBlur={rowPrefetch.cancel}
              className="group grid min-h-[92px] grid-cols-[64px_minmax(0,1fr)] gap-4 py-4 transition-colors hover:bg-paper-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red sm:grid-cols-[72px_minmax(0,1fr)_auto]"
            >
              <span className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-[2px] border border-paper-hairline bg-paper-surface text-paper-muted sm:h-[72px] sm:w-[72px]">
                <PartPreview asset={previewAsset} kind={row.kind} source={resolution.source} state={resolution.kind} />
              </span>
              <span className="min-w-0">
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="truncate font-display text-[16px] font-bold">{row.title}</span>
                  <span className="font-mono text-[10px] uppercase text-paper-red">{row.statusLabel}</span>
                  {bulk.unusedIds.has(row.id) ? <UnusedBadge /> : null}
                </span>
                <span className="mt-1 line-clamp-2 block text-[12px] text-paper-muted">{row.description}</span>
                <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] uppercase text-paper-muted">
                  {row.reference ? <span>{row.reference}{row.revision ? ` · Rev ${row.revision}` : ""}</span> : null}
                  {row.quantity ? <span>Qty {row.quantity}</span> : null}
                  {row.partCount !== null ? <span>{row.partCount} parts</span> : null}
                  {row.material ? <span>{row.material}</span> : null}
                  {row.finish ? <span>{row.finish}</span> : null}
                  {row.process ? <span>{row.process}</span> : null}
                  {row.projectNames.length > 0 ? <span>{row.projectNames.join(", ")}</span> : null}
                </span>
                {row.matchExplanations.length > 0 ? (
                  <span className="mt-2 flex flex-wrap gap-2">
                    {row.matchExplanations.map((explanation) => (
                      <span key={`${explanation.label}:${explanation.value ?? ""}`} className="rounded-[2px] border border-paper-hairline px-2 py-1 text-[10px] text-paper-muted">
                        {explanation.label}{explanation.value ? ` · ${explanation.value}` : ""}
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
              <span className="hidden self-center pr-3 font-mono text-[10px] uppercase text-paper-muted sm:block">
                {formatUpdatedAt(row.updatedAt)}
              </span>
            </Link>
            {row.assemblyLinks?.length ? <div className="flex flex-wrap gap-3 pb-3 pl-20 text-xs text-paper-muted" aria-label={`Assemblies using ${row.title}`}>
              {row.assemblyLinks.map((assembly) => <Link key={assembly.href} to={withLocalFixtureContext(assembly.href)} className="underline underline-offset-2">{assembly.title}</Link>)}
            </div> : null}
            </div>
          );
        }}
      />
    );
  }

  return (
    <ClientWorkspaceListFrame controller={controller} title="Library" bootstrapMessage={copy.bootstrapMessage}>
      <div className="border-b border-paper-hairline pb-5">
        <nav aria-label="Item type" className="mb-4 inline-flex w-fit rounded-[2px] border border-paper-hairline">
          {LIBRARY_TYPES.map((type) => (
            <Link
              key={type.scope}
              to={withLocalFixtureContext(buildAppAwareHref(type.href, appMode))}
              aria-current={scope === type.scope ? "page" : undefined}
              className={`grid min-h-11 place-items-center border-r border-paper-hairline px-4 font-mono text-[11px] font-medium uppercase tracking-[0.08em] last:border-r-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red ${
                scope === type.scope ? "bg-paper-ink text-paper" : "bg-paper-surface text-paper-muted hover:text-paper-ink"
              }`}
            >
              {type.label}
            </Link>
          ))}
        </nav>
        <label className="block">
          <span className="mb-2 block font-mono text-micro uppercase text-paper-muted">{copy.searchLabel}</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-paper-muted" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Try 6061, Ø12 mm, anodized, or a part reference"
              className="h-12 w-full rounded-[2px] border border-paper-hairline bg-paper-surface pl-10 pr-3 text-[14px] outline-none transition-colors placeholder:text-paper-muted focus:border-paper-red focus:ring-1 focus:ring-paper-red"
            />
          </span>
        </label>
        <TrashMatchesLink count={trashMatchCount} query={query} />
        <div className="mt-3 inline-flex w-fit rounded-[2px] border border-paper-hairline" role="group" aria-label="Quote state">
          {QUOTE_FILTERS.map((option) => {
            const unavailable = option.value !== "all" && !quoteStateReady;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={quoteFilter === option.value}
                disabled={unavailable}
                title={unavailable ? quoteFilterUnavailableTitle : undefined}
                onClick={() => setQuoteFilter(option.value)}
                className={`min-h-11 border-r border-paper-hairline px-4 text-[12px] font-medium last:border-r-0 disabled:cursor-not-allowed disabled:opacity-50 ${
                  quoteFilter === option.value ? "bg-paper-ink text-paper" : "bg-paper-surface text-paper-muted hover:text-paper-ink"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {scope === "parts" && isCadPackageImportEnabled() ? (
          <button type="button" aria-pressed={showPurchased}
            onClick={() => setSearchParams((current) => {
              const params = new URLSearchParams(current);
              if (showPurchased) params.delete("purchased"); else params.set("purchased", "show");
              return params;
            }, { replace: true })}
            className="ml-3 min-h-11 rounded-[2px] border border-paper-hairline px-3 text-xs text-paper-muted aria-pressed:bg-paper-ink aria-pressed:text-paper">
            Show purchased
          </button>
        ) : null}
        {scope === "parts" ? <UnusedFilter checked={showUnusedOnly} onChange={setShowUnusedOnly} /> : null}
      </div>

      {parsedQuery.chips.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-paper-hairline py-3" aria-label="Query interpretations">
          <span className="font-mono text-[10px] uppercase text-paper-muted">Interpreted as</span>
          {parsedQuery.chips.map((chip) => (
            <span key={chip.id} className="rounded-[2px] border border-paper-red px-2 py-1 font-mono text-[11px] text-paper-red">
              {chip.label}
            </span>
          ))}
        </div>
      ) : null}

      {importedCollection.isError ? (
        <div className="border-b border-paper-hairline py-12 text-center" role="alert">
          <p className="text-body-sm">Imported parts and assemblies could not be loaded. Existing jobs are still available.</p>
          <button type="button" onClick={() => void importedCollection.refetch()}
            className="mt-4 min-h-11 border border-paper-ink px-4 text-[12px] font-semibold">
            Try again
          </button>
        </div>
      ) : null}
      {renderParts()}
    </ClientWorkspaceListFrame>
  );
}

export default function ClientParts() {
  return <PartCollectionPage scope="parts" />;
}
