// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import map from "../../e2e/journeys/control-map.json";

type Entry = { id: string; route: string; fixture: string; selector: string; action: string; outcome: string; assertion: string; file: string };

function check(entries: Entry[], sources: Record<string, string>): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const controls = new Set<string>();
  const assertions = new Map<string, Set<string>>();
  for (const [file, text] of Object.entries(sources)) {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    function visit(node: ts.Node, skipped = false) {
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(tree);
        const isSkip = /^(?:test|it|describe)(?:\.describe)?\.(?:skip|fixme)$/.test(name);
        skipped ||= isSkip;
        const containsSkip = (n: ts.Node): boolean =>
          (ts.isCallExpression(n) && /^(?:test|it)\.(?:skip|fixme)$/.test(n.expression.getText(tree))) ||
          ts.forEachChild(n, containsSkip) === true;
        if (!skipped && /^(?:test|it)$/.test(name) && !node.arguments.slice(1).some(containsSkip) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
          if (!assertions.has(file)) assertions.set(file, new Set());
          assertions.get(file)!.add(node.arguments[0].text);
        }
      }
      if (file.startsWith("src/") && ts.isJsxAttribute(node) && node.name.getText(tree) === "data-control-id" && node.initializer) {
        function literals(n: ts.Node) {
          if (ts.isStringLiteral(n)) controls.add(n.text);
          else if (ts.isConditionalExpression(n)) { literals(n.whenTrue); literals(n.whenFalse); }
          else if (ts.isJsxExpression(n) && n.expression) literals(n.expression);
          else if (n.kind !== ts.SyntaxKind.Identifier || n.getText(tree) !== "undefined") errors.push(`unsupported control id in ${file}`);
        }
        literals(node.initializer);
      }
      ts.forEachChild(node, (child) => visit(child, skipped));
    }
    visit(tree);
  }
  for (const entry of entries) {
    if (!entry.id || !/^[a-z0-9-]+$/.test(entry.id) || ids.has(entry.id)) errors.push(`invalid or duplicate id: ${entry.id}`);
    ids.add(entry.id);
    if (!entry.route?.startsWith("/") || !entry.fixture || entry.selector !== `[data-control-id=${entry.id}]` || !["click", "ctrl-click"].includes(entry.action) || !entry.outcome || !entry.assertion || !entry.file) errors.push(`invalid entry: ${entry.id}`);
    if (!controls.has(entry.id)) errors.push(`missing control: ${entry.id}`);
    if (!assertions.get(entry.file)?.has(entry.assertion)) errors.push(`missing assertion: ${entry.id}`);
  }
  for (const id of controls) if (!ids.has(id)) errors.push(`unmapped control: ${id}`);
  return errors;
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : /\.[cm]?[jt]sx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}

describe("control map", () => {
  it("covers controls with executable assertions", () => {
    const paths = [...files("src"), ...new Set(map.map((entry) => entry.file))];
    const sources = Object.fromEntries(paths.map((path) => [path, readFileSync(path, "utf8")]));
    expect(check(map, sources)).toEqual([]);
  });
  const entry: Entry = { id: "example", route: "/", fixture: "fixture", selector: "[data-control-id=example]", action: "click", outcome: "heading", assertion: "works", file: "journey.ts" };
  const control = '<button data-control-id="example" />';
  it("rejects unmapped controls", () => expect(check([], { "src/a.tsx": control })).toContain("unmapped control: example"));
  it("rejects missing assertions", () => expect(check([entry], { "src/a.tsx": control })).toContain("missing assertion: example"));
  it("rejects skipped assertions", () => {
    for (const skipped of ['test.skip("works", () => {})', 'it.skip("works", () => {})', 'test.fixme("works", () => {})', 'test.describe.skip("group", () => { test("works", () => {}) })', 'test("works", () => { test.skip(); })']) {
      expect(check([entry], { "src/a.tsx": control, "journey.ts": skipped })).toContain("missing assertion: example");
    }
  });
});
