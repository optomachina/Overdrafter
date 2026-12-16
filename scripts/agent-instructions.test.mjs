// @vitest-environment node
// Agent instruction catalog check: skill references, links, portable paths and
// neutral wording in the files agents read first.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

const SKILL_ROOTS = [".agents/skills", ".codex/skills"];
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", "REPO_MAP.md", "WORKFLOW.md", "docs/agent-graph/README.md"];
// The provider go-live template pre-checks this exact signature, so it is a contract string, not prose.
const ALLOWED_PHRASES = ["Signed: Grok Bot under Blaine Wilson standing authority", "Grok Bot under Blaine Wilson standing authority"];

function walk(dir) {
  const abs = path.join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap((name) => {
    const rel = path.posix.join(dir, name);
    if (rel === '.claude/worktrees') return [];
    return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : [rel];
  });
}

export const skillNames = () => SKILL_ROOTS.flatMap((dir) => (existsSync(path.join(root, dir)) ? readdirSync(path.join(root, dir)) : []))
  .filter((name) => SKILL_ROOTS.some((dir) => existsSync(path.join(root, dir, name, "SKILL.md"))));

/** Skill names a Routing-style bullet "- `name`: ..." names that no skill root provides. */
export function missingSkillRefs(text, known) {
  return [...text.matchAll(/^- `([a-z][a-z0-9-]*)`(?: \(`[^`]+`\))?:/gm)].map((m) => m[1]).filter((name) => !known.includes(name));
}

/** Backticked repo paths under the agent roots that do not exist. */
export function missingAgentPaths(text, exists) {
  return [...text.matchAll(/`(\.(?:agents|codex|claude)\/[^`\s]+)`/g)].map((m) => m[1]).filter((p) => !exists(p.replace(/[.,;:]$/, "")));
}

function headingSlugs(text) {
  const slugs = new Set();
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!heading) continue;
    const base = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M} -]/gu, "").replace(/ /g, "-");
    let slug = base;
    for (let n = 1; slugs.has(slug); n++) slug = `${base}-${n}`;
    slugs.add(slug);
  }
  return slugs;
}

/** Local markdown links whose target file or heading does not exist. */
export function brokenLinks(text, fromFile, exists, readTarget) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((href) => !/^(?:[a-z]+:|\/)/i.test(href))
    .filter((href) => {
      const [file, fragment] = href.split("#");
      const target = file ? path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), file)) : fromFile;
      if (file && !exists(target)) return true;
      if (!fragment) return false;
      let anchor;
      try { anchor = decodeURIComponent(fragment); } catch { return true; }
      return !headingSlugs(file ? readTarget(target) : text).has(anchor);
    });
}

export const personalPaths = (text) => [...text.matchAll(/(?:\/Users\/|\/home\/|\/opt\/homebrew|[A-Z]:\\Users)[^\s"'`]*/g)].map((m) => m[0]);

export function personNames(text) {
  let scrubbed = text;
  for (const phrase of ALLOWED_PHRASES) scrubbed = scrubbed.split(phrase).join("");
  return [...scrubbed.matchAll(/\b(?:Blaine|Wilson|blainewilson)\b/g)].map((m) => m[0]);
}

const repoExists = (rel) => existsSync(path.join(root, rel));
const nameCheckedFiles = () => [
  "AGENTS.md", "CLAUDE.md", "REPO_MAP.md", ...walk(".claude"), ...walk("docs/agent-graph"), ...walk(".agents/skills"), ...walk(".codex/skills"),
].filter((file) => /\.(md|ya?ml|json|sh)$/.test(file));

describe("agent instruction catalog", () => {
  it("every skill named in the routing list exists in a skill root", () => {
    expect(skillNames().length).toBeGreaterThan(0);
    expect(missingSkillRefs(read("AGENTS.md"), skillNames())).toEqual([]);
  });
  it("agent paths named in instruction files exist", () => {
    const files = [...INSTRUCTION_FILES, ...walk(".claude/agents")];
    for (const file of files) expect(missingAgentPaths(read(file), repoExists), file).toEqual([]);
  });
  it("relative links in the entry instruction files resolve", () => {
    for (const file of INSTRUCTION_FILES) expect(brokenLinks(read(file), file, repoExists, read), file).toEqual([]);
  });
  it("the repository map names every skill root", () => {
    const map = read("REPO_MAP.md");
    for (const dir of SKILL_ROOTS) expect(map, dir).toContain(dir);
  });
  it("agent configuration and instructions carry no machine-specific absolute paths", () => {
    for (const file of [...nameCheckedFiles()]) expect(personalPaths(read(file)), file).toEqual([]);
  });
  it("instruction files use role words, not personal names", () => {
    for (const file of nameCheckedFiles()) expect(personNames(read(file)), file).toEqual([]);
  });
});

describe("agent instruction catalog negative cases", () => {
  it("flags a routing bullet for a skill that does not exist", () => {
    expect(missingSkillRefs("- `ghost-skill`: does things;\n- `real`: ok", ["real"])).toEqual(["ghost-skill"]);
  });
  it("flags a missing agent path", () => {
    expect(missingAgentPaths("see `.agents/skills/none/SKILL.md`", () => false)).toEqual([".agents/skills/none/SKILL.md"]);
  });
  it("checks local and relative fragments, including duplicate headings", () => {
    const text = "# Hello, World!\n# Hello, World!\n[a](gone.md) [b](#hello-world-1) [c](#missing) [d](other.md#missing) [e](other.md#hello-world) [f](https://example.com)";
    expect(brokenLinks(text, "docs/index.md", (file) => file === "docs/other.md", () => "# Hello, World!")).toEqual(["gone.md", "#missing", "other.md#missing"]);
  });
  it("flags machine paths", () => {
    expect(personalPaths('{"cmd":"/Users/someone/repo/vite.js"}')).toEqual(["/Users/someone/repo/vite.js"]);
    expect(personalPaths("/opt/homebrew/bin/node")).toEqual(["/opt/homebrew/bin/node"]);
  });
  it("flags a personal name but not the contract signature phrase", () => {
    expect(personNames("Blaine authorizes this")).toEqual(["Blaine"]);
    expect(personNames("Signed: Grok Bot under Blaine Wilson standing authority")).toEqual([]);
  });
});
