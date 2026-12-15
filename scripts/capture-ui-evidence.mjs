#!/usr/bin/env node
// Runs mapped control journeys with traces on and records before/after
// screenshots, the git revision and the fixture identity per control.
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outputRoot = resolve(root, "output");
const BIN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const map = JSON.parse(readFileSync(new URL("../e2e/journeys/control-map.json", import.meta.url), "utf8"));
const [arg, target] = process.argv.slice(2);

if (arg === "--help") {
  console.log("Usage: node scripts/capture-ui-evidence.mjs <control-id|--all> [directory under output/]");
  process.exit(0);
}
const selected = arg === "--all" ? map : map.filter((entry) => entry.id === arg);
if (!selected.length || process.argv.length > 4) {
  console.error("Unknown control. Use --help for usage.");
  process.exit(2);
}
// Evidence stays inside the git-ignored output directory.
const parent = resolve(outputRoot, target ?? "playwright/ui-control-map");
const inside = relative(outputRoot, parent);
if (inside.startsWith("..") || isAbsolute(inside)) {
  console.error("The evidence directory must be under output/.");
  process.exit(2);
}
const git = BIN_DIRS.map((dir) => join(dir, "git")).find((candidate) => existsSync(candidate));
const sha = git ? spawnSync(git, ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }) : null;
if (!sha || sha.status !== 0) {
  console.error("Cannot determine git revision");
  process.exit(1);
}
const evidence = resolve(parent, new Date().toISOString().replaceAll(":", "-"));
let failed = false;
for (const entry of selected) {
  const dir = resolve(evidence, entry.id);
  mkdirSync(dir, { recursive: true });
  const cliPath = resolve(root, "node_modules/@playwright/test/cli.js");
  const result = spawnSync(process.execPath, [cliPath, "test", entry.file, "--grep", entry.assertion, "--workers=1", "--trace=on", `--output=${dir}`], { cwd: root, env: { ...process.env, PLAYWRIGHT_SKIP_AUTH_SETUP: "1" }, stdio: "inherit" });
  writeFileSync(resolve(dir, "identity.json"), JSON.stringify({ sha: sha.stdout.trim(), fixture: entry.fixture, route: entry.route, control: entry.id }, null, 2) + "\n");
  failed ||= result.status !== 0;
  console.log(`${entry.id}: ${result.status === 0 ? "PASS" : "FAIL"} (${relative(root, dir)})`);
}
process.exit(failed ? 1 : 0);
