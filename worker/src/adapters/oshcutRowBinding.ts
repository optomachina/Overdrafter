import type { ElementHandle, Page } from "playwright";
import { VendorAutomationError, type VendorQuoteAdapterInput } from "../types.js";
import { UploadedPortalRows } from "./providerPortalCleanupRows.js";
import { OSHCUT_CART_FILE_NAME, OSHCUT_CART_ROW } from "./oshcutCartCleanup.js";
import type { ProviderPortalConfigurationCapability, ProviderPortalDefinition, ProviderPortalReadCapability } from "./providerPortalKernel.js";

/**
 * OVD-677's captured-shape replay (f0902709e) has a direct filename text
 * node, one separator space, then the material span. Verify that shape;
 * never infer a name by stripping arbitrary descendant/control text.
 */
export function oshcutFileName(node: Node): string | null {
  const children = [...node.childNodes];
  const [name, material] = children;
  if (children.length !== 2 || name.nodeType !== 3 || material.nodeType !== 1) return null;
  const label = material as Element;
  const unconfigured = label.matches("span.error.link")
    && ["Select material", "6061 T6 Aluminum"].includes(label.textContent ?? "");
  const configured = label.tagName === "SPAN" && label.attributes.length === 0
    && ['6061 T6 Aluminum 0.125"', '6061 T6 Aluminum 0.250"'].includes(label.textContent ?? "");
  if (label.children.length !== 0 || !(unconfigured || configured)) return null;
  const text = name.textContent ?? "";
  return text.endsWith(" ") ? text.slice(0, -1) : null;
}

type BoundRowOperation = {
  row: Node; panel?: Node | null; rowSelector: string; nameSelector: string;
  fileName: string; thickness: number; selector?: string;
  operation?: "click" | "fill" | "select"; value?: string;
  readSelectors?: string[]; attribute?: string;
};
type BoundRowResult = string | null | { texts: string[][]; attribute: string | null };

/** Runs entirely in one browser turn: never return live field handles. */
const evaluateBoundRow = (node: Node, args: BoundRowOperation): BoundRowResult => {
  const control = node as HTMLElement;
  const row = args.row as Element;
  const panel = args.panel as Element | null;
  const doc = row.ownerDocument;
  // Playwright discovers through open shadow roots. Match that universe
  // here as well, including roots nested inside other shadow roots.
  const discover = (root: Document | ShadowRoot, selector: string): Element[] => {
    const found = [...root.querySelectorAll(selector)];
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) found.push(...discover(element.shadowRoot, selector));
    }
    return found;
  };
  const proveRow = (): string | null => {
    if (discover(doc, "iframe, frame").length) return "oshcut_cart_row_unproven";
    const rows = discover(doc, args.rowSelector);
    const names = row.querySelectorAll(args.nameSelector);
    if (!row.isConnected || rows.length !== 1 || rows[0] !== row || names.length !== 1) return "oshcut_cart_row_unproven";
    // Same filename-only anchor as oshcutFileName, checked inside this turn.
    const [name, material] = [...names[0].childNodes];
    if (names[0].childNodes.length !== 2 || name.nodeType !== 3 || material.nodeType !== 1
      || name.textContent !== `${args.fileName} `) return "oshcut_cart_row_unproven";
    const label = material as Element;
    const unconfigured = label.matches("span.error.link")
      && ["Select material", "6061 T6 Aluminum"].includes(label.textContent ?? "");
    const configured = label.tagName === "SPAN" && label.attributes.length === 0
      && ['6061 T6 Aluminum 0.125"', '6061 T6 Aluminum 0.250"'].includes(label.textContent ?? "");
    if (label.children.length !== 0 || !(unconfigured || configured)) return "oshcut_cart_row_unproven";
    if (configured && label.textContent !== `6061 T6 Aluminum ${args.thickness.toFixed(3)}"`) return "oshcut_row_thickness_mismatch";
    const thicknesses = row.querySelectorAll(".cartThickness");
    const text = thicknesses.length === 1 ? thicknesses[0].textContent ?? "" : "";
    const thickness = /^(?:Thickness:\s*)?(\d+(?:\.\d+)?)\s*(?:"|in(?:ch(?:es)?)?)$/i.exec(text.trim());
    if (!thickness || Number(thickness[1]) !== args.thickness) return "oshcut_row_thickness_mismatch";
    return null;
  };
  const rowFailure = proveRow();
  if (rowFailure) return rowFailure;
  if (args.readSelectors) {
    const fields = args.readSelectors.map((selector) => [...row.querySelectorAll(selector)]);
    return {
      texts: fields.map((matches) => matches.map((field) => field.textContent ?? "")),
      attribute: fields[0].length === 1 && args.attribute !== undefined
        ? fields[0][0].getAttribute(args.attribute) : null,
    };
  }
  const proveControl = (): string | null => {
    const rowFailure = proveRow();
    if (rowFailure) return rowFailure;
    let scope = row;
    if (panel) {
      const panels = discover(doc, ".Slideover");
      const headings = panel.querySelectorAll("h1, h2, h3, [role='heading']");
      if (panels.length !== 1 || panels[0] !== panel || headings.length !== 1
        || headings[0].textContent !== `Select Material - ${args.fileName}`) return "oshcut_material_panel_unproven";
      scope = panel;
    }
    if (args.operation === "fill") {
      const containers = row.querySelectorAll(".cartQuantity");
      if (containers.length !== 1 || !containers[0].contains(control)) return "oshcut_quantity_control_missing";
      scope = containers[0];
    }
    const targets = [...scope.querySelectorAll(args.selector!)].filter((target) =>
      args.operation !== "click" || args.value === undefined || target.textContent?.trim() === args.value);
    if (!control.isConnected || targets.length !== 1 || targets[0] !== control
      || control.closest("[hidden], [inert]") || control.matches(":disabled")) return "oshcut_configuration_target_ambiguous";
    return null;
  };
  const controlFailure = proveControl();
  if (controlFailure) return controlFailure;
  if (args.operation === "click") control.click();
  else if (args.operation === "fill" && control.tagName === "INPUT" && args.value !== undefined) {
    const view = doc.defaultView!;
    const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
    if (!setter) return "oshcut_quantity_control_missing";
    setter.call(control, args.value);
    // Event listeners can synchronously move controls or introduce foreign rows.
    // Reprove the complete ownership chain before each dispatch, even in one turn.
    for (const event of ["input", "change"]) {
      const failure = proveControl();
      if (failure) return failure;
      control.dispatchEvent(new view.Event(event, { bubbles: true }));
    }
  } else return "oshcut_configuration_undeclared";
  return null;
};

