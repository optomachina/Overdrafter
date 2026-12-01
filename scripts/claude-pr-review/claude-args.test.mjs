import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildClaudeArgs, minifySchema, shellSingleQuote } from "./claude-args.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const schemaText = readFileSync(join(HERE, "seat.schema.json"), "utf8");

describe("buildClaudeArgs", () => {
  it("passes minified schema JSON, not a file path, as the --json-schema value", () => {
    const args = buildClaudeArgs({
      model: "opus",
      trustedRoot: "/tmp/trusted",
      headDir: "/tmp/head",
      schemaText,
    });
    expect(args).toContain("--model opus");
    expect(args).toContain("--add-dir '/tmp/trusted'");
    expect(args).toContain("--add-dir '/tmp/head'");
    expect(args).not.toMatch(/--json-schema\s+\//);
    const match = args.match(/--json-schema (.*)$/);
    expect(match, args).toBeTruthy();
    expect(match[1].startsWith("'") && match[1].endsWith("'")).toBe(true);
    const parsed = JSON.parse(match[1].slice(1, -1));
    expect(parsed).toEqual(JSON.parse(minifySchema(schemaText)));
    expect(parsed.required).toEqual(["verdict", "notes", "findings"]);
  });

  it("shell-quotes values that contain spaces or quotes", () => {
    expect(shellSingleQuote("a b")).toBe("'a b'");
    expect(shellSingleQuote("it's")).toBe("'it'\\''s'");
  });
});
