import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DroppedReferencesNotice } from "./DroppedReferencesNotice";

describe("DroppedReferencesNotice", () => {
  it("names the configuration and each dropped part with its reason", () => {
    render(<DroppedReferencesNotice configuration="SheetMetal-Rivet" references={[
      { name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 },
      { name: "Dolly Frame Weldment TS1.5.SLDPRT", reason: "suppressed", instances: 1 },
      { name: "Keepout.SLDPRT", reason: "excluded", instances: 1 },
      { name: "Bracket.SLDPRT", reason: "failed_load", instances: 2 },
    ]} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Not in the 3D view: 4 parts left out of configuration SheetMetal-Rivet");
    expect(screen.getByText("Dolly Deck HDPE.SLDPRT: suppressed in this configuration")).toBeInTheDocument();
    expect(screen.getByText("Dolly Frame Weldment TS1.5.SLDPRT: suppressed in this configuration")).toBeInTheDocument();
    expect(screen.getByText("Keepout.SLDPRT: envelope, not exported")).toBeInTheDocument();
    expect(screen.getByText("Bracket.SLDPRT: SOLIDWORKS couldn't load it")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("uses the singular and the export when the configuration is unknown", () => {
    render(<DroppedReferencesNotice configuration={null} references={[{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }]} />);
    expect(screen.getByRole("status")).toHaveTextContent("Not in the 3D view: 1 part left out of the export");
  });
});
