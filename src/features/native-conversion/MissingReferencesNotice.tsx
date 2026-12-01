import { cn } from "@/lib/utils";

/**
 * A SOLIDWORKS assembly converts with only the referenced files uploaded to the same project.
 * Missing components are dropped from the STEP, so the tree, BOM and 3D view are partial.
 */
export function MissingReferencesNotice({ names, className }: Readonly<{ names: readonly string[]; className?: string }>) {
  const count = names.length;
  return (
    <div role="status" className={cn("rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs", className)}>
      <p className="font-medium">
        Incomplete assembly: {count} referenced {count === 1 ? "file was" : "files were"} not found in this project
      </p>
      <p className="mt-1 text-muted-foreground">
        SOLIDWORKS left {count === 1 ? "it" : "them"} out of the 3D view, components and BOM.
      </p>
      <ul className="mt-1 list-disc pl-4">
        {names.map((name) => <li key={name} className="break-all">{name}</li>)}
      </ul>
    </div>
  );
}
