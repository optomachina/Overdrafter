import { useSyncExternalStore } from "react";

/** OVD-1227 one-screen detail breakpoints: rail beside the viewer, tabs below it, or the phone stack. */
export type DetailLayoutMode = "desktop" | "tablet" | "phone";

const DESKTOP_QUERY = "(min-width: 1024px)";
const TABLET_QUERY = "(min-width: 640px)";

function readMode(): DetailLayoutMode {
  const matchMedia = globalThis.window?.matchMedia;
  // Without media queries (server render, jsdom) the desktop composition is the reference layout.
  if (typeof matchMedia !== "function") {
    return "desktop";
  }
  if (globalThis.window.matchMedia(DESKTOP_QUERY).matches) {
    return "desktop";
  }
  return globalThis.window.matchMedia(TABLET_QUERY).matches ? "tablet" : "phone";
}

function subscribe(onChange: () => void) {
  const matchMedia = globalThis.window?.matchMedia;
  if (typeof matchMedia !== "function") {
    return () => undefined;
  }
  const queries = [DESKTOP_QUERY, TABLET_QUERY].map((query) => globalThis.window.matchMedia(query));
  queries.forEach((query) => query.addEventListener?.("change", onChange));
  return () => queries.forEach((query) => query.removeEventListener?.("change", onChange));
}

export function useDetailLayoutMode(): DetailLayoutMode {
  return useSyncExternalStore(subscribe, readMode, () => "desktop");
}
