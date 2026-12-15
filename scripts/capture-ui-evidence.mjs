#!/usr/bin/env node
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const map = JSON.parse(readFileSync(new URL("../e2e/journeys/control-map.json", import.meta.url), "utf8"));
const arg = process.argv[2];
if (arg === "--help") {
  console.log("Usage: node scripts/capture-ui-evidence.mjs <control-id|--all> [evidence-directory]");
  process.exit(0);
}
const selected = arg === "--all" ? map : map.filter((entry) => entry.id === arg);
if (!selected.length || process.argv.length > 4) {
  console.error("Unknown control. Use --help for usage.");
  process.exit(2);
}
const evidence = resolve(process.argv[3] ?? "output/playwright/ui-control-map", new Date().toISOString().replaceAll(":", "-"));
mkdirSync(evidence, { recursive: true });
const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
if (sha.status !== 0) { console.error("Cannot determine git revision"); process.exit(1); }
let failed = false;
for (const entry of selected) {
  const dir = resolve(evidence, entry.id);
  mkdirSync(dir, { recursive: true });
  const result = spawnSync(process.execPath, ["node_modules/@playwright/test/cli.js", "test", entry.file, "--grep", entry.assertion, "--workers=1", "--trace=on", `--output=${dir}`], { cwd: root, env: { ...process.env, PLAYWRIGHT_SKIP_AUTH_SETUP: "1" }, stdio: "inherit" });
  writeFileSync(resolve(dir, "identity.json"), JSON.stringify({ sha: sha.stdout.trim(), fixture: entry.fixture, route: entry.route, control: entry.id }, null, 2) + "\n");
  failed ||= result.status !== 0;
  console.log(`${entry.id}: ${result.status === 0 ? "PASS" : "FAIL"} (${dir})`);
}
process.exit(failed ? 1 : 0);
