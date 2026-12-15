import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useId, useMemo, useState } from "react";
import type { OcctReadResult } from "occt-import-js";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { buildCostedBom, type CostedBomLine } from "./costed-bom";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function BomRow({ line }: Readonly<{ line: CostedBomLine }>) {
  const { classification, catalog, shouldCost } = line;
  return (
    <TableRow>
      <TableCell>
        {line.name}
        {line.configuration && <div className="text-muted-foreground">{line.configuration}</div>}
      </TableCell>
      <TableCell>{line.quantityPerBuild}</TableCell>
      <TableCell>{line.quantity}</TableCell>
      <TableCell title={classification.reason}>
        <Badge variant="secondary">{classification.class}</Badge>
        <span className="sr-only">: {classification.reason}</span>
      </TableCell>
      <TableCell>{classification.process?.replace(/_/g, " ") ?? "—"}</TableCell>
      <TableCell>
        {classification.class === "hardware" && catalog ? (
          <>
            <a className="underline" href={catalog.url} target="_blank" rel="noreferrer">
              {catalog.partNumber}
            </a>
            <div>{catalog.unitPriceUsd == null ? "Price needs review" : `${usd.format(catalog.unitPriceUsd)} ea`}</div>
          </>
        ) : "—"}
      </TableCell>
      {[1, 10, 100].map((quantity) => {
        const cost = shouldCost?.byQuantity.find((item) => item.quantity === quantity)?.unitUsd;
        return <TableCell key={quantity}>{cost == null ? "—" : usd.format(cost)}</TableCell>;
      })}
      <TableCell>{classification.class === "make" ? "Not requested" : "—"}</TableCell>
    </TableRow>
  );
}

export function CostedBomDialog({ result, open, onOpenChange, excludedGroups }: Readonly<{
  result: OcctReadResult;
  excludedGroups?: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>) {
  const [builds, setBuilds] = useState(1);
  const [input, setInput] = useState("1");
  const inputId = useId();
  const errorId = useId();
  const valid = /^\d+$/.test(input) && Number.isSafeInteger(Number(input)) && Number(input) >= 1;
  const bom = useMemo(() => buildCostedBom(result, builds, excludedGroups), [result, builds, excludedGroups]);
  const assumptions = [...new Set(bom.lines.flatMap((line) => line.shouldCost?.assumptions ?? []))];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Costed BOM</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor={inputId}>Builds</Label>
            <Input
              id={inputId}
              className="w-32"
              type="number"
              min={1}
              step={1}
              value={input}
              aria-invalid={!valid}
              aria-describedby={!valid ? errorId : undefined}
              onChange={(event) => {
                const value = event.target.value;
                setInput(value);
                if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 1)
                  setBuilds(Number(value));
              }}
            />
            {!valid && <p id={errorId} className={`text-sm ${STATUS_TONE.error}`}>Enter a whole number of 1 or more.</p>}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                {["Part", "Qty / build", "Total qty", "Type", "Process", "Catalog", "Should-cost @1", "Should-cost @10", "Should-cost @100", "Vendor quote"].map((heading) => (
                  <TableHead key={heading}>{heading}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>{bom.lines.map((line) => <BomRow key={line.key} line={line} />)}</TableBody>
          </Table>
          {bom.flags.length > 0 && (
            <section>
              <h3 className="font-semibold">Flags</h3>
              <ul className="list-disc pl-5">
                {bom.flags.map((flag, index) => (
                  <li key={`${flag.kind}-${flag.keys.join("-")}-${index}`}>
                    {flag.message}: {flag.keys.map((key) => bom.lines.find((line) => line.key === key)?.name ?? key).join(", ")}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="text-sm">
            <p>Hardware per build: {bom.totals.hardwareUsdPerBuild == null ? "needs price review" : usd.format(bom.totals.hardwareUsdPerBuild)}</p>
            <p>Should-cost per build at 1 / 10 / 100: {bom.totals.shouldCostUsdPerBuildAtQty.map((item) => usd.format(item.usd)).join(" / ")}</p>
          </div>
          <p className="text-sm text-muted-foreground">Estimates are heuristics (stock size + machining time). Hover a type for the reason.</p>
          <details className="text-sm">
            <summary className="cursor-pointer">Show assumptions</summary>
            <ul className="list-disc pl-5">{assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
          </details>
        </div>
      </DialogContent>
    </Dialog>
  );
}
