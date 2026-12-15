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

/** Relative markdown links that do not resolve from the file's directory. */
export function brokenLinks(text, fromDir, exists) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((href) => !/^(?:[a-z]+:|#|\/)/i.test(href))
    .filter((href) => !exists(path.posix.normalize(path.posix.join(fromDir, href.split("#")[0]))));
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
    for (const file of INSTRUCTION_FILES) expect(brokenLinks(read(file), path.posix.dirname(file), repoExists), file).toEqual([]);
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
  it("flags a broken relative link and passes anchors and URLs", () => {
    expect(brokenLinks("[a](gone.md) [b](#x) [c](https://example.com)", "docs", () => false)).toEqual(["gone.md"]);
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
