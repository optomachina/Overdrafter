// Keep this normalized, anchored pattern aligned with the OVD-1163 dispatch check.
const ALUMINUM_6061 = /^(aluminum|aluminium|al)?(alloy)?6061(t6|t651|t6511|t6t651)?(aluminum|aluminium|al)?(alloy)?$/;

export function normalizeMaterial(source: string) {
  return source.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isAluminum6061(normalized: string) {
  return ALUMINUM_6061.test(normalized);
}
