import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  FolderOpen,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
} from "lucide-react";
import { OverDrafterMark } from "@/components/OverDrafterMark";
import { FixturePanel } from "@/components/debug/FixturePanel";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ClientShellSection } from "@/components/quote-intelligence/ClientShellPrimitives";
import { FoundingBetaAccessNotice } from "@/components/quotes/FoundingBetaAccessNotice";
import { withLocalFixtureContext } from "@/features/quotes/fixture-navigation";
import { buildAppAwareHref } from "@/features/quotes/quote-intelligence-view-model";
import { cn } from "@/lib/utils";

const jarvisDoorEnabled = import.meta.env.DEV || import.meta.env.JARVIS_PWA_ENABLED === "1";

type QuoteIntelligenceShellProps = {
  readonly title: string;
  /** List pages use the chrome title as the page h1. Detail pages pass false and keep their own in-page h1. */
  readonly titleAsHeading?: boolean;
  readonly eyebrow?: string;
  readonly description?: string;
  readonly uploadSlot?: ReactNode;
  readonly accountSlot?: ReactNode;
  readonly children: ReactNode;
  readonly contentClassName?: string;
  readonly foundingBetaAccess?: {
    organizationId?: string;
    userId?: string;
    enabled: boolean;
  };
  /**
   * `fixed` (OVD-1227) fits a detail page to one screen: the workspace does not scroll, the page lays out
   * its own inner scrollers, the fixture controls collapse to a header chip, and the caller places the
   * new-part access notice.
   */
  readonly layout?: "scroll" | "fixed";
  /** Replaces the chrome title with the page's own single-line header, for `fixed` detail pages. */
  readonly headerContent?: ReactNode;
};

// Quotes live on the part, assembly and project they belong to; search is the box above these.
// Library holds every item; Parts and Assemblies are its filters (docs/project-model.md, OVD-1258).
const DESTINATIONS = [
  { href: "/projects", label: "Projects", icon: FolderOpen, matches: ["/projects"] },
  { href: "/parts", label: "Library", icon: Library, matches: ["/parts", "/assemblies"] },
] as const;

const DESKTOP_SIDEBAR_COLLAPSED_STORAGE_KEY = "workspace-shell.desktop-collapsed-v1";
const SIDEBAR_EXPANDED_WIDTH = 224;
const SIDEBAR_COLLAPSED_WIDTH = 52;
const MOBILE_NAVIGATION_SHEET_ID = "client-mobile-navigation-sheet";
const SHELL_TOOLTIP_CLASS_NAME =
  "z-[100] rounded-[2px] border border-paper-hairline bg-paper-ink px-2 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-paper shadow-none";

