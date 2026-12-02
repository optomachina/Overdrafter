import "@testing-library/jest-dom/vitest";
import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceUploadControl } from "./WorkspaceUploadControl";

describe("WorkspaceUploadControl", () => {
  it("keeps the hidden file input out of the tab order", () => {
    render(
      <WorkspaceUploadControl
        inputRef={createRef<HTMLInputElement>()}
        accept=".step"
        onChange={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Choose part files to upload")).toHaveAttribute("tabIndex", "-1");
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
  });

  it("can keep the project-page file input label used by upload journeys", () => {
    render(
      <WorkspaceUploadControl
        inputRef={createRef<HTMLInputElement>()}
        accept=".step"
        onChange={vi.fn()}
        onOpen={vi.fn()}
        inputAriaLabel="Create new job from files"
      />,
    );

    expect(screen.getByLabelText("Create new job from files")).toHaveAttribute("tabIndex", "-1");
  });
});
