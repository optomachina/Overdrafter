import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./test";

// The client-comparison fixture part. Every offer is a trusted live Xometry
// offer except "Archived Economy" (quoted 20 days ago, stale, so never listed)
// and the Fictiv "Global Standard" offer (provider not production-certified for
// live offers, so never listed). "Lapsed Standard" passes the 14-day
// trusted-live rule but its vendor validity has expired, so it is listed as
// blocked and cannot be selected.
const COMPARISON_ROUTE = "/parts/fx-job-comparison?fixture=client-comparison&debug=1";
// Same part, but the stored choice is the expired "Lapsed Standard" offer.
const LAPSED_SELECTION_ROUTE = "/parts/fx-job-comparison?fixture=client-comparison-lapsed-selection&debug=1";
const PREVIOUS_CHOICE_GONE = "Your previous quote choice is no longer available. Choose a quote to continue.";
const APP_ENTRY_TIMEOUT_MS = 20_000;
const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const PHONE_VIEWPORT = { width: 390, height: 844 };
const DOMESTIC_LANES = ["US Economy", "US Standard", "US Expedite"];
const ALL_SOURCING_LANE_COUNT = 7;
const CHART_NAME = "Quote comparison by delivered date and expected delivered cost";
const SIGN_IN_NOTE =
  "Vendor quote links open the supplier's purchasing page. Vendor sign-in or a vendor-issued guest link may be required.";
// Any control whose accessible name mentions ordering, checkout or payment.
const ORDER_CHECKOUT_OR_PAYMENT_NAME =
  /\b(?:re)?order(?:s|ed|ing)?\b|\bcheck\s*out\b|\bcart\b|\bpay(?:ments?)?\b|\bpurchases?\b|\bbuy\b/i;
// "PO" (purchase order) is matched case-sensitively so words like "po" or
// "Po" inside ordinary labels are not flagged.
const PURCHASE_ORDER_NAME = /\bPO\b/;
const ORDER_CHECKOUT_OR_PAYMENT_PATTERNS = [ORDER_CHECKOUT_OR_PAYMENT_NAME, PURCHASE_ORDER_NAME];
const CONTROL_ROLES = ["button", "link", "menuitem", "checkbox", "radio"] as const;

function quoteInformation(page: Page) {
  return page.getByRole("region", { name: "Quote information" });
}

function decisionPanel(page: Page) {
  return quoteInformation(page)
    .locator("section")
    .filter({ has: page.getByText("Quote comparison", { exact: true }) });
}

function quoteRows(panel: Locator) {
  return panel
    .getByRole("table")
    .getByRole("row")
    .filter({ has: panel.page().getByRole("cell") });
}

function quoteRow(panel: Locator, lane: string) {
  return quoteRows(panel).filter({ has: panel.page().getByText(lane, { exact: true }) });
}

function selectedRow(panel: Locator) {
  return panel.getByRole("row", { selected: true });
}

function summaryFact(panel: Locator, label: string) {
  return panel
    .getByTestId("selected-option-summary")
    .locator("div")
    .filter({ has: panel.page().getByRole("term").filter({ hasText: new RegExp(`^${label}$`) }) })
    .getByRole("definition");
}

function comparisonChart(panel: Locator) {
  return panel.getByRole("group", { name: CHART_NAME });
}

function chartPoints(chart: Locator) {
  return chart.locator("[data-quote-point]");
}

/** Offers the chart cannot place (unknown arrival or cost) are listed beside it instead. */
function unplottedOffers(panel: Locator) {
  return panel.getByRole("list", { name: /^Not plotted: / }).getByRole("button");
}

async function openComparison(page: Page, route = COMPARISON_ROUTE) {
  await page.goto(route);
  // Below desktop the comparison sits in the Quotes tab under the viewer (OVD-1227).
  const quotesTab = page.getByRole("tab", { name: /^Quotes?$/ });
  await quotesTab.first().click({ timeout: APP_ENTRY_TIMEOUT_MS });
  const panel = decisionPanel(page);
  await expect(panel.getByRole("button", { name: "US-only sourcing" })).toBeVisible({
    timeout: APP_ENTRY_TIMEOUT_MS,
  });
  await expect(quoteRows(panel).first()).toBeVisible();
  await expect(comparisonChart(panel)).toBeVisible();
  return panel;
}

async function showAllSourcing(panel: Locator) {
  await panel.getByRole("button", { name: "US-only sourcing" }).click();
  await expect(panel.getByRole("button", { name: "All sourcing" })).toBeVisible();
}

