import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AnonymousHomeLanding } from "./AnonymousHomeLanding";

describe("AnonymousHomeLanding", () => {
  it("uses the CAD-first headline without the obsolete launch-scope copy", () => {
    render(<AnonymousHomeLanding onSignIn={vi.fn()} onSignUp={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "CAD In Parts Out" })).toBeInTheDocument();
    expect(screen.getAllByText(/free, invitation-only Founding Beta/i)).not.toHaveLength(0);
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Get started free" })).not.toBeInTheDocument();
    expect(screen.getByText("Founding Beta collection · planned")).toBeInTheDocument();
    expect(screen.queryByText(/files in/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/launch scope/i)).not.toBeInTheDocument();
  });

  it("previews another price without silently changing the decision record", () => {
    render(<AnonymousHomeLanding onSignIn={vi.fn()} onSignUp={vi.fn()} />);
    const workflow = within(screen.getByRole("region", { name: "How it works" }));
    const apex = screen.getByRole("button", { name: "Select Apex CNC example" });
    fireEvent.focus(apex);
    expect(screen.getByRole("heading", { name: "Apex CNC" })).toBeInTheDocument();
    expect(workflow.getByText("Mesa Precision")).toBeInTheDocument();
    fireEvent.click(apex);
    fireEvent.blur(apex);
    expect(apex).toHaveAttribute("aria-pressed", "true");
    expect(workflow.getByText("Apex CNC")).toBeInTheDocument();
    expect(workflow.getByText("$487.00 · 12 working days")).toBeInTheDocument();
    expect(workflow.queryByText("Mesa Precision")).not.toBeInTheDocument();
  });

  it("switches the sample projection without changing the part or requesting a file", () => {
    render(<AnonymousHomeLanding onSignIn={vi.fn()} onSignUp={vi.fn()} />);
    const views = within(screen.getByRole("group", { name: "Part view" }));
    for (const label of ["Front", "Top", "Iso"]) {
      const view = views.getByRole("button", { name: label });
      fireEvent.click(view);
      expect(view).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("img", { name: new RegExp("^" + label, "i") })).toBeVisible();
    }
    expect(screen.getByRole("figure")).toHaveTextContent("FLT-BRACKET-01.step");
  });
});
