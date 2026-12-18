import { useState } from "react";
import { ArrowDown, ArrowRight, FileUp } from "lucide-react";
import { OverDrafterMark } from "@/components/OverDrafterMark";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/features/quotes/utils";
import { FOUNDING_BETA_POLICY_LINKS } from "@/lib/founding-beta-policy";
import { AnonymousQuoteChartShowcase } from "./AnonymousQuoteChartShowcase";
import { ExamplePartViews } from "./ExamplePartViews";
import { anonymousHomeDefaultQuote, anonymousHomeExamplePart as part } from "./anonymous-home-example";

type AnonymousHomeLandingProps = {
  readonly onSignIn: () => void;
  readonly onSignUp: () => void;
  readonly onUpload?: () => void;
  readonly isUploadDisabled?: boolean;
};

export function AnonymousHomeLanding({ onSignIn, onSignUp, onUpload, isUploadDisabled }: AnonymousHomeLandingProps) {
  const [selection, setSelection] = useState(anonymousHomeDefaultQuote);
  const steps = [
    {
      label: "01 / Upload",
      heading: "Drop your part package.",
      body: "Pair the STEP model with its PDF drawing by giving both files the same base name.",
      facts: [part.cadFilename, part.drawingFilename],
    },
    {
      label: "02 / Review",
      heading: "Specs pulled from your drawing.",
      body: "Check the material, finish and tolerances against the drawing before requesting a quote.",
      facts: [part.material, part.finish, part.tolerance],
    },
    {
      label: "03 / Source",
      heading: "Start with useful supplier direction.",
      body: "Review supplier matches and follow official RFQ links. Suppliers may require their own sign-in.",
      facts: ["CNC milling", "Founding Beta collection · planned"],
    },
    {
      label: "04 / Select",
      heading: "Compare and choose the best fit.",
      body: "See what you pay for a shorter lead time. In a project, your decision stays with the part.",
      facts: [selection.supplier, `${formatCurrency(selection.totalPriceUsd)} · ${selection.leadTimeBusinessDays} working days`],
    },
  ];

  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-[1312px] flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-8 lg:px-12">
          <a href="/" className="flex min-h-11 items-center gap-1.5 text-sm min-[350px]:text-base font-semibold tracking-tight sm:text-xl">
            <OverDrafterMark className="hidden size-7 min-[365px]:block sm:size-9" />
            OverDrafter
          </a>
          <nav aria-label="Main" className="hidden items-center gap-9 text-sm text-muted-foreground md:flex">
            <a href="#comparison" className="hover:text-foreground">Quote comparison</a>
            <a href="#workflow" className="hover:text-foreground">Workflow</a>
          </nav>
          <div className="ml-auto flex gap-1 sm:gap-3 md:ml-0">
            <Button variant="ghost" className="min-h-11 px-2 text-xs sm:px-4 sm:text-sm" onClick={onSignIn}>Sign in</Button>
            <Button variant="outline" className="min-h-11 px-2 text-xs sm:px-4 sm:text-sm" onClick={onSignUp}>Sign up for free</Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1312px] px-4 sm:px-8 lg:px-12">
        <section className="grid items-center gap-8 py-8 sm:py-12 md:grid-cols-[0.93fr_1.07fr] lg:grid-cols-[0.9fr_1.1fr] lg:gap-14">
          <div>
            <p className="mb-4 font-mono text-[11px] uppercase tracking-[0.13em] text-muted-foreground">
              Machined aluminum sourcing
            </p>
            <h1 className="font-display text-[clamp(48px,13vw,82px)] font-bold leading-[0.96] tracking-[-0.065em] md:text-[clamp(55px,6.7vw,94px)]">
              CAD In<br />
              <span className="text-paper-muted">Parts Out</span>
            </h1>
            <p className="mt-5 max-w-[490px] text-[15px] leading-relaxed text-muted-foreground sm:mt-6 lg:text-[17px]">
              Organize CAD files and drawings, review provider recommendations, and compare quote results. Automatic quoting is planned for the free, invitation-only Founding Beta.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-2 sm:mt-8 lg:gap-4">
              {onUpload ? (
                <Button className="min-h-12" onClick={onUpload} disabled={isUploadDisabled}>
                  <FileUp aria-hidden="true" /> Upload a part package
                </Button>
              ) : null}
              <Button variant={onUpload ? "outline" : "default"} className="min-h-12 px-2 text-xs min-[360px]:px-3 min-[360px]:text-sm lg:px-6" onClick={onSignUp}>
                Create account <ArrowRight aria-hidden="true" />
              </Button>
              {!onUpload ? (
                <Button asChild variant="outline" className="min-h-12 px-2 text-xs min-[360px]:text-sm lg:px-5">
                  <a href="#comparison">Try the example <ArrowDown aria-hidden="true" /></a>
                </Button>
              ) : null}
            </div>
          </div>
          <ExamplePartViews />
        </section>
        <AnonymousQuoteChartShowcase onGetStarted={onSignUp} selection={selection} onSelect={setSelection} />
        <section id="workflow" aria-labelledby="workflow-heading" className="py-12 sm:py-16">
          <h2 id="workflow-heading" className="mb-6 font-display text-3xl font-bold tracking-tight">How it works</h2>
          <div className="divide-y divide-border border-y border-border">
            {steps.map((step) => (
              <article key={step.label} className="grid gap-3 py-6 sm:grid-cols-[130px_1fr] lg:grid-cols-[180px_1fr_300px] lg:gap-10">
                <p className="pt-1 font-mono text-xs uppercase tracking-wider text-muted-foreground">{step.label}</p>
                <div>
                  <h3 className="font-semibold">{step.heading}</h3>
                  <p className="mt-1 max-w-lg text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </div>
                <div className="border-l border-border pl-4 font-mono text-xs leading-relaxed sm:col-start-2 lg:col-start-auto">
                  {step.facts.map((value) => <p key={value}>{value}</p>)}
                </div>
              </article>
            ))}
          </div>
        </section>
      </main>
      <footer className="mx-auto flex max-w-[1312px] flex-wrap gap-x-6 gap-y-3 px-4 pb-8 text-xs text-muted-foreground sm:px-8 lg:px-12">
        <span className="mr-auto">© 2026 OverDrafter</span>
        <a className="hover:underline" href={FOUNDING_BETA_POLICY_LINKS.terms}>Founding Beta Terms</a>
        <a className="hover:underline" href={FOUNDING_BETA_POLICY_LINKS.privacy}>Privacy &amp; data handling</a>
      </footer>
    </div>
  );
}
