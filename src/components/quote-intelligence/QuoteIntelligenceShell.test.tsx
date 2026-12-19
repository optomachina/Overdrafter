import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteIntelligenceShell } from "./QuoteIntelligenceShell";

const originalMatchMedia = globalThis.window.matchMedia;

function renderShell(
  props: Partial<React.ComponentProps<typeof QuoteIntelligenceShell>> = {},
  initialEntry = "/parts",
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <QuoteIntelligenceShell title="Parts" {...props}>
        <p>Part collection</p>
      </QuoteIntelligenceShell>
    </MemoryRouter>,
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderShellWithLocation(initialEntry = "/parts") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <QuoteIntelligenceShell title="Parts">
                <p>Part collection</p>
              </QuoteIntelligenceShell>
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("QuoteIntelligenceShell", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(globalThis.window, "matchMedia", {
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it("uses one fixed application frame, page header, and primary workspace scroll owner", () => {
    const { container } = renderShell();

    const shell = container.querySelector("[data-client-shell]");
    const header = screen.getByRole("banner");
    const workspace = screen.getByRole("main");

    expect(shell).toHaveClass("h-svh", "overflow-hidden");
    expect(header).toHaveClass("h-14", "shrink-0");
    expect(screen.getByRole("heading", { name: "Parts", level: 1 })).toBeInTheDocument();
    expect(workspace).toHaveAttribute("data-workspace-scroll", "primary");
    expect(workspace).toHaveClass("min-h-0", "min-w-0", "overflow-y-auto");
    expect(container.querySelectorAll('[data-workspace-scroll="primary"]')).toHaveLength(1);
  });

  it("keeps the chrome title from competing with an in-page heading on detail routes", () => {
    render(
      <MemoryRouter initialEntries={["/projects/project-1"]}>
        <QuoteIntelligenceShell title="Synthetic quote comparison" titleAsHeading={false}>
          <h1>Synthetic quote comparison</h1>
        </QuoteIntelligenceShell>
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Synthetic quote comparison" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Synthetic quote comparison", level: 1 })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "Synthetic quote comparison" })).toHaveLength(1);
  });

  it("contains active fixture controls inside the application frame", () => {
    const { container } = renderShell({}, "/parts?fixture=client-quoted&debug=1");

    const shell = container.querySelector("[data-client-shell]");
    const fixturePanel = container.querySelector<HTMLElement>("[data-fixture-panel]");

    expect(fixturePanel).toBeInTheDocument();
    expect(shell).toContainElement(fixturePanel);
    expect(fixturePanel).not.toHaveClass("fixed");
  });

  it("keeps the same navigation icon nodes mounted at 52px and 224px sidebar widths", () => {
    renderShell();

    const sidebar = screen.getByRole("complementary");
    const projectsIcon = document.querySelector('svg[data-navigation-icon="Projects"]');
    const libraryIcon = document.querySelector('svg[data-navigation-icon="Library"]');

    expect(sidebar).toHaveAttribute("data-state", "expanded");
    expect(sidebar).toHaveStyle({ width: "224px" });
    expect(libraryIcon).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));

    expect(sidebar).toHaveAttribute("data-state", "collapsed");
    expect(sidebar).toHaveStyle({ width: "52px" });
    expect(document.querySelector('svg[data-navigation-icon="Projects"]')).toBe(projectsIcon);
    expect(document.querySelector('svg[data-navigation-icon="Library"]')).toBe(libraryIcon);
    expect(screen.getByRole("button", { name: "Open sidebar" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Open sidebar" })).toHaveClass("translate-y-1");
    expect(screen.getByRole("navigation", { name: "Primary" })).toHaveClass("pt-0");
  });

  it("lists exactly Projects and Library, without Quotes or Search destinations", () => {
    renderShell();

    const navigation = screen.getByRole("navigation", { name: "Primary" });
    const links = Array.from(navigation.querySelectorAll("a"));

    expect(links.map((link) => link.textContent)).toEqual(["Projects", "Library"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/projects", "/parts"]);
    expect(screen.queryByRole("link", { name: "Quotes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Search" })).not.toBeInTheDocument();
    for (const label of ["Projects", "Library"]) {
      expect(document.querySelector(`svg[data-navigation-icon="${label}"]`)).toHaveAttribute("stroke-width", "1.5");
    }
  });

  it.each([
    ["/projects/project-123", "Projects"],
    ["/projects/project-123/review", "Projects"],
    ["/assemblies", "Library"],
    ["/assemblies/fx-job-quoted-a", "Library"],
    ["/parts/fx-job-quoted-a", "Library"],
    ["/parts/fx-job-published/review", "Library"],
  ] as const)("highlights %s as %s", (path, active) => {
    renderShell({}, path);

    expect(screen.getByRole("navigation", { name: "Primary" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: active })).toHaveAttribute("aria-current", "page");
    for (const label of ["Projects", "Library"] as const) {
      if (label !== active) {
        expect(screen.getByRole("link", { name: label })).not.toHaveAttribute("aria-current");
      }
    }
  });

  it("keeps the shared sidebar on Trash and quote detail without a primary destination", () => {
    for (const path of ["/trash", "/quotes/Z5QF44"]) {
      const { unmount } = renderShell({}, path);
      const navigation = screen.getByRole("navigation", { name: "Primary" });
      expect(Array.from(navigation.querySelectorAll("a")).map((link) => link.textContent)).toEqual([
        "Projects",
        "Library",
      ]);
      for (const label of ["Projects", "Library"]) {
        expect(screen.getByRole("link", { name: label })).not.toHaveAttribute("aria-current");
      }
      unmount();
    }
  });

  it("submits the sidebar search box to the search page", () => {
    renderShellWithLocation();

    const input = screen.getByRole("searchbox", { name: "Search" });
    expect(input).toHaveAttribute("placeholder", "Search");
    fireEvent.change(input, { target: { value: "6061 bracket & plate" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    expect(screen.getByTestId("location")).toHaveTextContent("/search?q=6061%20bracket%20%26%20plate");
  });

  it("sends an empty sidebar search to the search page without a query", () => {
    renderShellWithLocation();

    const input = screen.getByRole("searchbox", { name: "Search" });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    expect(screen.getByTestId("location").textContent).toBe("/search");
  });

  it("expands the collapsed rail and focuses the search box from the search button", () => {
    renderShell();
    const sidebar = screen.getByRole("complementary");

    fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));
    expect(sidebar).toHaveAttribute("data-state", "collapsed");
    expect(screen.queryByRole("searchbox", { name: "Search" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open search" }));

    expect(sidebar).toHaveAttribute("data-state", "expanded");
    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveFocus();
  });

  it("keeps authenticated routes on one primary workspace without an inspector rail", () => {
    const { container } = renderShell();

    expect(container.querySelector('[data-workspace-inspector]')).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open inspector" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("min-w-0", "flex-1");
  });

  it("uses a phone navigation drawer instead of a persistent visible icon rail", () => {
    Object.defineProperty(globalThis.window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    renderShell();

    expect(screen.getByRole("complementary")).toHaveClass("hidden", "md:block");
    const navigationTrigger = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(navigationTrigger);

    expect(screen.getByRole("navigation", { name: "Primary" })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByRole("searchbox", { name: "Search" })).toBeInTheDocument();
    expect(navigationTrigger).toHaveAttribute("aria-expanded", "true");
    expect(navigationTrigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(navigationTrigger).toHaveAttribute("aria-controls", screen.getByRole("dialog").id);
    expect(screen.getByRole("dialog")).toHaveClass("shadow-none");
    expect(screen.getByRole("dialog")).toHaveStyle({ width: "224px" });
    expect(screen.getByRole("button", { name: "Close" })).toHaveClass("h-11", "w-11");
  });

  it("closes the phone navigation drawer on Escape pressed inside the sheet", async () => {
    Object.defineProperty(globalThis.window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the native iOS shell free of web navigation chrome", () => {
    renderShell({}, "/parts?app=ios");

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open navigation" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "OverDrafter" })).toHaveAttribute("href", "/parts?app=ios");
  });

  it.each([
    ["OverDrafterCollections/1", false],
    ["OverDrafterCollections/1.1", true],
    ["Other-OverDrafterCollections/1", true],
  ] as const)("shows web collection links only without an exact native capability (%s)", (capability, visible) => {
    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(`OverDrafter-iOS/1.0 ${capability}`);
    try {
      renderShell({}, "/assemblies/assembly-7?app=ios");
      expect(screen.queryByRole("navigation", { name: "Collections" }) !== null).toBe(visible);
    } finally {
      agent.mockRestore();
    }
  });

  it("gives the iOS app a collection row that keeps app mode", () => {
    renderShell({}, "/assemblies/assembly-7?app=ios");

    const collections = screen.getByRole("navigation", { name: "Collections" });
    const links = within(collections).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual(["Projects", "Library"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/projects?app=ios", "/parts?app=ios"]);
    expect(within(collections).getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    expect(within(collections).getByRole("link", { name: "Projects" })).not.toHaveAttribute("aria-current");
    for (const link of links) {
      expect(link).toHaveClass("min-h-11", "rounded-[2px]", "font-mono", "text-[11px]", "uppercase");
    }
  });

  it("does not render the iOS collection row on the web", () => {
    renderShell();

    expect(screen.queryByRole("navigation", { name: "Collections" })).not.toBeInTheDocument();
  });

  it("seeds the sidebar search from the search page query", () => {
    renderShell({}, "/search?q=6061%20bracket");

    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("6061 bracket");
  });

  it("leaves the sidebar search empty away from the search page", () => {
    renderShell({}, "/parts?q=6061");

    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");
  });

  describe("with local fixture mode", () => {
    beforeEach(() => {
      vi.stubEnv("VITE_ENABLE_FIXTURE_MODE", "1");
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("carries fixture context through sidebar search and destinations", () => {
      renderShellWithLocation("/parts?fixture=client-quoted&debug=1");

      expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute(
        "href",
        "/parts?fixture=client-quoted&debug=1",
      );
      const input = screen.getByRole("searchbox", { name: "Search" });
      fireEvent.change(input, { target: { value: "bracket" } });
      fireEvent.submit(input.closest("form") as HTMLFormElement);

      expect(screen.getByTestId("location").textContent).toBe("/search?q=bracket&fixture=client-quoted&debug=1");
    });

    it("carries fixture context and app mode through the iOS collection row", () => {
      renderShell({}, "/parts?app=ios&fixture=client-quoted");

      expect(
        within(screen.getByRole("navigation", { name: "Collections" })).getByRole("link", { name: "Projects" }),
      ).toHaveAttribute("href", "/projects?app=ios&fixture=client-quoted");
    });
  });

  it("restores the persisted desktop preference after a narrow viewport", () => {
    globalThis.localStorage.setItem("workspace-shell.desktop-collapsed-v1", "0");
    let viewportChangeListener: ((event: MediaQueryListEvent) => void) | undefined;
    const narrowMediaQuery = {
      matches: false,
      addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
        viewportChangeListener = listener;
      }),
      removeEventListener: vi.fn(),
    };
    const wideMediaQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(globalThis.window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => query.includes("max-width") ? narrowMediaQuery : wideMediaQuery),
    });

    renderShell();
    const sidebar = screen.getByRole("complementary");

    expect(sidebar).toHaveStyle({ width: "224px" });

    narrowMediaQuery.matches = true;
    act(() => viewportChangeListener?.({ matches: true } as MediaQueryListEvent));
    expect(sidebar).toHaveStyle({ width: "52px" });
    expect(globalThis.localStorage.getItem("workspace-shell.desktop-collapsed-v1")).toBe("0");

    narrowMediaQuery.matches = false;
    act(() => viewportChangeListener?.({ matches: false } as MediaQueryListEvent));
    expect(sidebar).toHaveStyle({ width: "224px" });
    expect(globalThis.localStorage.getItem("workspace-shell.desktop-collapsed-v1")).toBe("0");
  });
});
