// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MAX_STRIKE_CANDIDATES, MIN_STRIKE_POINTS, displayedPageSize, geometryIssuesInRegion, pdfSourceGeometryIssues, readSvgGeometry, segmentTouchesBox, wordsFitFrame } from "./pdfVectorGeometry";
import { inferDrawingSignalsFromPdf, type PdfTextExtraction } from "./pdfDrawing";
import { box, phrase } from "../../test-support/pdfWordBoxes";

const svg = (content: string, viewBox = "0 0 600 800") => `<svg viewBox="${viewBox}">${content}</svg>`;
const path = (d: string, attrs = '') => `<path fill="none" stroke="rgb(0%, 0%, 0%)" stroke-width="0.5" stroke-opacity="1" d="${d}" ${attrs}/>`;
const parse = (content: string) => readSvgGeometry(svg(content), { width: 600, height: 800 });
const rule = path("M 90 120 L 350 120");
function input(content: string): PdfTextExtraction {
  return { pageCount: 1, pageCountKnown: true, drawingFullyRead: true, ocr: false, pages: [{
    page: 1, text: "MATERIAL\nAL 6061-T6", ocrText: "", ocrStatus: "ok", wordGeometryComplete: true,
    words: [box("MATERIAL", 100, 100), ...phrase("AL 6061-T6", 100, 140)], ...parse(content),
  }] };
}
const infer = (pdfText: PdfTextExtraction) => inferDrawingSignalsFromPdf({ titleBlockApprovalEnabled: true, baseName: "upload", pdfText });

