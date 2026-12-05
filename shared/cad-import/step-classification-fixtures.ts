/**
 * Synthetic STEP fixtures shared by the worker's readers and the browser's package classifier
 * (OVD-1205 S5). Each side asserts the same expectations against its own code, so neither side
 * imports the other (the web client may not import worker modules).
 */

/** Header text whose comments and strings contain section keywords and fake entities. */
export const HEADER_LITERALS =
  "/* ENDSEC; DATA; #7=PRODUCT('fake','fake','',()); ENDSEC; */\n" +
  "FILE_DESCRIPTION(('it''s ENDSEC; DATA; #8=PRODUCT(''x'',''x'','''',()); ENDSEC;'),'2;1');\n" +
  "FILE_SCHEMA(('AP214 ''ENDSEC;'''));";

/** Edition-3 ANCHOR and REFERENCE sections whose resource identifiers hold comment and section text. */
export const RESOURCE_SECTIONS =
  "ANCHOR;\n<https://example.com/*not-a-comment> = #1;\n<a'b\"c;ENDSEC;> = #1;\nENDSEC;\nREFERENCE;\n#100 = <http://x/*y*/z#ENDSEC;>;\nENDSEC;\n";

/** Two products, each with a formation and a definition, written after lexically awkward literals. */
export const TWO_DEFINED_PRODUCTS_DATA =
  "#1=PRODUCT('a;/*','a','',());#2=PRODUCT('b','0;/*','',());" +
  "#3=PRODUCT_DEFINITION_FORMATION('','',#1);#4=PRODUCT_DEFINITION_FORMATION('','',#2);" +
  "#5=PRODUCT_DEFINITION('design','',#3,#9);#6=PRODUCT_DEFINITION('design','',#4,#9);";

/** STEP texts the worker indexes as two PRODUCT and two PRODUCT_DEFINITION entities: a package. */
export function lexingPackageCases(): { name: string; text: string }[] {
  const tail = `DATA('main',('AP242'));${TWO_DEFINED_PRODUCTS_DATA}ENDSEC;END-ISO-10303-21;`;
  // The resource identifier spans the browser's first 1 MiB scan slice.
  const anchor = "ISO-10303-21;HEADER;ENDSEC;ANCHOR;<" + "x".repeat(1024 * 1024 - 41);
  return [
    { name: "header-literals.step", text: `ISO-10303-21;HEADER;${HEADER_LITERALS}ENDSEC;${tail}` },
    { name: "resource-sections.step", text: `ISO-10303-21;HEADER;ENDSEC;${RESOURCE_SECTIONS}${tail}` },
    {
      name: "resource-across-slices.step",
      text: `${anchor}/*x;ENDSEC;> = #1;ENDSEC;DATA;${TWO_DEFINED_PRODUCTS_DATA}ENDSEC;END-ISO-10303-21;`,
    },
  ];
}

/**
 * Adds a PRODUCT that no formation or definition references. The worker builds parts from product
 * definitions, so this product never becomes a part and the file keeps its classification.
 */
export function withUnreferencedProduct(step: string): string {
  const end = step.lastIndexOf("ENDSEC;");
  if (end < 0) throw new Error("STEP text has no ENDSEC;");
  return `${step.slice(0, end)}#999999=PRODUCT('extra','Extra','',());\n${step.slice(end)}`;
}

/** The worker's checked-in CAD fixtures and whether each imports as a package (two or more parts). */
export const WORKER_STEP_FIXTURE_ROUTES: Readonly<Record<string, "package" | "ordinary">> = {
  "flat-multibody.step": "ordinary",
  "frame-assembly.step": "package",
};
