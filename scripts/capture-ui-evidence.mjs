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
  console.log("Usage: node scripts/capture-ui-evidence.mjs <control-id|--all> [directory under output/playwright/]");
  process.exit(0);
}
const selected = arg === "--all" ? map : map.filter((entry) => entry.id === arg);
if (!selected.length || process.argv.length > 4) {
  console.error("Unknown control. Use --help for usage.");
  process.exit(2);
}
// Evidence stays inside the git-ignored output/playwright directory.
const parent = resolve(outputRoot, target ?? "playwright/ui-control-map");
const inside = relative(resolve(outputRoot, "playwright"), parent);
if (inside.startsWith("..") || isAbsolute(inside)) {
  console.error("The evidence directory must be under output/playwright/.");
  process.exit(2);
}
const git = BIN_DIRS.map((dir) => join(dir, "git")).find((candidate) => existsSync(candidate));
const sha = git ? spawnSync(git, ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }) : null;
if (!sha || sha.status !== 0) {
  console.error("Cannot determine git revision");
  process.exit(1);
}
const status = spawnSync(git, ["status", "--porcelain", "-z"], { cwd: root, encoding: "utf8" });
if (status.status !== 0) {
  console.error("Cannot determine git status");
  process.exit(1);
}
const records = status.stdout.split("\0");
const changedPaths = [];
for (let i = 0; i < records.length && records[i]; i++) {
  changedPaths.push(records[i].slice(3));
  if (/[RC]/.test(records[i].slice(0, 2))) changedPaths.push(records[++i]);
}
const dirty = changedPaths.length > 0;
if (dirty) console.warn("Warning: working tree is dirty; evidence includes uncommitted changes.");
const evidence = resolve(parent, new Date().toISOString().replaceAll(":", "-"));
let failed = false;
for (const entry of selected) {
  const dir = resolve(evidence, entry.id);
  mkdirSync(dir, { recursive: true });
  const cliPath = resolve(root, "node_modules/@playwright/test/cli.js");
  const reportPath = resolve(dir, "report.json");
  const result = spawnSync(process.execPath, [cliPath, "test", entry.file, "--grep", entry.assertion, "--workers=1", "--trace=on", "--reporter=json", `--output=${dir}`], { cwd: root, env: { ...process.env, PLAYWRIGHT_SKIP_AUTH_SETUP: "1", PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath }, stdio: "inherit" });
  writeFileSync(resolve(dir, "identity.json"), JSON.stringify({ sha: sha.stdout.trim(), dirty, changedPaths, fixture: entry.fixture, route: entry.route, control: entry.id }, null, 2) + "\n");
  let passed = false;
  try {
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const tests = [];
    const collect = (suite) => {
      for (const spec of suite.specs ?? []) tests.push(...spec.tests);
      for (const child of suite.suites ?? []) collect(child);
    };
    for (const suite of report.suites ?? []) collect(suite);
    passed = tests.length > 0 && tests.every((test) => test.results.length > 0 && test.results.every((run) => run.status === "passed"));
  } catch {
    console.error(`Cannot read Playwright report for ${entry.id}`);
  }
  const success = result.status === 0 && passed;
  failed ||= !success;
  console.log(`${entry.id}: ${success ? "PASS" : "FAIL"} (${relative(root, dir)})`);
}
process.exit(failed ? 1 : 0);