describe("I7 complete vector geometry", () => {
  it.each(["/Subtype /Form", "/Subtype /F#6frm", "/Type /ObjStm", "/Type /Obj#53tm", "/Encrypt 1 0 R"])(
    "source provenance survives Cairo flattening: %s", (source) => {
      expect(pdfSourceGeometryIssues(Buffer.from(source))).not.toEqual([]);
    });

  it.each([
    ["rectangle", "M 90 120 L 350 120 L 350 170 L 90 170 Z"],
    ["polyline", "M 90 80 L 90 120 L 350 120 L 350 170"],
    ["closed path", "M 90 120 L 350 120 Z"],
    ["split path", "M 90 120 L 125 120 M 125 120 L 350 120"],
  ])("classifies %s dividers and refuses a value across them", (_name, d) => {
    const data = input(path(d));
    expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
    expect(data.pages[0]!.vectorGeometry?.issues).toEqual([]);
    expect(infer(data).material.reviewNeeded).toBe(true);
  });

  it("classifies thin filled bars as rules while retaining the fill veto", () => {
    const data = input('<path fill="rgb(0%, 0%, 0%)" d="M 90 120 L 350 120 L 350 120.6 L 90 120.6 Z"/>');
    expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
    expect(infer(data).material.reasons).toContain("geometry_fill");
  });

  it.each([
    ["unclassified_path", path("M 100 110 A 10 10 0 0 1 150 110")],
    ["image_xobject", '<defs><image id="source-1" width="2" height="2"/></defs><use xlink:href="#source-1" transform="matrix(20,0,0,20,100,110)"/>'],
    ["form_xobject", '<defs><g id="surface-1"/></defs><use xlink:href="#surface-1"/>'],
    ["fill", '<path fill="rgb(0%, 0%, 0%)" d="M 100 110 L 150 110 L 150 130 Z"/>'],
    ["clip_path", `<g clip-path="url(#clip1)">${path("M 90 115 L 350 115")}</g>`],
    ["curve", path("M 90 110 C 150 110 200 130 350 130")],
  ])("%s in the region vetoes approval and never deletes existing rules", (cause, paint) => {
    expect(infer(input("")).material.reviewNeeded).toBe(false);
    for (const content of [paint+rule, rule+paint]) {
      const data = input(content);
      expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
      expect(infer(data).material.reviewNeeded).toBe(true);
      expect(infer(data).material.reasons).toContain(`geometry_${cause}`);
    }
    // The veto must work without a helpful separating border, too.
    expect(infer(input(paint)).material.reviewNeeded).toBe(true);
  });

  it.each(["rgb(85%, 85%, 85%)", "rgb(100%, 0%, 0%)"])(
    "%s is an understood divider and never deletes existing rules", (colour) => {
      const paint = path("M 90 115 L 350 115").replace("rgb(0%, 0%, 0%)", colour);
      expect(infer(input("")).material.reviewNeeded).toBe(false);
      for (const content of [paint, paint+rule, rule+paint]) {
        const data = input(content);
        expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 115 });
        if (content !== paint) expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
        expect(data.pages[0]!.vectorGeometry?.issues).toEqual([]);
        expect(infer(data).material.reviewNeeded).toBe(true);
        expect(infer(data).material.reasons).not.toContain("title_block_geometry_incomplete");
      }
    });

  it("located unsupported paint outside the title block does not erase its rules", () => {
    const gray = path("M 10 20 L 80 20").replace('rgb(0%, 0%, 0%)', 'rgb(85%, 85%, 85%)');
    expect(infer(input(gray)).material.reviewNeeded).toBe(false);
    expect(input(rule+gray).pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
    expect(infer(input(rule+gray)).material.reviewNeeded).toBe(true);
  });

  it("a curve crossing the region is incomplete even with endpoints outside it", () => {
    expect(infer(input(path("M 10 110 C 150 110 200 110 650 110"))).material.reviewNeeded).toBe(true);
  });

  it("an active clip cannot hide behind paint outside the title block", () => {
    const data = input(`<g clip-path="url(#clip1)">${path("M 10 20 L 80 20")}</g>`);
    expect(infer(data).material.reasons).toContain("geometry_clip_path");
  });

  it("viewBox mismatch vetoes every field on that page", () => {
    const data = input("");
    Object.assign(data.pages[0]!, readSvgGeometry(svg("", "0 0 590 800"), { width: 600, height: 800 }));
    const result = infer(data);
    for (const field of [result.material, result.finish, result.partNumber, result.revision, result.description]) {
      expect(field.reviewNeeded).toBe(true);
      expect(field.reasons).toContain("geometry_coordinate_frame_mismatch");
    }
  });

  // OVD-1169: poppler's SVG and word boxes are in the displayed frame; pdftotext prints the stored size.
  it.each([[90, true], [270, true], [-90, true], [450, true], [0, false], [180, false], [null, false]] as const)(
    "a /Rotate %s page is compared in its displayed frame (swapped: %s)", (rotation, swapped) => {
      const frame = displayedPageSize({ width: 600, height: 800 }, rotation);
      expect(frame).toEqual(swapped ? { width: 800, height: 600 } : { width: 600, height: 800 });
      const landscape = readSvgGeometry(svg("", "0 0 800 600"), frame).vectorGeometry;
      expect(landscape.complete).toBe(swapped);
      expect(landscape.issues.some((issue) => issue.cause === "coordinate_frame_mismatch")).toBe(!swapped);
    });

  it("the swapped size of a rotated page still vetoes a viewBox that differs from it", () => {
    const data = input("");
    Object.assign(data.pages[0]!, readSvgGeometry(svg("", "0 0 800 590"), displayedPageSize({ width: 600, height: 800 }, 90)));
    expect(data.pages[0]!.vectorGeometry?.complete).toBe(false);
    expect(infer(data).material.reasons).toContain("geometry_coordinate_frame_mismatch");
  });

  it("a word box outside the displayed frame keeps the frame unproven", () => {
    const frame = displayedPageSize({ width: 600, height: 800 }, 90);
    expect(wordsFitFrame([box("MATERIAL", 100, 100), box("EDGE", 700, 580)], frame)).toBe(true);
    expect(wordsFitFrame([box("MATERIAL", 100, 100), box("PAST", 700, 700)], frame)).toBe(false);
    expect(wordsFitFrame([box("PAST", 790, 100)], { width: 600, height: 800 })).toBe(false);
  });

  // OVD-1169: arcs and circles drawn as short polylines are diagonal segments. They are not rules, so they neither
  // count toward the 2,000-rule cap nor veto a cell, while the cap still applies to real horizontal and vertical rules.
  const polygon = (cx: number, cy: number, radius: number, segments: number) =>
    "M " + Array.from({ length: segments + 1 }, (_, index) => {
      const angle = (2 * Math.PI * index) / segments;
      return `${(cx + radius * Math.cos(angle)).toFixed(3)} ${(cy + radius * Math.sin(angle)).toFixed(3)}`;
    }).join(" L ");

  it("a 3,000-segment polyline circle crossing the cell neither trips the rule cap nor vetoes it", () => {
    const data = input(path(polygon(200, 120, 60, 3_000)) + rule);
    const geometry = data.pages[0]!.vectorGeometry!;
    expect(geometry.complete).toBe(true);
    expect(geometry.issues).toEqual([]);
    expect(geometry.rules!.length).toBeLessThan(2_000);
    expect(geometry.rules!.every((r) => Math.abs(r.x0 - r.x1) < 0.01 || Math.abs(r.y0 - r.y1) < 0.01)).toBe(true);
    expect(data.pages[0]!.borders).toContainEqual({ x0: 90, x1: 350, y: 120 });
    const away = input(path(polygon(400, 600, 60, 3_000)));
    expect(away.pages[0]!.vectorGeometry?.complete).toBe(true);
    expect(infer(away).material.reviewNeeded).toBe(false);
  });

  it.each([
    ["horizontal", (x: number, y: number) => `M ${x} ${y} L ${x + 3} ${y}`],
    ["vertical", (x: number, y: number) => `M ${x} ${y} L ${x} ${y + 3}`],
  ] as const)("2,100 short %s ticks still trip the rule cap", (_name, tick) => {
    const ticks = Array.from({ length: 2_100 }, (_, index) => tick(10 + (index % 70) * 8, 300 + Math.floor(index / 70) * 10)).join(" ");
    const data = input(path(ticks));
    expect(data.pages[0]!.vectorGeometry?.complete).toBe(false);
    expect(data.pages[0]!.vectorGeometry?.issues.map((issue) => issue.cause)).toContain("border_limit");
    expect(infer(data).material.reasons).toContain("geometry_border_limit");
  });

  // OVD-1174: one long straight stroke through a value's word boxes vetoes it; arcs (many short segments) do not.
  describe("strike-through strokes", () => {
    // The value "AL 6061-T6" is set at y 140 with 9.9 pt tall boxes (ending near y 150), from x 100 to about 160.
    const through = path("M 98 153 L 162 137");
    const strikes = (content: string) => parse(content).vectorGeometry.strikes!;

    it("keeps individual diagonal strokes of at least the minimum length, and nothing else", () => {
      expect(MIN_STRIKE_POINTS).toBe(2);
      expect(strikes(path("M 10 10 L 70 40"))).toEqual([{ x0: 10, y0: 10, x1: 70, y1: 40 }]);
      expect(strikes(path("M 10 10 L 11 10.5"))).toEqual([]); // an arc step: under the minimum
      expect(strikes(path("M 10 10 L 70 10 L 70 40"))).toEqual([]); // rules are in `rules`, not here
      expect(strikes(path("M 10 10 L 70 40").replace("rgb(0%, 0%, 0%)", "white"))).toEqual([]); // white paint has its own issue
      expect(strikes(path("M 10 10 L 70 40").replace('stroke="rgb(0%, 0%, 0%)"', 'stroke="none"'))).toEqual([]);
      expect(strikes(path(polygon(200, 120, 60, 3_000)))).toEqual([]);
      expect(strikes(path("M 10 10 L 70 40 Z"))).toHaveLength(2); // both ways of a closed path are strokes
    });

    it("sends a value to review when the stroke crosses its words, and not when it stays clear of them", () => {
      expect(infer(input("")).material.reviewNeeded).toBe(false);
      const struck = infer(input(through)).material;
      expect(struck.reviewNeeded).toBe(true);
      expect(struck.reasons).toContain("geometry_strike_through_value");
      for (const clear of [path("M 98 165 L 162 175"), path("M 170 130 L 230 160"), path("M 300 300 L 400 380")]) {
        const result = infer(input(clear)).material;
        expect(result.reviewNeeded).toBe(false);
        expect(result.reasons).not.toContain("geometry_strike_through_value");
      }
    });

    it("does not let a stroke shorter than the text is tall veto the value it touches", () => {
      expect(infer(input(path("M 120 142 L 123 145"))).material.reviewNeeded).toBe(false);
    });

    it("a 3,000-segment circle drawn through the value does not veto it, while one long stroke on top of it does", () => {
      const circle = path(polygon(130, 145, 40, 3_000));
      expect(infer(input(circle)).material.reviewNeeded).toBe(false);
      expect(infer(input(circle + through)).material.reasons).toContain("geometry_strike_through_value");
    });

    it("keeps at most the cap of candidates and a further one is a limit issue that vetoes", () => {
      const diagonals = (count: number) => path(Array.from({ length: count }, (_, index) =>
        `M ${10 + (index % 50) * 10} ${300 + Math.floor(index / 50) * 10} L ${14 + (index % 50) * 10} ${303 + Math.floor(index / 50) * 10}`).join(" "));
      const atCap = input(diagonals(MAX_STRIKE_CANDIDATES));
      expect(atCap.pages[0]!.vectorGeometry?.strikes).toHaveLength(MAX_STRIKE_CANDIDATES);
      expect(atCap.pages[0]!.vectorGeometry?.complete).toBe(true);
      expect(infer(atCap).material.reviewNeeded).toBe(false);
      const over = input(diagonals(MAX_STRIKE_CANDIDATES + 1));
      expect(over.pages[0]!.vectorGeometry?.strikes).toHaveLength(MAX_STRIKE_CANDIDATES);
      expect(over.pages[0]!.vectorGeometry?.complete).toBe(false);
      expect(over.pages[0]!.vectorGeometry?.issues.map((issue) => issue.cause)).toContain("strike_limit");
      expect(infer(over).material.reasons).toContain("geometry_strike_limit");
    });

    it("judges a value that could not be located against its region, or the whole page, never more loosely", () => {
      const geometry = parse(through).vectorGeometry;
      const region = { x0: 90, y0: 130, x1: 200, y1: 160 };
      const elsewhere = parse(path("M 400 300 L 480 360")).vectorGeometry;
      expect(geometryIssuesInRegion(geometry, region, { boxes: [] })).toContain("strike_through_value");
      expect(geometryIssuesInRegion(elsewhere, region, { boxes: [] })).not.toContain("strike_through_value");
      expect(geometryIssuesInRegion(elsewhere, undefined, {})).toContain("strike_through_value");
      expect(geometryIssuesInRegion(elsewhere, undefined, undefined)).not.toContain("strike_through_value"); // empty cell
    });

    it("tests a segment against a box exactly", () => {
      const b = { x0: 0, y0: 0, x1: 10, y1: 10 };
      expect(segmentTouchesBox({ x0: -5, y0: -5, x1: 15, y1: 15 }, b)).toBe(true);
      expect(segmentTouchesBox({ x0: -5, y0: 20, x1: 20, y1: -5 }, b)).toBe(true);
      expect(segmentTouchesBox({ x0: 11, y0: 0, x1: 30, y1: 30 }, b)).toBe(false);
      expect(segmentTouchesBox({ x0: -20, y0: 12, x1: 20, y1: 40 }, b)).toBe(false);
      expect(segmentTouchesBox({ x0: 5, y0: 5, x1: 6, y1: 7 }, b)).toBe(true);
    });

    it("merges overlapping and nearly abutting collinear rules, but not gaps or different axes", () => {
      const box = { x0: 0, y0: 0, x1: 10, y1: 10 };
      const causes = (rules: Array<{ x0: number; y0: number; x1: number; y1: number }>) =>
        geometryIssuesInRegion({ complete: true, issues: [], rules }, box, { boxes: [box] });
      const line = (x0: number, x1: number, y = 5) => ({ x0, x1, y0: y, y1: y });
      expect(causes([line(0, 3), line(2, 5), line(5.005, 8, 5.005)])).toContain("strike_through_value");
      expect(causes([line(0, 3), line(3.1, 6), line(6.1, 9)])).not.toContain("strike_through_value");
      expect(causes([line(0, 3), line(3, 6, 5.1), line(6, 9)])).not.toContain("strike_through_value");
    });

    it("strikes narrow words with short merged rules, but ignores boundary touches", () => {
      const box = { x0: 10, y0: 10, x1: 14, y1: 30 };
      const causes = (rules: Array<{ x0: number; y0: number; x1: number; y1: number }>) =>
        geometryIssuesInRegion({ complete: true, issues: [], rules }, box, { boxes: [box] });
      expect(causes([{ x0: 10, y0: 20, x1: 12, y1: 20 }, { x0: 12, y0: 20, x1: 14, y1: 20 }])).toContain("strike_through_value");
      expect(causes([{ x0: 0, y0: 20, x1: 10, y1: 20 }])).not.toContain("strike_through_value");
      expect(causes([{ x0: 12, y0: 0, x1: 12, y1: 10 }])).not.toContain("strike_through_value");
      expect(causes([{ x0: 0, y0: 10, x1: 20, y1: 10 }])).not.toContain("strike_through_value");
    });
  });

  it("missing or partial SVG geometry cannot prove an empty region", () => {
    const data = input("");
    delete data.pages[0]!.vectorGeometry;
    expect(infer(data).material.reasons).toContain("geometry_vector_geometry_unavailable");
    Object.assign(data.pages[0]!, readSvgGeometry('<svg viewBox="0 0 600 800">'+rule, { width: 600, height: 800 }));
    expect(data.pages[0]!.borders).toHaveLength(1);
    expect(infer(data).material.reviewNeeded).toBe(true);
  });
});