/**
 * Hover each plotted point until its tooltip names the requested expected
 * out-the-door total. The fixture quotes carry no shipping, tax or fees, so
 * every plotted total is the quoted total as a lower bound.
 */
async function findChartPoint(chart: Locator, quotedTotal: string) {
  const points = chartPoints(chart);
  // The axis title is exactly "Expected delivered cost"; tooltip lines continue after a space.
  const tooltipTotal = chart.getByText(/^Expected delivered cost /);
  const expectedTotal = `Expected delivered cost at least ${quotedTotal}; shipping, tax, fees not quoted`;
  const pointCount = await points.count();
  let previousTotal: string | null = null;

  for (let index = 0; index < pointCount; index += 1) {
    const point = points.nth(index);
    await point.hover();
    await expect.poll(async () => {
      if (!(await tooltipTotal.isVisible())) {
        return previousTotal;
      }
      return tooltipTotal.textContent();
    }).not.toBe(previousTotal);
    previousTotal = await tooltipTotal.textContent();

    if (previousTotal === expectedTotal) {
      return point;
    }
  }

  throw new Error(`No plotted point is labelled "${expectedTotal}".`);
}

async function expectNoHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));

  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.innerWidth);
}

/**
 * Tailwind's `outline-none` is a 2px transparent outline, so a bare
 * "outline-style is not none" check would pass with no visible indicator.
 * Require a non-transparent outline or shadow layer with real extent.
 */
async function activeElementHasVisibleFocusIndicator(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) {
      return false;
    }

    const style = getComputedStyle(element);
    const isTransparent = (color: string) =>
      color === "transparent" || /rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color.trim());
    const outlineVisible =
      style.outlineStyle !== "none" &&
      Number.parseFloat(style.outlineWidth) > 0 &&
      !isTransparent(style.outlineColor);
    const shadowLayers = style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/);
    const shadowVisible = shadowLayers.some((layer) => {
      const color = layer.match(/rgba?\([^)]*\)/)?.[0] ?? "";
      const lengths = (layer.replace(/rgba?\([^)]*\)/, "").match(/-?\d*\.?\d+px/g) ?? []).map((value) =>
        Math.abs(Number.parseFloat(value)),
      );
      // Offsets alone draw nothing; a visible ring needs blur or spread.
      const extent = (lengths[2] ?? 0) + (lengths[3] ?? 0);
      return color !== "" && !isTransparent(color) && extent > 0;
    });

    return outlineVisible || shadowVisible;
  });
}

async function tabUntilFocused(page: Page, target: Locator, maxPresses: number) {
  for (let presses = 0; presses <= maxPresses; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return presses;
    }
    await page.keyboard.press("Tab");
  }

  throw new Error(`Focus did not reach the target within ${maxPresses} Tab presses.`);
}

/**
 * Lists every control in scope, hidden ones included, whose accessible name
 * mentions ordering, checkout or payment. The legacy "Review order" handoff is
 * off in the default build (OVD-1011), so it is not exempt.
 */
async function orderCheckoutOrPaymentControls(scope: Locator) {
  const found: string[] = [];
  for (const role of CONTROL_ROLES) {
    for (const pattern of ORDER_CHECKOUT_OR_PAYMENT_PATTERNS) {
      const matches = scope.getByRole(role, { name: pattern, includeHidden: true });
      for (const control of await matches.all()) {
        const label = await control.evaluate(
          (element) => element.getAttribute("aria-label") ?? element.textContent ?? "",
        );
        const entry = `${role} "${label.replace(/\s+/g, " ").trim()}"`;
        if (!found.includes(entry)) {
          found.push(entry);
        }
      }
    }
  }
  return found;
}