function readDesktopSidebarCollapsed() {
  try {
    if (globalThis.window === undefined) {
      return false;
    }
    return globalThis.window.localStorage.getItem(DESKTOP_SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function readNarrowViewport() {
  return globalThis.window !== undefined &&
    globalThis.window.matchMedia?.("(max-width: 767px)").matches === true;
}

function persistDesktopSidebarCollapsed(collapsed: boolean) {
  try {
    globalThis.window.localStorage.setItem(
      DESKTOP_SIDEBAR_COLLAPSED_STORAGE_KEY,
      collapsed ? "1" : "0",
    );
  } catch {
    // Ignore storage failures in private browsing and restricted contexts.
  }
}

function useSidebarCollapseState() {
  const [desktopPreference] = useState(() => readDesktopSidebarCollapsed());
  const desktopPreferenceRef = useRef(desktopPreference);
  const narrowViewportRef = useRef(readNarrowViewport());
  const [collapsed, setCollapsed] = useState(
    () => narrowViewportRef.current || desktopPreferenceRef.current,
  );

  useEffect(() => {
    if (!globalThis.window?.matchMedia) {
      return;
    }

    const mediaQuery = globalThis.window.matchMedia("(max-width: 767px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      narrowViewportRef.current = event.matches;
      setCollapsed(event.matches ? true : desktopPreferenceRef.current);
    };

    narrowViewportRef.current = mediaQuery.matches;
    setCollapsed(mediaQuery.matches ? true : desktopPreferenceRef.current);
    mediaQuery.addEventListener?.("change", handleViewportChange);

    return () => mediaQuery.removeEventListener?.("change", handleViewportChange);
  }, []);

  const setCollapsedFromUser = (nextCollapsed: boolean) => {
    setCollapsed(nextCollapsed);
    if (!narrowViewportRef.current) {
      desktopPreferenceRef.current = nextCollapsed;
      persistDesktopSidebarCollapsed(nextCollapsed);
    }
  };

  return [collapsed, setCollapsedFromUser] as const;
}

type AppMode = "ios" | null;

function workspaceHref(href: string, appMode: AppMode, search: string) {
  return withLocalFixtureContext(buildAppAwareHref(href, appMode), search);
}

function searchHref(text: string, appMode: AppMode, search: string) {
  const query = text.trim();
  return workspaceHref(query ? `/search?q=${encodeURIComponent(query)}` : "/search", appMode, search);
}

function isDestinationActive(pathname: string, matches: readonly string[]) {
  return matches.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

type SidebarSearchProps = Readonly<{
  collapsed: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onExpand?: () => void;
  onNavigate?: () => void;
}>;

function SidebarSearch({ collapsed, inputRef, onExpand, onNavigate }: SidebarSearchProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const inputId = useId();
  const appMode = searchParams.get("app") === "ios" ? "ios" : null;
  const routeQuery = location.pathname === "/search" ? (searchParams.get("q") ?? "") : "";
  const [text, setText] = useState(routeQuery);

  useEffect(() => {
    setText(routeQuery);
  }, [routeQuery]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    navigate(searchHref(text, appMode, location.search));
    onNavigate?.();
  };

  return (
    <div className="flex h-[60px] items-center px-2">
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Open search"
              onClick={onExpand}
              className="grid h-9 w-9 place-items-center rounded-[2px] text-paper-muted transition-colors hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red"
            >
              <Search className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8} className={SHELL_TOOLTIP_CLASS_NAME}>
            Search
          </TooltipContent>
        </Tooltip>
      ) : (
        <form role="search" onSubmit={handleSubmit} className="w-full">
          <label htmlFor={inputId} className="sr-only">
            Search
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Search"
            className="h-9 w-full rounded-[2px] border border-paper-hairline bg-paper-surface px-2.5 text-[13px] text-paper-ink outline-none transition-colors placeholder:text-paper-muted focus:border-paper-red focus:ring-1 focus:ring-paper-red"
          />
        </form>
      )}
    </div>
  );
}

type DestinationNavigationProps = Readonly<{
  collapsed: boolean;
  onNavigate?: () => void;
}>;

function DestinationNavigation({ collapsed, onNavigate }: DestinationNavigationProps) {
  const location = useLocation();

  return (
    <nav aria-label="Primary" className="flex flex-col gap-1 px-2 pb-2 pt-0">
      {DESTINATIONS.map(({ href, label, icon: Icon, matches }) => {
        const active = isDestinationActive(location.pathname, matches);
        const link = (
          <Link
            to={workspaceHref(href, null, location.search)}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
            className={cn(
              "group relative grid h-11 w-full grid-cols-[36px_minmax(0,1fr)] items-center overflow-hidden rounded-[2px] px-0 text-[13px] font-medium text-paper-muted transition-colors hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red md:h-10",
              active && "bg-paper-inset text-paper-ink",
            )}
          >
            {active ? <span className="absolute inset-y-2 left-0 w-0.5 bg-paper-red" aria-hidden="true" /> : null}
            <span className="grid h-9 w-9 place-items-center">
              <Icon className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" data-navigation-icon={label} />
            </span>
            <span
              className={cn(
                "overflow-hidden whitespace-nowrap pr-3 transition-opacity duration-150",
                collapsed ? "opacity-0" : "opacity-100",
              )}
            >
              {label}
            </span>
          </Link>
        );

        return (
          <Tooltip key={href}>
            <TooltipTrigger asChild>{link}</TooltipTrigger>
            {collapsed ? (
              <TooltipContent side="right" sideOffset={8} className={SHELL_TOOLTIP_CLASS_NAME}>
                {label}
              </TooltipContent>
            ) : null}
          </Tooltip>
        );
      })}
    </nav>
  );
}

// Older iOS builds need web collection links. New builds supply native tabs.
function IosCollectionNavigation() {
  const location = useLocation();

  return (
    <nav
      aria-label="Collections"
      className="grid shrink-0 grid-cols-2 gap-1 border-b border-paper-hairline bg-paper px-3 py-1 sm:px-4"
    >
      {DESTINATIONS.map(({ href, label, matches }) => {
        const active = isDestinationActive(location.pathname, matches);
        return (
          <Link
            key={href}
            to={workspaceHref(href, "ios", location.search)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "grid min-h-11 place-items-center rounded-[2px] font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-paper-muted transition-colors hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red",
              active && "bg-paper-inset text-paper-ink",
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

type DesktopSidebarProps = Readonly<{
  collapsed: boolean;
  onCollapse: () => void;
  onExpand: () => void;
  onGoHome: () => void;
}>;

function DesktopSidebar({ collapsed, onCollapse, onExpand, onGoHome }: DesktopSidebarProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearchOnExpandRef = useRef(false);

  useEffect(() => {
    if (!collapsed && focusSearchOnExpandRef.current) {
      focusSearchOnExpandRef.current = false;
      searchInputRef.current?.focus();
    }
  }, [collapsed]);

  const handleSearchExpand = () => {
    focusSearchOnExpandRef.current = true;
    onExpand();
  };

  const handleBrandClick = () => {
    if (collapsed) {
      onExpand();
      return;
    }

    onGoHome();
  };

  return (
    <aside
      data-state={collapsed ? "collapsed" : "expanded"}
      className="hidden h-svh shrink-0 overflow-hidden border-r border-paper-hairline bg-paper transition-[width] duration-200 ease-out md:block"
      style={{ width: `${collapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_EXPANDED_WIDTH}px` }}
    >
      <div className="relative flex h-14 items-center border-b border-paper-hairline px-2">
        <button
          type="button"
          aria-label={collapsed ? "Open sidebar" : "OverDrafter home"}
          aria-expanded={collapsed ? false : undefined}
          onClick={handleBrandClick}
          className="group flex h-9 min-w-0 flex-1 translate-y-1 items-center overflow-hidden pr-11 font-display text-[14px] font-bold uppercase tracking-[-0.04em] text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red"
        >
          <span className="relative grid h-9 w-9 shrink-0 place-items-center">
            <OverDrafterMark
              className={cn(
                "h-6 w-6 transition-opacity duration-150",
                collapsed && "group-hover:opacity-0 group-focus-visible:opacity-0",
              )}
            />
            <PanelLeftOpen
              className={cn(
                "pointer-events-none absolute h-4 w-4 opacity-0 transition-opacity duration-150",
                collapsed && "group-hover:opacity-100 group-focus-visible:opacity-100",
              )}
              strokeWidth={1.5}
            />
          </span>
          <span
            className={cn(
              "truncate transition-opacity duration-150",
              collapsed ? "opacity-0" : "opacity-100",
            )}
          >
            OverDrafter
          </span>
        </button>
        <button
          type="button"
          aria-label="Close sidebar"
          aria-expanded={collapsed ? undefined : true}
          aria-hidden={collapsed || undefined}
          tabIndex={collapsed ? -1 : undefined}
          onClick={onCollapse}
          className={cn(
            "absolute right-2 grid h-9 w-9 translate-y-1 place-items-center rounded-[2px] text-paper-muted transition-[color,background-color,opacity] duration-150 hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red",
            collapsed ? "pointer-events-none opacity-0" : "opacity-100",
          )}
        >
          <PanelLeftClose className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>
      <SidebarSearch collapsed={collapsed} inputRef={searchInputRef} onExpand={handleSearchExpand} />
      <DestinationNavigation collapsed={collapsed} />
    </aside>
  );
}

type MobileNavigationProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>;

function MobileNavigation({ open, onOpenChange }: MobileNavigationProps) {
  // Radix registers a freshly mounted dialog as the highest dismissable layer
  // only after a few effect/re-render cycles, but focus lands inside the sheet
  // in the first commit. An Escape pressed in that window is ignored by Radix
  // (the event is left unhandled), so close the sheet ourselves. When Radix
  // does handle Escape it calls preventDefault first, so this never double-fires.
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      onOpenChange(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        id={MOBILE_NAVIGATION_SHEET_ID}
        side="left"
        aria-describedby={undefined}
        onKeyDown={handleKeyDown}
        className="max-w-[calc(100vw-32px)] gap-0 border-paper-hairline bg-paper p-0 text-paper-ink shadow-none [&>button]:rounded-[2px]"
        style={{ width: `${SIDEBAR_EXPANDED_WIDTH}px` }}
      >
        <SheetHeader className="h-14 justify-center border-b border-paper-hairline px-3 text-left">
          <SheetTitle className="font-display text-[14px] font-bold uppercase tracking-[-0.04em]">
            OverDrafter
          </SheetTitle>
        </SheetHeader>
        <SidebarSearch collapsed={false} onNavigate={() => onOpenChange(false)} />
        <DestinationNavigation collapsed={false} onNavigate={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}

type WorkspaceHeaderProps = Readonly<{
  accountSlot?: ReactNode;
  isIosApp: boolean;
  mobileNavigationOpen: boolean;
  mobileNavigationTriggerRef: RefObject<HTMLButtonElement | null>;
  onOpenMobileNavigation: () => void;
  title: string;
  titleAsHeading: boolean;
  uploadSlot?: ReactNode;
  headerContent?: ReactNode;
  fixtureSlot?: ReactNode;
}>;

function WorkspaceHeader({
  accountSlot,
  isIosApp,
  mobileNavigationOpen,
  mobileNavigationTriggerRef,
  onOpenMobileNavigation,
  title,
  titleAsHeading,
  uploadSlot,
  headerContent,
  fixtureSlot,
}: WorkspaceHeaderProps) {
  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-3 border-b border-paper-hairline bg-paper px-3 sm:px-4">
      {!isIosApp ? (
        <button
          ref={mobileNavigationTriggerRef}
          type="button"
          aria-label="Open navigation"
          aria-controls={MOBILE_NAVIGATION_SHEET_ID}
          aria-expanded={mobileNavigationOpen}
          aria-haspopup="dialog"
          onClick={onOpenMobileNavigation}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-[2px] text-paper-muted hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red md:hidden"
        >
          <PanelLeftOpen className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </button>
      ) : (
        <NavLink
          to="/parts?app=ios"
          className="shrink-0 font-display text-[14px] font-bold uppercase tracking-[-0.04em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red"
        >
          OverDrafter
        </NavLink>
      )}

      {headerContent ?? (titleAsHeading ? (
        <h1 className="min-w-0 truncate font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-paper-ink">
          {title}
        </h1>
      ) : (
        <p
          aria-hidden="true"
          className="min-w-0 truncate font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-paper-ink"
        >
          {title}
        </p>
      ))}

      <div className={cn("flex shrink-0 items-center gap-2", !headerContent && "ml-auto min-w-0")}>
        {fixtureSlot}
        {jarvisDoorEnabled ? (
          <NavLink
            to="/jarvis"
            aria-label="Jarvis"
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[2px] px-2 font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-paper-muted transition-colors hover:bg-paper-inset hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red"
          >
            <Sparkles className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span className={cn("hidden", headerContent ? "2xl:inline" : "sm:inline")}>Jarvis</span>
          </NavLink>
        ) : null}
        {uploadSlot}
        {accountSlot}
      </div>
    </header>
  );
}

export function QuoteIntelligenceShell({
  title,
  titleAsHeading = true,
  eyebrow,
  description,
  uploadSlot,
  accountSlot,
  children,
  contentClassName,
  foundingBetaAccess,
  layout = "scroll",
  headerContent,
}: QuoteIntelligenceShellProps) {
  const fixed = layout === "fixed";
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isIosApp = searchParams.get("app") === "ios";
  const nativeCollections = isIosApp && navigator.userAgent.split(/\s+/).includes("OverDrafterCollections/1");
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapseState();
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const mobileNavigationTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!globalThis.window?.matchMedia) {
      return;
    }

    const mediaQuery = globalThis.window.matchMedia("(min-width: 768px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setMobileNavigationOpen(false);
      }
    };

    if (mediaQuery.matches) {
      setMobileNavigationOpen(false);
    }
    mediaQuery.addEventListener?.("change", handleViewportChange);

    return () => mediaQuery.removeEventListener?.("change", handleViewportChange);
  }, []);

  const handleMobileNavigationOpenChange = (open: boolean) => {
    setMobileNavigationOpen(open);
    if (!open) {
      globalThis.window?.setTimeout(() => mobileNavigationTriggerRef.current?.focus(), 0);
    }
  };

  return (
    <TooltipProvider delayDuration={120}>
      <div className="flex h-svh overflow-hidden bg-paper text-paper-ink" data-client-shell>
        {isIosApp ? null : (
          <DesktopSidebar
            collapsed={sidebarCollapsed}
            onCollapse={() => setSidebarCollapsed(true)}
            onExpand={() => setSidebarCollapsed(false)}
            onGoHome={() => navigate("/")}
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <MobileNavigation
            open={mobileNavigationOpen}
            onOpenChange={handleMobileNavigationOpenChange}
          />
          <WorkspaceHeader
            accountSlot={accountSlot}
            isIosApp={isIosApp}
            mobileNavigationOpen={mobileNavigationOpen}
            mobileNavigationTriggerRef={mobileNavigationTriggerRef}
            onOpenMobileNavigation={() => setMobileNavigationOpen(true)}
            title={title}
            titleAsHeading={titleAsHeading}
            uploadSlot={uploadSlot}
            headerContent={headerContent}
            fixtureSlot={fixed ? <FixturePanel variant="chip" /> : null}
          />
          {isIosApp && !nativeCollections ? <IosCollectionNavigation /> : null}
          {fixed ? null : (
            <>
              <FixturePanel />
              <FoundingBetaAccessNotice
                organizationId={foundingBetaAccess?.organizationId}
                userId={foundingBetaAccess?.userId}
                enabled={foundingBetaAccess?.enabled ?? false}
              />
            </>
          )}

          <div className="flex min-h-0 min-w-0 flex-1">
            <main
              data-workspace-scroll="primary"
              data-workspace-layout={layout}
              className={cn(
                "min-h-0 min-w-0 flex-1",
                fixed ? "relative flex flex-col overflow-hidden" : "overflow-y-auto overscroll-contain",
              )}
            >
              <div
                className={cn(
                  fixed
                    ? "flex min-h-0 w-full flex-1 flex-col"
                    : "mx-auto w-full max-w-[1440px] px-4 pb-12 pt-6 sm:px-6 md:pt-8",
                  contentClassName,
                )}
              >
                {eyebrow || description ? (
                  <ClientShellSection
                    className="mb-5 py-0 pb-4"
                    title={eyebrow}
                    description={description}
                  />
                ) : null}
                {children}
              </div>
            </main>

          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
