import { Link, useSearchParams } from "react-router-dom";
import { FolderOpen } from "lucide-react";
import { ClientWorkspaceListFrame } from "@/components/quote-intelligence/ClientWorkspaceListFrame";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { buildAppAwareHref } from "@/features/quotes/quote-intelligence-view-model";
import { useClientHomeController } from "@/features/quotes/use-client-home-controller";
import { BulkSelectList, type BulkDeleteWarning } from "@/components/bulk/BulkSelectList";
import { useTrashActions } from "@/features/trash/use-trash-actions";

const PROJECT_NOUN = { one: "project", many: "projects" };
// api_archive_project also trashes parts that are in no other live project; restoring brings them back.
const PROJECT_DELETE_NOTE: BulkDeleteWarning = {
  title: "Parts go with their project",
  body: "Parts that are only in these projects move to Trash with them. Parts also in another project stay.",
  lines: [],
};

function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) {
    return "Update unavailable";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Update unavailable"
    : `Updated ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date)}`;
}

export default function ClientProjects() {
  const controller = useClientHomeController({ warmWorkspaceNavigation: false });
  const [searchParams] = useSearchParams();
  const appMode = searchParams.get("app") === "ios" ? "ios" : null;
  const projects = controller.sidebarProjects;
  const { moveToTrash } = useTrashActions();

  function renderProjects() {
    if (controller.accessibleProjectsQuery.isLoading || controller.accessibleJobsQuery.isLoading) {
      return (
        <p className="border-b border-paper-hairline py-12 text-center text-body-sm text-paper-muted" role="status">
          Loading projects…
        </p>
      );
    }

    if (controller.accessibleProjectsQuery.isError || controller.accessibleJobsQuery.isError) {
      return (
        <div className="border-b border-paper-hairline py-12 text-center" role="alert">
          <p className="text-body-sm">Projects could not be loaded.</p>
          <button
            type="button"
            onClick={() => {
              if (controller.accessibleProjectsQuery.isError) {
                void controller.accessibleProjectsQuery.refetch();
              }
              if (controller.accessibleJobsQuery.isError) {
                void controller.accessibleJobsQuery.refetch();
              }
            }}
            className="mt-4 min-h-11 border border-paper-ink px-4 text-[12px] font-semibold"
          >
            Try again
          </button>
        </div>
      );
    }

    if (projects.length === 0) {
      return (
        <div className="border-b border-paper-hairline py-14 text-center">
          <p className="font-display text-subsection">No projects yet</p>
          <p className="mx-auto mt-2 max-w-lg text-body-sm text-paper-muted">
            Upload a group of parts to start a project automatically.
          </p>
          <button
            type="button"
            onClick={controller.newJobFilePicker.openFilePicker}
            className="mt-4 min-h-11 border border-paper-ink px-4 text-[12px] font-semibold"
          >
            Upload parts
          </button>
        </div>
      );
    }

    return (
      <BulkSelectList
        items={projects}
        noun={PROJECT_NOUN}
        isFiltered={false}
        onDelete={(items) =>
          moveToTrash(
            { jobIds: [], projectIds: items.map((item) => item.id) },
            `${items.length} ${items.length === 1 ? "project" : "projects"}`,
          )
        }
        getDeleteWarning={() => PROJECT_DELETE_NOTE}
        renderRow={(project) => (
          <Link
            to={withLocalFixtureContext(buildAppAwareHref(`/projects/${project.id}`, appMode))}
            className="group grid min-h-[92px] grid-cols-[64px_minmax(0,1fr)] gap-4 py-4 transition-colors hover:bg-paper-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red sm:grid-cols-[72px_minmax(0,1fr)_auto]"
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-[2px] border border-paper-hairline bg-paper-surface text-paper-muted sm:h-[72px] sm:w-[72px]">
              <FolderOpen className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span className="min-w-0 self-center">
              <span className="block truncate font-display text-[16px] font-bold">{project.name}</span>
              <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-micro uppercase text-paper-muted">
                <span>{project.partCount === 1 ? "1 part" : `${project.partCount} parts`}</span>
                <span className="sm:hidden">{formatUpdatedAt(project.updatedAt)}</span>
              </span>
            </span>
            <span className="hidden self-center pr-3 font-mono text-micro uppercase text-paper-muted sm:block">
              {formatUpdatedAt(project.updatedAt)}
            </span>
          </Link>
        )}
      />
    );
  }

  return (
    <ClientWorkspaceListFrame controller={controller} title="Projects" bootstrapMessage="Restoring your projects.">
      <p className="border-b border-paper-hairline pb-5 text-body-sm text-paper-muted">
        A project is a job you share and deliver. Assemblies and parts live inside it.
      </p>
      {renderProjects()}
    </ClientWorkspaceListFrame>
  );
}
