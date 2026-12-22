// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import map from "../../e2e/journeys/control-map.json";

type Entry = { id: string; route: string; fixture: string; selector: string; action: string; outcome: string; assertion: string; file: string };

const CONTROL_ATTRIBUTE = "data-control-id";

function check(entries: Entry[], sources: Record<string, string>): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const controls = new Set<string>();
  const assertions = new Map<string, Set<string>>();
  const assertionFiles = new Set(entries.map((entry) => entry.file));
  for (const [file, text] of Object.entries(sources)) {
    // Attribute matching below uses getText(), an exact source slice. A file
    // without that spelling can only contribute a mapped journey assertion.
    if (!assertionFiles.has(file) && !text.includes(CONTROL_ATTRIBUTE)) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const containsSkip = (node: ts.Node): boolean =>
      (ts.isCallExpression(node) && /^(?:test|it)\.(?:skip|fixme)$/.test(node.expression.getText(tree))) ||
      ts.forEachChild(node, containsSkip) === true;
    const hasFixture = (node: ts.CallExpression): boolean => node.arguments.some((arg) => {
      if (ts.isStringLiteral(arg)) return /(?:^|\s)@fixture(?:\s|$)/.test(arg.text);
      if (!ts.isObjectLiteralExpression(arg)) return false;
      return arg.properties.some((property) => ts.isPropertyAssignment(property) && property.name.getText(tree) === "tag" &&
        (ts.isStringLiteral(property.initializer) ? property.initializer.text === "@fixture" :
          ts.isArrayLiteralExpression(property.initializer) && property.initializer.elements.some((element) => ts.isStringLiteral(element) && element.text === "@fixture")));
    });
      const scopeSkip = (n: ts.Node): boolean => {
        if (ts.isCallExpression(n)) {
          const call = n.expression.getText(tree);
          if (/^(?:test|it)\.(?:skip|fixme)$/.test(call)) {
            // A title and callback declare a separate skipped test, not a scope modifier.
            return !(n.arguments[0] && ts.isStringLiteral(n.arguments[0]) &&
              n.arguments.some((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)));
          }
          if (/^(?:test|it)(?:\.(?:skip|fixme|only))?$/.test(call) || /describe/.test(call)) return false;
        }
        return ts.forEachChild(n, scopeSkip) === true;
      };
    function visit(node: ts.Node, skipped = false, fixture = false) {
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(tree);
        const isDescribe = /^(?:(?:test|it)\.)?describe(?:\.(?:skip|fixme|only))?$/.test(name);
        if (isDescribe) {
          const body = node.arguments.find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
          skipped ||= /\.(?:skip|fixme|only)$/.test(name) || (!!body && scopeSkip(body.body));
          fixture ||= hasFixture(node);
        }
        if (!skipped && /^(?:test|it)$/.test(name) && (fixture || hasFixture(node)) && !node.arguments.slice(1).some(containsSkip) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
          if (!assertions.has(file)) assertions.set(file, new Set());
          assertions.get(file)!.add(node.arguments[0].text);
        }
      }
      if (file.startsWith("src/") && ts.isJsxAttribute(node) && node.name.getText(tree) === CONTROL_ATTRIBUTE && node.initializer) {
        function literals(n: ts.Node) {
          if (ts.isStringLiteral(n)) controls.add(n.text);
          else if (ts.isConditionalExpression(n)) { literals(n.whenTrue); literals(n.whenFalse); }
          else if (ts.isJsxExpression(n) && n.expression) literals(n.expression);
          else if (n.kind !== ts.SyntaxKind.Identifier || n.getText(tree) !== "undefined") errors.push(`unsupported control id in ${file}`);
        }
        literals(node.initializer);
      }
      ts.forEachChild(node, (child) => visit(child, skipped, fixture));
    }
    visit(tree, scopeSkip(tree));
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
  it("checks each mapped assertion file even when it contains no control attributes", () => {
    const second = { ...entry, id: "other", selector: "[data-control-id=other]", file: "src/other.test.ts" };
    const assertion = 'test("works", { tag: "@fixture" }, () => {})';
    const sources = {
      "src/view.tsx": '<button data-control-id={active ? "example" : "other"} />',
      "src/unlisted.test.ts": assertion,
      [entry.file]: assertion,
    };
    expect(check([entry, second], { ...sources, [second.file]: assertion })).toEqual([]);
    expect(check([entry, second], sources)).toEqual(["missing assertion: other"]);
    const skipped = assertion.replace("test(", "test.skip(");
    expect(check([entry, second], { ...sources, [second.file]: skipped })).toEqual(["missing assertion: other"]);
  });
  it("still finds new and unsupported control IDs outside mapped journeys", () => {
    const file = "src/mixed.tsx";
    const errors = check([{ ...entry, file }], {
      [file]: `${control}; test("works", { tag: "@fixture" }, () => {})`,
      "src/extra.tsx": `<button
        data-control-id={active ? "unlisted" : dynamicId} />`,
    });
    expect(errors).toEqual(["unsupported control id in src/extra.tsx", "unmapped control: unlisted"]);
  });
  it("does not accept an attribute in a comment as a real control", () => {
    expect(check([entry], {
      "src/comment.tsx": `// ${control}`,
      [entry.file]: 'test("works", { tag: "@fixture" }, () => {})',
    })).toEqual(["missing control: example"]);
  });
  it("allows titled skipped siblings without skipping the mapped assertion", () => {
    for (const api of ["test", "it"]) for (const modifier of ["skip", "fixme"]) {
      for (const sibling of [`${api}.${modifier}("other", () => {})`, `${api}.${modifier}("other", { tag: "@fixture" }, () => {})`]) {
        for (const source of [
          `${sibling}; ${api}("works", { tag: "@fixture" }, () => {})`,
          `${api}.describe("group", { tag: "@fixture" }, () => { ${sibling}; ${api}("works", () => {}) })`,
        ]) {
          expect(check([entry], { "src/a.tsx": control, "journey.ts": source })).toEqual([]);
        }
      }
    }
  });
  it("rejects skipped or focused assertions and enclosing skips", () => {
    for (const skipped of [
      ...["test", "it"].flatMap((api) => ["skip", "fixme"].flatMap((modifier) => [
        `${api}.${modifier}("works", { tag: "@fixture" }, () => {})`,
        `${api}.describe("group", { tag: "@fixture" }, () => { ${api}.${modifier}(); ${api}("works", () => {}) })`,
      ])),
      'test.skip("works", { tag: "@fixture" }, () => {})', 'it.fixme("works", { tag: "@fixture" }, () => {})',
      'test.only("works", { tag: "@fixture" }, () => {})',
      'test.describe.skip("group", { tag: "@fixture" }, () => { test("works", () => {}) })',
      'test.describe("group", { tag: "@fixture" }, () => { test.skip(); test("works", () => {}) })',
      ...["beforeEach", "beforeAll"].flatMap((hook) => ["skip", "fixme"].map((modifier) =>
        `test.describe("group", { tag: "@fixture" }, () => { test.${hook}(() => { test.${modifier}(); }); test("works", () => {}) })`)),
      'test("works", { tag: "@fixture" }, () => { test.skip(); })',
      'test.beforeEach(() => { test.fixme(); }); test("works", { tag: "@fixture" }, () => {})',
    ]) {
      expect(check([entry], { "src/a.tsx": control, "journey.ts": skipped })).toContain("missing assertion: example");
    }
  });
  it("requires the fixture lane", () => {
    expect(check([entry], { "src/a.tsx": control, "journey.ts": 'test("works", () => {})' })).toContain("missing assertion: example");
    for (const source of ['test("works", { tag: "@fixture" }, () => {})', 'test.describe("group", { tag: ["@fixture"] }, () => { test("works", () => {}) })']) {
      expect(check([entry], { "src/a.tsx": control, "journey.ts": source })).toEqual([]);
    }
  });
});