test.describe("client quote comparison decisions", { tag: "@fixture" }, () => {
  test.use({ viewport: DESKTOP_VIEWPORT });

  // OVD-571 replaced the grouped provider header ("Xometry 3 variants" with
  // "↳" variant rows) by one row per variant, each naming its provider and
  // lane, with one shared color per provider in the chart. This test proves
  // the same outcome on that UI: variants stay attributed to one provider.
  test("(a) keeps the domestic Xometry variants attributed to one provider", async ({ page }) => {
    const panel = await openComparison(page);
    const chart = comparisonChart(panel);
    const providerCount = panel.getByText(/^\d+ suppliers?$/);

    await expect(panel.getByRole("button", { name: "US-only sourcing" })).toHaveAttribute("aria-pressed", "true");
    await expect(quoteRows(panel)).toHaveCount(DOMESTIC_LANES.length);
    for (const lane of DOMESTIC_LANES) {
      await expect(quoteRow(panel, lane)).toHaveCount(1);
      await expect(quoteRow(panel, lane).getByRole("cell").first()).toHaveAccessibleName("Xometry");
    }
    await expect(providerCount).toHaveText("1 supplier");
    await expect(chartPoints(chart)).toHaveCount(DOMESTIC_LANES.length);
    const fills = async () =>
      new Set(await chartPoints(chart).evaluateAll((points) =>
        points.map((point) => point.querySelector("circle:last-of-type")?.getAttribute("fill") ?? ""),
      ));
    expect([...(await fills())]).toHaveLength(1);

    // Wider sourcing adds variants of the same provider, not new providers.
    await showAllSourcing(panel);
    await expect(quoteRows(panel)).toHaveCount(ALL_SOURCING_LANE_COUNT);
    await expect(panel.getByRole("cell", { name: /^Xometry\b/ })).toHaveCount(ALL_SOURCING_LANE_COUNT);
    await expect(providerCount).toHaveText("1 supplier");
    expect([...(await fills())]).toHaveLength(1);
  });

  test("(b) keeps the table row and chart point selection on the same offer", async ({ page }) => {
    const panel = await openComparison(page);
    const chart = comparisonChart(panel);

    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Economy");

    // Chart point -> the same offer's table row. This runs before any table
    // row takes focus: while a row is focused, the first point click is
    // intermittently dropped (reported with this spec, not fixed here).
    await (await findChartPoint(chart, "$485.00")).click();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Expedite");
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $485.00");

    // Table row -> current selection. The chart exposes no accessible
    // selected state for points, so the row-to-point direction has no role or
    // text signal to assert.
    await quoteRow(panel, "US Standard").getByRole("cell").first().click();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Standard");
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $365.00");
  });

  test("(c) plots offers as points only, with no line or area series", async ({ page }) => {
    const panel = await openComparison(page);
    const chart = comparisonChart(panel);

    for (const showAll of [false, true]) {
      if (showAll) {
        await showAllSourcing(panel);
      }
      // Every listed offer is either one plotted point or, when its arrival or
      // cost is unknown, one entry in the not-plotted list. None is dropped.
      const rowCount = await quoteRows(panel).count();
      const unplottedCount = await unplottedOffers(panel).count();
      expect(unplottedCount).toBe(showAll ? 1 : 0);
      await expect(chartPoints(chart)).toHaveCount(rowCount - unplottedCount);
      for (const seriesSelector of [".recharts-line", ".recharts-area", ".recharts-curve", ".recharts-scatter-line"]) {
        await expect(chart.locator(seriesSelector)).toHaveCount(0);
      }
    }
  });

  test("(d) US-only hides foreign and unknown origins; all sourcing labels them truthfully", async ({ page }) => {
    const panel = await openComparison(page);

    for (const lane of DOMESTIC_LANES) {
      await expect(quoteRow(panel, lane).getByRole("cell").nth(1)).toHaveAccessibleName(`${lane} US Domestic`);
    }
    await expect(quoteRow(panel, "Overseas Economy")).toHaveCount(0);
    // Current filter: US-only keeps only explicitly domestic offers, so the
    // no-origin offer is hidden there and shown, as Unknown, in all sourcing.
    await expect(quoteRow(panel, "Partner Network")).toHaveCount(0);

    await showAllSourcing(panel);
    await expect(quoteRow(panel, "Overseas Economy").getByRole("cell").nth(1)).toHaveAccessibleName(
      "Overseas Economy International International",
    );
    await expect(quoteRow(panel, "Partner Network").getByRole("cell").nth(1)).toHaveAccessibleName(
      "Partner Network Unknown",
    );
    await (await findChartPoint(comparisonChart(panel), "$335.00")).hover();
    await expect(comparisonChart(panel).getByText("Xometry · Partner Network · Unknown", { exact: true })).toBeVisible();

    await panel.getByRole("button", { name: "All sourcing" }).click();
    await expect(panel.getByRole("button", { name: "US-only sourcing" })).toBeVisible();
    await expect(quoteRow(panel, "Overseas Economy")).toHaveCount(0);
    await expect(quoteRow(panel, "Partner Network")).toHaveCount(0);
    await expect(quoteRows(panel)).toHaveCount(DOMESTIC_LANES.length);
  });

  // OVD-571 replaced the Fast preset, its "Fast pick" badge and the
  // working-days sort with the Fastest table order (by delivered date), and
  // shows no winner badge at all. A missing lead time now means an unknown
  // arrival: listed as not plotted instead of in a "Lead not quoted" zone.
  test("(e) shows a missing lead time as unavailable and never ranks it fastest", async ({ page }) => {
    const panel = await openComparison(page);
    await showAllSourcing(panel);
    const chart = comparisonChart(panel);
    const customFinish = quoteRow(panel, "Custom Finish");

    await expect(customFinish.getByRole("cell").nth(4)).toHaveText("Arrival unknown");
    await expect(unplottedOffers(panel)).toHaveCount(1);
    await expect(unplottedOffers(panel)).toHaveAccessibleName(/^Xometry\s*· Custom Finish · arrival unknown$/);
    await expect(chartPoints(chart).filter({ hasText: "Custom Finish" })).toHaveCount(0);
    await expect(chartPoints(chart).filter({ hasText: "US Expedite" })).toHaveCount(1);

    const tableOrder = panel.getByRole("radiogroup", { name: "Table order" });
    await tableOrder.getByRole("radio", { name: "Fastest" }).click();
    await expect(tableOrder.getByRole("radio", { name: "Fastest" })).toHaveAttribute("aria-checked", "true");
    await expect(panel.getByText("Ordered by delivered date.", { exact: true })).toBeVisible();
    await expect(quoteRows(panel).first()).toContainText("US Expedite");
    await expect(quoteRows(panel).last()).toContainText("Custom Finish");
    await expect(panel.getByText(/\bpick$/i)).toHaveCount(0);
  });

  // This test pinned a defect while #585 landed: the summary read "Pending"
  // for a missing lead time. OVD-571 fixed it, so the pinned assertions are
  // flipped to the not-available labels as that comment instructed.
  test("(e) selected-offer summary shows a missing lead time as not available", async ({ page }) => {
    const panel = await openComparison(page);
    await showAllSourcing(panel);

    await quoteRow(panel, "Custom Finish").getByRole("cell").first().click();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("Custom Finish");
    await expect(summaryFact(panel, "Vendor")).toHaveText("Xometry");
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $295.00");
    await expect(summaryFact(panel, "Delivered by")).toHaveText("Arrival unknown");

    await panel.getByText("Response source facts", { exact: true }).click();
    await expect(summaryFact(panel, "Quoted total")).toHaveText("$295.00");
    await expect(summaryFact(panel, "Ready to ship")).toHaveText("Not quoted");
    await expect(panel.getByTestId("selected-option-summary")).not.toContainText("Pending");
  });

  test("(f) never lists the stale offer and never lets the expired offer be selected", async ({ page }) => {
    const panel = await openComparison(page);
    const chart = comparisonChart(panel);

    // The stale offer is neither listed nor selectable in either sourcing view.
    await expect(page.getByText("Archived Economy")).toHaveCount(0);
    await expect(chartPoints(chart)).toHaveCount(DOMESTIC_LANES.length);
    await showAllSourcing(panel);
    await expect(quoteRows(panel)).toHaveCount(ALL_SOURCING_LANE_COUNT);
    await expect(page.getByText("Archived Economy")).toHaveCount(0);
    // Custom Finish has no lead time, so it is listed as not plotted.
    await expect(chartPoints(chart)).toHaveCount(ALL_SOURCING_LANE_COUNT - 1);
    await expect(unplottedOffers(panel)).toHaveCount(1);

    // Positive control: a fresh offer in the same view is live and selectable.
    await (await findChartPoint(chart, "$365.00")).click();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Standard");
    await expect(panel.getByText("Current selection", { exact: true })).toBeVisible();
    await expect(summaryFact(panel, "Quote status")).toContainText("Recently collected");

    // The expired offer is shown only as blocked and cannot become the
    // selection. Its point click sits between two point clicks that do select,
    // so a dropped click cannot make this pass.
    // OVD-571 keeps the blocked row focusable (aria-disabled) so assistive
    // technology can reach its reason; Enter on it must not select it.
    const lapsed = quoteRow(panel, "Lapsed Standard");
    await expect(lapsed).toContainText("Needs review before selection");
    await expect(lapsed).toHaveAttribute("aria-disabled", "true");
    await expect(lapsed.getByRole("link")).toHaveCount(0);
    await (await findChartPoint(chart, "$350.00")).click();
    await expect(lapsed).toHaveAttribute("aria-selected", "false");
    await expect(selectedRow(panel)).toContainText("US Standard");
    await (await findChartPoint(chart, "$485.00")).click();
    await expect(selectedRow(panel)).toContainText("US Expedite");

    await lapsed.getByRole("cell").first().click();
    await expect(lapsed).toHaveAttribute("aria-selected", "false");
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Expedite");
    await lapsed.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press(" ");
    await expect(lapsed).toHaveAttribute("aria-selected", "false");
    await expect(selectedRow(panel)).toContainText("US Expedite");
    await quoteRow(panel, "US Standard").getByRole("cell").first().click();
    await expect(selectedRow(panel)).toContainText("US Standard");
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $365.00");
  });

  test("Enter on a supplier link does not replace the saved offer", async ({ page, baseURL }) => {
    await page.context().route("**/*", (route) =>
      new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort(),
    );
    const panel = await openComparison(page);
    const standard = quoteRow(panel, "US Standard");
    const link = standard.getByRole("link", { name: "Open from Xometry" });
    await expect(selectedRow(panel)).toContainText("US Economy");

    // Observe the native keyboard click without navigating to a supplier.
    await link.evaluate((anchor) => {
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        anchor.setAttribute("data-activated", "yes");
      });
    });
    await link.press("Enter");
    await expect(selectedRow(panel)).toContainText("US Economy");
    await expect(link).toHaveAttribute("data-activated", "yes");

    await standard.press("Enter");
    await expect(selectedRow(panel)).toContainText("US Standard");
  });

  test("(g) opens vendor quote links over https without opener access", async ({ page }) => {
    const panel = await openComparison(page);

    await panel.getByText("Response source facts", { exact: true }).click();
    const panelLinks = panel.getByRole("link");
    await expect(panelLinks).toHaveCount(DOMESTIC_LANES.length + 1);
    await expect(panel.getByRole("link", { name: "Open from Xometry" })).toHaveCount(DOMESTIC_LANES.length);
    await expect(panel.getByRole("link", { name: "Open vendor quote from Xometry" })).toHaveCount(1);

    for (const link of await panelLinks.all()) {
      expect(await link.getAttribute("href")).toMatch(/^https:\/\//);
      const relTokens = (await link.getAttribute("rel"))?.split(/\s+/) ?? [];
      expect(relTokens).toContain("noopener");
      expect(relTokens).toContain("noreferrer");
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("title", /Vendor sign-in or guest access may be required\./);
    }
    await expect(panel.getByText(SIGN_IN_NOTE, { exact: true })).toBeVisible();

    // Official RFQ links outside the decision panel currently carry
    // rel="noreferrer" only; the HTML standard makes noreferrer imply noopener.
    const sourcingPaths = quoteInformation(page).getByRole("region", { name: "Additional sourcing paths" });
    await sourcingPaths.getByText("Additional sourcing paths", { exact: true }).click();
    const rfqLinks = sourcingPaths.getByRole("link", { name: "Open RFQ" });
    await expect(rfqLinks.first()).toBeVisible();
    for (const link of await rfqLinks.all()) {
      expect(await link.getAttribute("href")).toMatch(/^https:\/\//);
      expect((await link.getAttribute("rel"))?.split(/\s+/) ?? []).toContain("noreferrer");
      await expect(link).toHaveAttribute("target", "_blank");
    }
  });

  test("(h) has no order, checkout, or payment control in the decision panel", async ({ page }) => {
    // Positive control for the pattern: it matches ordinary order and payment
    // labels, including ones a narrower pattern would miss.
    for (const name of ["Place your order", "Order from Xometry", "Reorder", "Ordered", "Add to cart", "Pay now"]) {
      expect(name).toMatch(ORDER_CHECKOUT_OR_PAYMENT_NAME);
    }
    expect("Create PO").toMatch(PURCHASE_ORDER_NAME);
    expect("Create po").not.toMatch(PURCHASE_ORDER_NAME);
    const panel = await openComparison(page);

    for (const showAll of [false, true]) {
      if (showAll) {
        await showAllSourcing(panel);
      }
      // Positive control: the panel scope does contain interactive controls.
      await expect(panel.getByRole("button", { name: "Exclude" }).first()).toBeVisible();
      expect(await orderCheckoutOrPaymentControls(panel)).toEqual([]);
      await expect(
        panel.getByRole("textbox", { name: /card|cvc|cvv|expir|billing/i, includeHidden: true }),
      ).toHaveCount(0);
    }
  });

  test("(i) selects a quote and reaches its vendor link with the keyboard alone", async ({ page }) => {
    const panel = await openComparison(page);
    // The cheapest-first table opens with the preselected offer on top, so
    // start from the first row that is not already selected.
    const lanes = await quoteRows(panel).evaluateAll((rows) =>
      rows.map((tableRow) => ({
        lane: tableRow.querySelectorAll("td")[1]?.querySelector("p")?.textContent ?? "",
        selected: tableRow.getAttribute("aria-selected") === "true",
      })),
    );
    const firstIndex = lanes.findIndex((entry) => !entry.selected);
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(firstIndex).toBeLessThan(lanes.length - 1);
    const firstLane = lanes[firstIndex].lane;
    expect(DOMESTIC_LANES).toContain(firstLane);
    const row = quoteRow(panel, firstLane);
    await expect(row).toHaveAttribute("aria-selected", "false");

    await tabUntilFocused(page, row, 250);
    await expect(row).toBeFocused();
    expect(await activeElementHasVisibleFocusIndicator(page)).toBe(true);

    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toBeFocused();

    const vendorLink = row.getByRole("link", { name: "Open from Xometry" });
    await tabUntilFocused(page, vendorLink, 3);
    await expect(vendorLink).toBeFocused();
    expect(await activeElementHasVisibleFocusIndicator(page)).toBe(true);

    // Space selects the next keyboard-reachable row as well.
    const secondLane = lanes[firstIndex + 1].lane;
    const secondRow = quoteRow(panel, secondLane);
    await tabUntilFocused(page, secondRow, 2);
    await page.keyboard.press(" ");
    await expect(secondRow).toHaveAttribute("aria-selected", "true");
    await expect(row).toHaveAttribute("aria-selected", "false");
  });
});

