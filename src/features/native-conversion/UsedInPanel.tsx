import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { cn } from "@/lib/utils";
import { resolveUsedIn, useUsedIn } from "./use-used-in";

const micro = "font-mono text-[10px] font-medium uppercase tracking-[0.1em]";

/** The part page's "Used in": every assembly whose conversion references this part's job. */
export function UsedInPanel({ jobId, namesByJobId, enabled, className }: Readonly<{
  jobId: string;
  /** Display names for the jobs the viewer can read. */
  namesByJobId: ReadonlyMap<string, string>;
  enabled: boolean;
  className?: string;
}>) {
  const headingId = useId();
  const query = useUsedIn(jobId, enabled);
  const assemblies = useMemo(() => resolveUsedIn(query.data ?? [], namesByJobId), [query.data, namesByJobId]);
  let body;
  if (query.isError) {
    body = <p role="alert" className="text-paper-muted">Couldn't load the assemblies that use this part.</p>;
  } else if (!query.data) {
    body = <p role="status" className="text-paper-muted">Checking assemblies…</p>;
  } else if (assemblies.length === 0) {
    body = <p className="text-paper-muted">Not used in any assembly yet.</p>;
  } else {
    body = (
      <ul>
        {assemblies.map((assembly) => (
          <li key={assembly.jobId} className="border-t border-paper-hairline py-2 first:border-t-0">
            <Link
              to={withLocalFixtureContext(`/assemblies/${assembly.jobId}`)}
              className="break-words font-medium underline-offset-2 hover:text-paper-red hover:underline"
            >
              {assembly.name}
            </Link>
            <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-paper-muted">
              {assembly.configuration ? <span>Configuration · {assembly.configuration}</span> : null}
              {assembly.instances !== null ? <span>×{assembly.instances}</span> : null}
              {assembly.dropped ? <span className="text-paper-red">Not in 3D view</span> : null}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0 rounded-[2px] border border-paper-hairline", className)}>
      <div className="border-b border-paper-hairline px-4 py-2.5">
        <h2 id={headingId} className={cn(micro, "text-paper-muted")}>Used in</h2>
        <p className="mt-1 text-xs text-paper-muted">A part exists once. Every assembly that uses it shares these quotes.</p>
      </div>
      <div className="px-4 py-3 text-sm">{body}</div>
    </section>
  );
}