/** No locator can silently rebind to a replacement row. Removal remains forbidden. */
export class OshcutRowBinding {
  private slideover?: ElementHandle<Node>;

  constructor(
    private readonly page: Page,
    private readonly uploaded: UploadedPortalRows,
    private readonly assertBoundary: () => void,
    private readonly expectedThickness: string | null,
  ) {}

  private stop(reason: string): never {
    throw new VendorAutomationError(`OSH Cut row binding stopped: ${reason}.`, "selector_failure", {
      vendor: "oshcut", terminalState: "selector_drift", reason, providerMutationPossible: true,
    });
  }

  private async row(): Promise<ElementHandle<Node>> {
    this.assertBoundary();
    try {
      // A pre-existing row, including one inside a child frame, is never ours.
      if (this.uploaded.preUploadRows.length !== 0) this.stop("oshcut_cart_not_empty");
      for (const frame of this.page.frames()) {
        if (frame !== this.page.mainFrame() && await frame.locator(OSHCUT_CART_ROW).count() !== 0) {
          this.stop("oshcut_cart_row_ambiguous");
        }
      }
      const rows = await this.uploaded.targets();
      if (rows.length !== 1) this.stop("oshcut_cart_row_identity_lost");
      const thicknesses = await rows[0].$$(".cartThickness");
      const text = thicknesses.length === 1 ? await thicknesses[0].evaluate((node) => node.textContent ?? "") : "";
      const match = /^(?:Thickness:\s*)?(\d+(?:\.\d+)?)\s*(?:"|in(?:ch(?:es)?)?)$/i.exec(text.trim());
      if (!this.expectedThickness || !match || Number(match[1]) !== Number(this.expectedThickness.slice(0, -1))) {
        this.stop("oshcut_row_thickness_mismatch");
      }
      this.assertBoundary();
      return rows[0];
    } catch (error) {
      this.assertBoundary();
      if (error instanceof VendorAutomationError) throw error;
      this.stop("oshcut_cart_row_unproven");
    }
  }

  /** Wait only for the first row. A wrong or additional row terminates immediately. */
  async adopt(waitMs: number): Promise<void> {
    const deadline = Date.now() + waitMs;
    while (await this.page.locator(OSHCUT_CART_ROW).count() === 0 && Date.now() < deadline) {
      this.assertBoundary();
      await this.page.waitForTimeout(Math.min(100, Math.max(0, deadline - Date.now())));
    }
    await this.row();
  }

  async verify(): Promise<void> { await this.row(); }

  reader(): ProviderPortalReadCapability {
    const read = async (selectors: string[], attribute?: string) => {
      const row = await this.row();
      this.assertBoundary();
      const result = await row.evaluate(evaluateBoundRow, {
        row, rowSelector: OSHCUT_CART_ROW, nameSelector: OSHCUT_CART_FILE_NAME,
        fileName: this.uploaded.stagedFileName, thickness: Number(this.expectedThickness?.slice(0, -1)),
        readSelectors: selectors, attribute,
      });
      this.assertBoundary();
      if (typeof result === "string") this.stop(result);
      if (!result) this.stop("oshcut_cart_row_unproven");
      return result;
    };
    return Object.freeze({
      count: async (selector: string) => (await read([selector])).texts[0].length,
      readTexts: async (selector: string) => (await read([selector])).texts[0],
      readTextsTogether: async (selectors: string[]) => (await read(selectors)).texts,
      readText: async (selector: string) => {
        const texts = (await read([selector])).texts[0];
        return texts.length === 1 ? texts[0] : null;
      },
      readAttribute: async (selector: string, attribute: string) => (await read([selector], attribute)).attribute,
    });
  }

  private async filterScope(): Promise<ElementHandle<Node> | null> {
    const panels = await this.page.locator(".Slideover").elementHandles();
    if (panels.length === 0 && !this.slideover) return null;
    if (panels.length !== 1) this.stop("oshcut_material_panel_ambiguous");
    const panel = panels[0];
    const headings = await panel.$$("h1, h2, h3, [role='heading']");
    if (headings.length !== 1 || await headings[0].evaluate((node) => node.textContent)
      !== `Select Material - ${this.uploaded.stagedFileName}`) this.stop("oshcut_material_panel_unproven");
    if (this.slideover && !await panel.evaluate((node, previous) => node === previous, this.slideover)) {
      this.stop("oshcut_material_panel_identity_lost");
    }
    this.slideover = panel;
    return panel;
  }

  configuration(
    definition: ProviderPortalDefinition,
    beforeMutation: () => void,
    checkpoint?: VendorQuoteAdapterInput["providerKillSwitchCheckpoint"],
  ): ProviderPortalConfigurationCapability {
    const mutate = async (operation: "click" | "fill" | "select", field: string, value?: string) => {
      const rule = definition.selectors.configuration?.[field];
      if (!rule || rule.operation !== operation) this.stop("oshcut_configuration_undeclared");
      const inPanel = field === "materialFilter" || field === "thicknessFilter";
      const scope = inPanel ? await this.filterScope() : await this.row();
      if (!scope) { await this.row(); return false; }
      const matching = async (container: ElementHandle<Node>) => {
        const matches = [];
        for (const target of await container.$$(rule.selector)) {
          if (operation !== "click" || value === undefined
            || (await target.evaluate((node) => node.textContent ?? "")).trim() === value) matches.push(target);
        }
        return matches;
      };
      let controlScope = scope;
      if (field === "quantity") {
        const containers = await scope.$$(".cartQuantity");
        if (containers.length !== 1) this.stop("oshcut_quantity_control_missing");
        controlScope = containers[0];
      }
      const matches = await matching(controlScope);
      if (matches.length > 1) this.stop("oshcut_configuration_target_ambiguous");
      if (matches.length === 0) { await this.row(); return false; }
      await checkpoint?.("before_configure");
      // Awaited control lookup and kill-switch reads must not allow a late row,
      // filename change, replacement node, or unrelated panel to gain authority.
      await this.row();
      const panel = inPanel ? await this.filterScope() : null;
      const row = await this.row();
      if (inPanel && !panel) this.stop("oshcut_material_panel_identity_lost");
      this.assertBoundary();
      beforeMutation();
      // A Playwright click/fill can auto-wait after a successful check. Validate
      // and mutate in ONE page turn instead: no late render can interleave.
      const failure = await matches[0].evaluate(evaluateBoundRow, {
        row, panel, rowSelector: OSHCUT_CART_ROW, nameSelector: OSHCUT_CART_FILE_NAME,
        fileName: this.uploaded.stagedFileName, thickness: Number(this.expectedThickness?.slice(0, -1)),
        selector: rule.selector, operation, value,
      });
      if (typeof failure === "string") this.stop(failure);
      await this.row();
      return true;
    };
    return Object.freeze({
      click: (field: string, text?: string) => mutate("click", field, text),
      fill: (field: string, value: string) => mutate("fill", field, value),
      select: (field: string, value: string) => mutate("select", field, value),
    });
  }
}
