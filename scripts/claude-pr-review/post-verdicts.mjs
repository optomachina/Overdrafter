#!/usr/bin/env node
/**
 * Turn Claude structured output into overdrafter.verdict/v1 comments and post
 * them as overdrafter-verifier[bot]. Never prints tokens or env values.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main as emitVerdict } from "../emit-verdict.mjs";
import { isEntryPoint } from "../lib/entry-point.mjs";
import { ghApiArgs, ghPrCommentArgs, ghPrViewHeadArgs, parseGhJson, runGh, runGhJson } from "./gh.mjs";
import {
  VERIFIER_LOGIN,
  alreadyPosted,
  buildPayloads,
  coerceSeat,
  composeComment,
  emptyPayloadsResult,
} from "./parse.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PR_NUMBER = /^[1-9]\d{0,6}$/;
const HEX40 = /^[0-9a-f]{40}$/;

function ghJson(token, args) {
  return runGhJson(token, args);
}

/**
 * Every issue comment on the PR, all pages. The QA re-post rule reads earlier
 * verdicts at the head, so a green re-post past the first page must still count.
 */
export function readComments(token, repo, pr, run = runGh) {
  const data = parseGhJson(run(token, ghApiArgs(`repos/${repo}/issues/${pr}/comments?per_page=100`, { paginate: true })), { paginate: true });
  return Array.isArray(data) ? data : [];
}

function readJsonFile(path) {
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function emitBodies({ trustedRoot, gitCwd, pr, githubLogin = VERIFIER_LOGIN, payload }) {
  const { evidence, payloads, sha, baseSha, checks, conflicts, threads } = payload;
  const bodies = [];
  for (const item of payloads) {
    const findingsPath = item.findings ? join(mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "ovd-findings-")), "findings.json") : null;
    if (findingsPath) writeFileSync(findingsPath, `${JSON.stringify(item.findings, null, 2)}\n`);
    const argv = [
      "--role", item.role,
      "--verdict", item.verdict,
      "--base", baseSha,
      "--head", sha,
      "--verifier-id", item.id,
      "--model-family", item.modelFamily,
      "--github-login", githubLogin,
      "--checks", checks,
      "--conflicts", String(conflicts),
      "--open-threads", String(threads),
    ];
    for (const ev of evidence) argv.push("--evidence", ev);
    for (const note of item.notes) argv.push("--note", note);
    if (findingsPath) argv.push("--findings", findingsPath);
    const block = emitVerdict(argv, { cwd: gitCwd });
    bodies.push({ role: item.role, id: item.id, verdict: item.verdict, body: composeComment(item.header, block) });
  }
  return bodies;
}

export function postBodies({ token, repo, pr, sha, comments, bodies, nowSha, checks = null }) {
  const posted = [];
  if (nowSha !== sha) return { posted, skipped: "HEAD moved before post; not posting a stale SHA" };
  for (const item of bodies) {
    if (alreadyPosted(comments, { sha, role: item.role, verifierId: item.id, checks })) {
      posted.push({ role: item.role, skipped: "already posted for this SHA" });
      continue;
    }
    const dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "ovd-verdict-"));
    try {
      const file = join(dir, "comment.md");
      writeFileSync(file, item.body, { encoding: "utf8", mode: 0o600 });
      const stdout = runGh(token, ghPrCommentArgs(pr, repo, file));
      posted.push({ role: item.role, url: stdout.trim(), verdict: item.verdict });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { posted, skipped: null };
}

export function main(env = process.env) {
  const token = env.VERIFIER_TOKEN;
  const readToken = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!token) throw new Error("VERIFIER_TOKEN is required");
  const repo = env.REPOSITORY;
  const pr = env.PR;
  const sha = env.SHA;
  const baseSha = env.BASE_SHA;
  const model = env.MODEL === "opus" ? "opus" : "sonnet";
  if (!PR_NUMBER.test(pr) || !HEX40.test(sha) || !HEX40.test(baseSha)) {
    throw new Error("PR, SHA and BASE_SHA are required");
  }
  const gitCwd = env.GIT_CWD;
  if (!gitCwd) throw new Error("GIT_CWD is required");
  const trustedRoot = env.TRUSTED_ROOT || join(HERE, "..", "..");
  const qaSeat = coerceSeat(readJsonFile(env.QA_JSON) ?? env.QA_JSON ?? null, "verifier");
  const reviewSeat = coerceSeat(readJsonFile(env.REVIEW_JSON) ?? env.REVIEW_JSON ?? null, "reviewer");
  // Only a sensitive run has a second, Sonnet reviewer seat (SONNET_SEAT from prepare.mjs).
  const secondReviewSeat = model === "opus" && env.SONNET_SEAT !== "false" && env.REVIEW_SONNET_JSON
    ? coerceSeat(readJsonFile(env.REVIEW_SONNET_JSON) ?? env.REVIEW_SONNET_JSON, "reviewer")
    : null;
  // The cross-family Codex seat runs only on a Claude-built PR (CODEX_SEAT from prepare.mjs) and
  // writes {} while it is dormant (no OPENAI_API_KEY secret), which posts nothing.
  const codexSeat = env.CODEX_SEAT === "true" && env.CODEX_JSON ? coerceSeat(readJsonFile(env.CODEX_JSON), "reviewer", "codex") : null;
  const checks = ["green", "pending", "red"].includes(env.CHECKS) ? env.CHECKS : "pending";
  const conflicts = Number(env.CONFLICTS ?? 0) || 0;
  const threads = Number(env.THREADS ?? 0) || 0;
  const fresh = env.FRESH === "true";
  const runId = env.REVIEWER_RUN || env.GITHUB_RUN_ID || null;
  const list = readComments(readToken || token, repo, pr);
  const payload = buildPayloads({
    sha,
    baseSha,
    model,
    checks,
    conflicts,
    threads,
    ciRunUrl: env.CI_RUN_URL,
    qaSeat,
    reviewSeat,
    secondReviewSeat,
    // SECOND_SEAT=opus (prepare.mjs) makes the second seat a fresh-session Opus (OVD-1276).
    secondModel: env.SECOND_SEAT === "opus" ? "opus" : "sonnet",
    codexSeat,
    runId,
    fresh,
  });
  if (payload.payloads.length === 0) {
    return emptyPayloadsResult(qaSeat, reviewSeat, secondReviewSeat, codexSeat);
  }
  const secondId = env.SECOND_SEAT === "opus" ? "opus-reviewer-2" : "sonnet-reviewer";
  if (secondReviewSeat && !payload.payloads.some((item) => item.id === secondId)) {
    process.stderr.write(`claude-pr-review/post-verdicts: the second reviewer seat (${secondId}) gave no usable verdict; the gate will report sonnet_not_pass\n`);
  }
  const bodies = emitBodies({ trustedRoot, gitCwd, pr, payload });
  const now = ghJson(readToken || token, ghPrViewHeadArgs(pr, repo));
  const nowSha = now?.headRefOid;
  return postBodies({ token, repo, pr, sha, comments: list, bodies, nowSha, checks });
}

if (isEntryPoint(import.meta.url)) {
  try {
    const result = main();
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const lines = ["### Claude PR QA post", "", result.skipped ? `- skipped: ${result.skipped}` : `- posted: ${result.posted.length}`, ...result.posted.map((item) => `- ${item.role}: ${item.skipped ?? item.verdict ?? "ok"}`), ""];
    if (summary) writeFileSync(summary, `${lines.join("\n")}\n`, { flag: "a" });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`claude-pr-review/post-verdicts: ${error.message}\n`);
    process.exit(1);
  }
}
