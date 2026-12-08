import type { Locator, Page } from "patchright";
import { VendorAutomationError } from "../types.js";
import { buildMaterialSummaryTerms } from "./xometryConstraints.js";

type PickerField = "process" | "material" | "finish" | "tolerance";
const PICKERS = {
  process: "option-select-process",
  material: "material-select-material-select",
  finish: "finish-select-finish-multiselect",
  tolerance: "option-select-tolerances-radio-metal",
} satisfies Record<PickerField, string>;

function pickerFailure(field: PickerField, requestedTerms: string[], reason: string) {
  return new VendorAutomationError(`Xometry ${field} picker ${reason}.`, "selector_failure", {
    vendor: "xometry", picker: "OptionSelectPicker", field, terminalState: "selector_drift", reason,
    failedSelector: `#${PICKERS[field]}[role="button"]`, requestedTerms,
  });
}

function matchesTerm(label: string, term: string) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(label);
}

function toleranceValue(label: string): number | null {
  // Only the leading inch measurement is eligible; never interpret metric text.
  const match = label.match(/±\s*(\d*\.\d+|\d+)\s*(?:[″"]|in\b)/i);
  return match ? Number(match[1]) : null;
}

/** Returns null only when the modern picker is absent; present but broken fails closed. */
export async function configureXometryOptionPicker(
  page: Page,
  field: PickerField,
  terms: string[],
  toleranceInch: number | null = null,
  timeout = 5_000,
  selectOption?: (option: Locator, controlSelector: string) => Promise<void>,
): Promise<string | null> {
  const id = PICKERS[field];
  const root = page.locator(`[data-testid="${id}"]`).first();
  if (!(await root.isVisible().catch(() => false))) return null;
  const trigger = page.locator(`#${id}[role="button"][aria-haspopup="listbox"]`).first();
  const requested = field === "process"
    ? terms.map((term) => term === "CNC Machining" ? "CNC" : term)
    : field === "material" ? buildMaterialSummaryTerms(terms.join(" ")) ?? terms : terms;
  const satisfies = (label: string) => {
    if (field === "tolerance") {
      const value = toleranceValue(label);
      return value !== null && value > 0 && toleranceInch !== null && value <= toleranceInch;
    }
    const value = label.replace(/^[^:]+:\s*/, "");
    // Finish is a multiselect: extra selected tags must never pass as the request.
    if (field === "finish" && value.includes(",")) return false;
    return requested.some((term) => field === "process"
      ? value.toLowerCase() === term.toLowerCase() : matchesTerm(value, term));
  };
  try {
    await trigger.waitFor({ state: "visible", timeout });
    const currentLabel = await trigger.getAttribute("aria-label", { timeout }) ?? "";
    if (satisfies(currentLabel)) return currentLabel.replace(/^[^:]+:\s*/, "");
    if (await trigger.getAttribute("aria-expanded", { timeout }) !== "true") await trigger.click({ timeout });
    const dropdownId = id.replace("-select-", "-select-dropdown-");
    const listbox = page.locator(`[data-testid="${dropdownId}"] [role="listbox"]`);
    await listbox.waitFor({ state: "visible", timeout });
    const options = listbox.getByRole("option");
    await options.first().waitFor({ state: "visible", timeout });
    const labels = await options.locator("[data-option-name]").allTextContents();
    if (labels.length !== await options.count()) throw pickerFailure(field, requested, "option_labels_missing");
    let index = -1;
    if (field === "tolerance") {
      // Prefer the least restrictive offered tolerance satisfying the maximum.
      let best = -Infinity;
      labels.forEach((label, candidate) => {
        const value = toleranceValue(label);
        if (value !== null && value > 0 && toleranceInch !== null && value <= toleranceInch && value > best) {
          best = value;
          index = candidate;
        }
      });
    } else {
      for (const term of requested) {
        index = labels.findIndex((label) => field === "process"
          ? label.trim().toLowerCase() === term.toLowerCase()
          : matchesTerm(label, term) && label.trim().toLowerCase().endsWith(term.toLowerCase()));
        if (index < 0) index = labels.findIndex((label) => field !== "process" && matchesTerm(label, term));
        if (index >= 0) break;
      }
    }
    if (index < 0) throw pickerFailure(field, requested, "option_not_found");
    const option = options.nth(index);
    if (selectOption) await selectOption(option, `#${id}`);
    else await option.click({ timeout });
    if (field === "process") {
      const dialog = page.getByRole("dialog").filter({ hasText: /Change process to CNC\?/i });
      if (await dialog.waitFor({ state: "visible", timeout }).then(() => true).catch(() => false)) {
        await dialog.getByRole("button", { name: "Change Process", exact: true }).click({ timeout });
        await dialog.waitFor({ state: "hidden", timeout });
      }
    }
    const deadline = Date.now() + timeout;
    do {
      const observed = await trigger.getAttribute("aria-label", { timeout }) ?? "";
      if (satisfies(observed)) return observed.replace(/^[^:]+:\s*/, "");
      await page.waitForTimeout(50);
    } while (Date.now() < deadline);
    throw pickerFailure(field, requested, "selection_not_verified");
  } catch (error) {
    if (error instanceof VendorAutomationError) throw error;
    throw pickerFailure(field, requested, "interaction_failed");
  }
}
