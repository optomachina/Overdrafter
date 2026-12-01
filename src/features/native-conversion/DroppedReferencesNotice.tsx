import { cn } from "@/lib/utils";
import type { DropReason, DroppedReference } from "./use-native-conversion";

const reasonText: Record<DropReason, string> = {
  suppressed: "suppressed in this configuration",
  excluded: "envelope, not exported",
  failed_load: "SOLIDWORKS couldn't load it",
};

/**
 * Referenced files that were uploaded and found, but contribute no geometry to the STEP in the exported
 * configuration (suppressed, envelope, or not loaded), so they are absent from the 3D view.
 */
export function DroppedReferencesNotice({ references, configuration, className }: Readonly<{
  references: readonly DroppedReference[];
  configuration: string | null;
  className?: string;
}>) {
  const count = references.length;
  return (
    <div role="status" className={cn("rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs", className)}>
      <p className="font-medium">
        Not in the 3D view: {count} {count === 1 ? "part is" : "parts are"} turned off in {configuration ? `configuration ${configuration}` : "the exported configuration"}
      </p>
      <ul className="mt-1 list-disc pl-4">
        {references.map((reference) => (
          <li key={reference.name} className="break-all">{reference.name}: {reasonText[reference.reason]}</li>
        ))}
      </ul>
    </div>
  );
}
