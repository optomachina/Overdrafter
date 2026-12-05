/**
 * Print which tool calls Claude Code denied in a claude-code-action run.
 * Reads the action's execution file and prints only the tool name and the
 * denied command or path (truncated). Never prints env, secrets, or tool output.
 */
import { existsSync, readFileSync } from "node:fs";
import { isEntryPoint } from "../lib/entry-point.mjs";

const MAX = 300;

export function listDenials(messages) {
  const list = Array.isArray(messages) ? messages : [messages];
  const out = [];
  for (const message of list) {
    if (message?.type !== "result" || !Array.isArray(message.permission_denials)) continue;
    for (const denial of message.permission_denials) {
      const input = denial?.tool_input ?? {};
      const detail = String(input.command ?? input.file_path ?? input.path ?? input.pattern ?? "");
      out.push(`${denial?.tool_name ?? "unknown"}: ${detail.length > MAX ? `${detail.slice(0, MAX)}…` : detail}`);
    }
  }
  return out;
}

export function main(env = process.env) {
  const file = env.EXEC_FILE;
  if (!file || !existsSync(file)) return "no execution file";
  const denials = listDenials(JSON.parse(readFileSync(file, "utf8")));
  return denials.length ? `permission denials (${denials.length}):\n${denials.join("\n")}` : "permission denials: none";
}

if (isEntryPoint(import.meta.url)) {
  try {
    process.stdout.write(`${main()}\n`);
  } catch (error) {
    process.stdout.write(`claude-pr-review/report-denials: ${error.message}\n`);
  }
}
