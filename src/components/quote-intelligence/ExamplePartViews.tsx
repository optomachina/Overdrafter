import { useState } from "react";
import { Box, PanelTop, Square } from "lucide-react";
import iso from "@/assets/landing/bracket-iso.webp";
import front from "@/assets/landing/bracket-front.webp";
import top from "@/assets/landing/bracket-top.webp";
import { anonymousHomeExamplePart as part } from "./anonymous-home-example";

// All three projections come from one synthetic STEP solid. Never use customer assets here.
const views = [
  { label: "Iso", icon: Box, src: iso, description: "Isometric view of the milled aluminum bracket" },
  { label: "Front", icon: Square, src: front, description: "Front view showing the central bore and six bolt holes" },
  { label: "Top", icon: PanelTop, src: top, description: "Top view showing two slots and four mounting holes" },
];

export function ExamplePartViews() {
  const [view, setView] = useState(views[0]);
  return (
    <figure className="min-w-0 border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-border pl-3 sm:pl-5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">Sample part</span>
        <fieldset className="flex min-w-0">
          <legend className="sr-only">Part view</legend>
          {views.map((option) => (
            <button
              type="button"
              key={option.label}
              aria-pressed={view === option}
              onClick={() => setView(option)}
              className="flex min-h-11 items-center gap-2 border-l border-border px-3 font-mono text-xs hover:bg-accent focus-visible:outline-offset-[-3px] aria-pressed:bg-accent aria-pressed:text-accent-foreground aria-pressed:font-semibold lg:px-4"
            >
              <option.icon className="hidden size-4 lg:block" color={view === option ? "var(--accent-red)" : undefined} aria-hidden="true" />
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="relative">
        <img src={view.src} alt={view.description} width="1200" height="960"
          className="h-[clamp(240px,58vw,390px)] w-full object-contain px-3 pb-8 pt-4 md:h-[clamp(270px,29vw,400px)]" />
        <p className="absolute inset-x-3 bottom-3 flex flex-wrap justify-between gap-1 font-mono text-[10px] tracking-wider text-muted-foreground sm:inset-x-5 sm:text-[11px]">
          <span>124 × 80 × 83 mm</span>
          <span>{part.material}</span>
        </p>
      </div>
      <figcaption className="grid grid-cols-[minmax(0,1fr)_auto_auto] border-t border-border font-mono text-[11px] min-[350px]:text-xs">
        <div className="px-2 py-3 min-[350px]:px-3 lg:px-5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Part file</p>
          <p className="mt-1 font-semibold lg:text-sm">{part.cadFilename}</p>
        </div>
        <div className="border-l border-border px-2 py-3 min-[350px]:px-3 lg:px-5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Revision</p>
          <p className="mt-1 font-semibold lg:text-sm">{part.revision}</p>
        </div>
        <div className="border-l border-border px-2 py-3 min-[350px]:px-3 lg:px-5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Qty</p>
          <p className="mt-1 font-semibold lg:text-sm">{part.requestedQuantity}</p>
        </div>
      </figcaption>
    </figure>
  );
}
