/**
 * Build claude_args for anthropics/claude-code-action.
 * `--json-schema` must be inline JSON, not a file path: the CLI JSON.parses
 * the value, and a path starting with `/` fails with "Unrecognized token '/'".
 * Never prints env or secrets.
 */
import { readFileSync } from "node:fs";
import { isEntryPoint } from "../lib/entry-point.mjs";

export function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function minifySchema(text) {
  return JSON.stringify(JSON.parse(text));
}

export function buildClaudeArgs({ model, trustedRoot, headDir, schemaText }) {
  if (!model || !trustedRoot || !headDir) throw new Error("model, trustedRoot and headDir are required");
  const schema = minifySchema(schemaText);
  if (!schema.startsWith("{")) throw new Error("seat schema must be a JSON object");
  return [
    "--model", model,
    "--max-turns", "40",
    "--add-dir", shellSingleQuote(trustedRoot),
    "--add-dir", shellSingleQuote(headDir),
    "--json-schema", shellSingleQuote(schema),
  ].join(" ");
}

export function main(env = process.env) {
  const trustedRoot = env.TRUSTED_ROOT;
  const schemaText = readFileSync(`${trustedRoot}/scripts/claude-pr-review/seat.schema.json`, "utf8");
  return buildClaudeArgs({
    model: env.MODEL,
    trustedRoot,
    headDir: `${env.GITHUB_WORKSPACE}/head`,
    schemaText,
  });
}

if (isEntryPoint(import.meta.url)) {
  try {
    process.stdout.write(`${main()}\n`);
  } catch (error) {
    process.stderr.write(`claude-pr-review/claude-args: ${error.message}\n`);
    process.exit(1);
  }
}
