import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const JOBS = ["lint", "typecheck", "test", "unit", "browser-test", "build", "rls-deny-coverage", "verify-worker", "extraction-gate", "ovd420-recovery-egress-network", "ovd591-qualification", "ovd591-retention-qualification", "free-quote-sql-qualification", "migration-immutability"];
const sqlJobs = ["lint", "unit", "test", "browser-test", "rls-deny-coverage", "migration-immutability", "ovd591-qualification", "ovd591-retention-qualification", "free-quote-sql-qualification"];
const all = () => Object.fromEntries(JOBS.map((job) => [job, true]));

export function selectJobs(paths, event = "pull_request") {
  if (event !== "pull_request" || !Array.isArray(paths) || paths.length === 0) return all();
  const selected = new Set();
  for (const path of paths) {
    if (typeof path !== "string" || !path || path.startsWith("/") || path.split("/").some((part) => !part || part === "." || part === "..")) return all();
    const name = path.split("/").at(-1);
    if (/\.config\.[^/]+$/i.test(name) || /^(package(?:-lock)?\.json|npm-shrinkwrap\.json|tsconfig[^/]*|(?:vite|vitest|playwright|eslint)\.config\.[^/]+|\.eslintrc[^/]*)$/i.test(name) ||
        /^(\.github|shared|scripts)\//.test(path) || /^(docs\/migration-drafts\/|docs\/agent-graph\/|docs\/sensitive-paths\.json$)/.test(path)) return all();
    let jobs;
    // Agent control-plane files are checked by the test job, which also runs for
    // any docs path because its validators read docs; edge functions are
    // type-checked and bundled with the app.
    if (/^(AGENTS|AGENTS\.override|CLAUDE|CLAUDE\.local|GEMINI|WORKFLOW)\.md$/i.test(name) || (path.endsWith(".md") && !path.includes("/")) || path.startsWith("supabase/functions/")) return all();
    if (path.endsWith(".sql") || path.startsWith("supabase/")) jobs = sqlJobs;
    else if (path.startsWith("src/")) jobs = ["lint", "typecheck", "unit", "browser-test", "build", "test", "ovd591-qualification", "verify-worker", "extraction-gate"];
    else if (path.startsWith("worker/")) jobs = ["lint", "typecheck", "unit", "browser-test", "verify-worker", "extraction-gate", "test", "ovd591-qualification"];
    else if (path.startsWith("e2e/")) jobs = ["lint", "unit", "browser-test"];
    else if (path.startsWith("docs/") || path.endsWith(".md")) jobs = ["lint", "unit", "test", "ovd591-qualification"];
    else return all();
    for (const job of jobs) selected.add(job);
  }
  return Object.fromEntries(JOBS.map((job) => [job, selected.has(job)]));
}

export function changedPaths(base, head, run = execFileSync) {
  try {
    if (!/^[a-f0-9]{40,64}$/i.test(base) || !/^[a-f0-9]{40,64}$/i.test(head)) return null;
    const output = run("git", ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`, "--"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (!output || !output.endsWith("\0")) return null;
    return output.slice(0, -1).split("\0");
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [event, base, head] = process.argv.slice(2);
  const selection = selectJobs(event === "pull_request" ? changedPaths(base, head) : null, event);
  for (const [job, needed] of Object.entries(selection)) console.log(`${job}=${needed}`);
}
