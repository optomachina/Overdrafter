// Synthetic V1 replies for standalone RMFG evaluations of the 1/8 inch fixture.
const plateDesign = {
  id: "design-plate", status: "ready",
  parts: [{ id: "part-plate", analysis_status: "ready", instance_count: 1, suggested_process: "sheet_metal",
    detected_thickness_mm: 3.175, bend_count: 0 }],
};
export const plateCatalog = { has_more: false, data: [
  { id: "stock-6061-090", material: "Aluminum", type: "6061 T6", thickness_in: 0.09, bendable: false },
  { id: "stock-6061-125", material: "Aluminum", type: "6061 T6", thickness_in: 0.125, bendable: false },
  { id: "stock-5052-125", material: "Aluminum", type: "5052-H32", thickness_in: 0.125, bendable: true },
] };
export const plateQuote = {
  id: "quote-plate", status: "ready", currency: "usd", requirements: [], expires_at: "2099-11-21T00:00:00Z",
  amount_subtotal_cents: 4321, amount_shipping_cents: null, amount_tax_cents: null, amount_total_cents: 4321,
  items: [{ design_id: "design-plate", quantity: 1, status: "ready", unit_amount_cents: 4321, amount_cents: 4321,
    requirements: [],
    line_items: [{ part_id: "part-plate", process: "sheet_metal", quantity: 1, material_id: "stock-6061-125",
      unit_amount_cents: 4321, amount_cents: 4321 }],
    dfm: { design_id: "design-plate", status: "ready", requirements: [],
      configuration: { parts: [{ part_id: "part-plate", material_id: "stock-6061-125" }] },
      parts: [{ part_id: "part-plate", status: "ready", issues: [] }] } }],
};
export const platePath = (catalog: unknown = plateCatalog) => (url: URL): { status: number; body: unknown } => {
  if (url.pathname === "/v1/analyze") return { status: 202, body: plateDesign };
  if (url.pathname === "/v1/materials") return { status: 200, body: catalog };
  if (url.pathname === "/v1/quotes") return { status: 201, body: plateQuote };
  return { status: 404, body: {} };
};
