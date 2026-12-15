import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import type { Browser, ElementHandle, Locator, Page } from "playwright";
import { vi } from "vitest";

/** In-memory Playwright boundary over the sanitized HTML, with real DOM identities. */
export async function oshcutRowFixture() {
  const html = await fs.readFile(new URL("./fixtures/oshcut-row-bound-cart.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { runScripts: "dangerously", url: "https://app.oshcut.com/cart" });
  const document = dom.window.document;
  const handles = new Map<object, Element>();
  let beforeMutation: (() => void) | undefined;
  let beforePriceRead: (() => void) | undefined;
  const mutations: string[] = [];
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches(".error.link, .filterItem")) mutations.push(`click:${target.textContent?.trim()}`);
  }, true);
  document.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement;
    // Checkbox activation also emits input; record value fills separately.
    if (target.matches("input.input")) mutations.push(`fill:${target.value}`);
  }, true);
  const query = (scope: ParentNode, selector: string): Element[] => {
    const text = /:text-is\('([^']*)'\)/.exec(selector);
    const found = [...scope.querySelectorAll(selector.replace(/:text-is\('[^']*'\)/, ""))]
      .filter((node) => !text || node.textContent === text[1]);
    // Playwright CSS locators pierce open shadow roots.
    for (const node of scope.querySelectorAll("*")) {
      if (node.shadowRoot) found.push(...query(node.shadowRoot, selector));
    }
    return found;
  };
  const unwrap = (arg: unknown): unknown => {
    if (arg && typeof arg === "object") {
      if (handles.has(arg)) return handles.get(arg);
      if (Array.isArray(arg)) return arg.map(unwrap);
      return Object.fromEntries(Object.entries(arg).map(([key, value]) => [key, unwrap(value)]));
    }
    return arg;
  };
  const handle = (node: Element): ElementHandle<Node> => {
    const result = {
      evaluate: async (fn: (node: Element, arg: unknown) => unknown, arg?: unknown) => {
        if (arg && typeof arg === "object" && "operation" in arg) beforeMutation?.();
        if ((arg && typeof arg === "object" && "readSelectors" in arg)
          || node.matches(".cartSinglePrice, .cartExtendedPrice")) beforePriceRead?.();
        return fn(node, unwrap(arg));
      },
      $$: async (selector: string) => query(node, selector).map(handle),
      getAttribute: async (attribute: string) => node.getAttribute(attribute),
      click: async () => { (node as HTMLElement).click(); },
      fill: async (value: string) => { (node as HTMLInputElement).value = value; },
    } as unknown as ElementHandle<Node>;
    handles.set(result, node);
    return result;
  };
  const locate = (selector: string): Locator => ({
    count: async () => query(document, selector).length,
    elementHandles: async () => query(document, selector).map(handle),
    elementHandle: async () => query(document, selector)[0] ? handle(query(document, selector)[0]) : null,
    innerText: async () => document.body.textContent ?? "",
    allInnerTexts: async () => query(document, selector).map((node) => node.textContent ?? ""),
    first: () => ({
      count: async () => Math.min(1, query(document, selector).length),
      innerText: async () => document.body.textContent ?? "",
      setInputFiles: upload,
    }),
  }) as unknown as Locator;
  const add = (name = "part.step", thickness = "0.250 in"): Element => dom.window.eval("addPart")(name, thickness);
  const upload = vi.fn(async (file: { name: string }) => { add(file.name); });
  const frame = { url: () => "https://app.oshcut.com/cart" };
  const page = {
    locator: locate,
    frames: () => [frame], mainFrame: () => frame,
    url: () => "https://app.oshcut.com/cart",
    goto: vi.fn(async () => undefined), on: vi.fn(),
    waitForLoadState: vi.fn(async () => undefined), waitForTimeout: vi.fn(async () => undefined),
  } as unknown as Page;
  const context = {
    setDefaultTimeout: vi.fn(), setDefaultNavigationTimeout: vi.fn(),
    newPage: async () => page, route: vi.fn(), routeWebSocket: vi.fn(), on: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  const browser = { newContext: async () => context, close: vi.fn(async () => undefined) } as unknown as Browser;
  return { dom, document, page, browser, upload, mutations, add, html,
    onBeforeMutation: (hook: () => void) => { beforeMutation = hook; },
    onBeforePriceRead: (hook: () => void) => { beforePriceRead = hook; } };
}