test.describe("client quote comparison after the stored choice lapses", { tag: "@fixture" }, () => {
  test.use({ viewport: DESKTOP_VIEWPORT });

  test("shows no substitute as selected and lets the client choose again", async ({ page }) => {
    const panel = await openComparison(page, LAPSED_SELECTION_ROUTE);
    // The default build has no Review order handoff (OVD-1011); its unit tests cover it behind the flag.
    await expect(panel.getByRole("button", { name: "Review order", includeHidden: true })).toHaveCount(0);

    const notice = panel.getByRole("status").filter({ hasText: PREVIOUS_CHOICE_GONE });

    await expect(notice).toBeVisible();
    await expect(selectedRow(panel)).toHaveCount(0);
    await expect(panel.getByText("Current selection", { exact: true })).toHaveCount(0);
    // OVD-571 removed the recommendation fallback, so nothing stands in for the lost choice.
    await expect(panel.getByTestId("selected-option-summary")).toHaveCount(0);

    await quoteRow(panel, "US Standard").getByRole("cell").first().click();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Standard");
    await expect(panel.getByText("Current selection", { exact: true })).toBeVisible();
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $365.00");
    await expect(notice).toHaveCount(0);
  });
});

test.describe("client quote comparison on a phone", { tag: "@fixture" }, () => {
  test.use({ viewport: PHONE_VIEWPORT, hasTouch: true });

  test("fits the viewport and selects a quote by tap", async ({ page }) => {
    const panel = await openComparison(page);
    await panel.scrollIntoViewIfNeeded();
    await expectNoHorizontalOverflow(page);

    await quoteRow(panel, "US Expedite").getByRole("cell").first().tap();
    await expect(selectedRow(panel)).toHaveCount(1);
    await expect(selectedRow(panel)).toContainText("US Expedite");
    await expect(summaryFact(panel, "Expected delivered cost")).toHaveText("≥ $485.00");

    await panel.getByRole("button", { name: "US-only sourcing" }).tap();
    await expect(panel.getByRole("button", { name: "All sourcing" })).toBeVisible();
    await expect(quoteRows(panel)).toHaveCount(ALL_SOURCING_LANE_COUNT);
    await expectNoHorizontalOverflow(page);

    await quoteRow(panel, "Partner Network").getByRole("cell").first().tap();
    await expect(selectedRow(panel)).toContainText("Partner Network");
    await expectNoHorizontalOverflow(page);
  });
});
