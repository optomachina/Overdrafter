#!/usr/bin/env node
/**
 * Resolve the PR, classify changed paths with the trusted default-branch
 * matcher, and write GitHub Actions outputs. Never prints secret values.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { builderFamiliesFromBody, loadRouting } from "../agent-graph/built-by.mjs";
import { isEntryPoint } from "../lib/entry-point.mjs";
import { classifyPaths, loadSensitivePaths } from "../lib/sensitive-paths.mjs";
import { ghApiArgs, runGhJson } from "./gh.mjs";
import {
  GITHUB_ACTIONS_APP_ID,
  reviewSeats,
  shouldRunQa,
  shouldSkip,
  summarizeRequiredChecks,
} from "./parse.mjs";

const PR_NUMBER = /^[1-9]\d{0,6}$/;
const ROUTING_FIXTURE = "scripts/fixtures/agent-graph/model-routing.v2.yaml";

/** Routing from the trusted tree; null when it cannot be read (the PR then reviews as unattributed). */
export function loadTrustedRouting(root) {
  try {
    return loadRouting(path.join(root, ROUTING_FIXTURE));
  } catch {
    return null;
  }
}

// A workflow_run for CI can fire while a required check from another workflow is still
// running (or for a superseded CI run whose checks never finish at this SHA). Wait a
// bounded time for the checks instead of spending Claude turns on a verdict that cannot
// be posted (no green checks, no ci-run evidence).
export const CHECK_WAIT_ATTEMPTS = 20;
export const CHECK_WAIT_INTERVAL_MS = 30_000;
const blockingSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const HEX40 = /^[0-9a-f]{40}$/;

function ghJson(token, path) {
  return runGhJson(token, ghApiArgs(path));
}

function ghPaginate(token, path) {
  return runGhJson(token, ghApiArgs(path, { paginate: true }), { paginate: true });
}

function writeOutput(file, key, value) {
  const text = value == null ? "" : String(value);
  if (!/[\n\r]/.test(text)) {
    appendFileSync(file, `${key}=${text}\n`);
    return;
  }
  const delim = `eof_${key}_${Math.random().toString(36).slice(2)}`;
  appendFileSync(file, `${key}<<${delim}\n${text}\n${delim}\n`);
}

function writeOutputs(file, values) {
  for (const [key, value] of Object.entries(values)) writeOutput(file, key, value);
}

export function resolvePrRef(env) {
  const event = env.EVENT_NAME ?? "";
  if (event === "pull_request_target" || event === "pull_request") {
    return {
      pr: env.PR_FROM_PULL_REQUEST ?? "",
      sha: env.HEAD_FROM_PULL_REQUEST ?? "",
      baseSha: env.BASE_FROM_PULL_REQUEST ?? "",
      headRepo: env.HEAD_REPO ?? "",
      isDraft: env.IS_DRAFT === "true",
    };
  }
  if (event === "workflow_dispatch") {
    return { pr: env.DISPATCH_PR ?? "", sha: "", baseSha: "", headRepo: env.REPOSITORY ?? "", isDraft: false };
  }
  if (event === "workflow_run") {
    return {
      pr: env.WR_PR ?? "",
      sha: env.WR_HEAD_SHA ?? "",
      baseSha: "",
      headRepo: env.WR_HEAD_REPO ?? "",
      isDraft: false,
    };
  }
  return { pr: "", sha: "", baseSha: "", headRepo: "", isDraft: false };
}

/**
 * The PR's sensitive classes, labels, whether its Built-by line names a Claude builder, and
 * whether it names only Claude builders (the cross-family Codex seat runs only then).
 */
function describePull({ pull, pr, root, github, loadPaths, loadRoutingFor }) {
  const files = github.files(pr).map((file) => file.filename).filter(Boolean);
  const classified = classifyPaths(files, loadPaths({ root }));
  // The Built-by line is PR-supplied, but it only chooses the seats: the gate rechecks it.
  const families = builderFamiliesFromBody(pull.body, loadRoutingFor(root));
  return {
    classes: classified.classes,
    homepage: files.includes("index.html"),
    sensitive: classified.sensitive,
    labels: (pull.labels ?? []).map((label) => label.name),
    claudeBuilt: families.includes("claude"),
    claudeOnly: families.length > 0 && families.every((family) => family === "claude"),
  };
}

/** Required checks at the SHA, waiting a bounded time while they are pending. */
function waitForChecks({ github, pr, sha, canWait, sleep, waitAttempts, waitIntervalMs }) {
  const summarize = () => summarizeRequiredChecks(github.checkRuns(sha), { headSha: sha, actionsAppId: GITHUB_ACTIONS_APP_ID });
  let summary = summarize();
  for (let attempt = 0; canWait && summary.checks === "pending" && attempt < waitAttempts; attempt += 1) {
    sleep(waitIntervalMs);
    // A push during the wait supersedes this SHA's checks; stop waiting for them.
    if (github.pull(pr)?.head?.sha !== sha) break;
    summary = summarize();
  }
  return summary;
}

export function prepare({ env, root, loadPaths = loadSensitivePaths, loadRoutingFor = loadTrustedRouting, github, sleep = blockingSleep, waitAttempts = CHECK_WAIT_ATTEMPTS, waitIntervalMs = CHECK_WAIT_INTERVAL_MS }) {
  const repo = env.REPOSITORY;
  if (!repo || !repo.includes("/")) throw new Error("REPOSITORY is required");
  const eventName = env.EVENT_NAME ?? "";
  const ref = resolvePrRef(env);
  const sameRepo = !ref.headRepo || ref.headRepo === repo;
  const hasOauth = env.HAS_OAUTH === "true";
  const hasAppKey = env.HAS_APP_KEY === "true";

  let pr = ref.pr;
  let sha = ref.sha;
  let baseSha = ref.baseSha;
  let isDraft = ref.isDraft;
  let classes = [];
  let sensitive = false;
  let homepage = false;
  let checks = "pending";
  let ciRunUrl = "";
  let labels = [];
  let claudeBuilt = false;
  let claudeOnly = false;

  if (sameRepo && (PR_NUMBER.test(pr) || HEX40.test(sha))) {
    const pull = PR_NUMBER.test(pr) ? github.pull(pr) : github.pullByHead(sha);
    if (pull) {
      pr = String(pull.number);
      sha = pull.head?.sha ?? sha;
      baseSha = pull.base?.sha ?? baseSha;
      isDraft = Boolean(pull.draft);
      ({ classes, sensitive, homepage, labels, claudeBuilt, claudeOnly } = describePull({ pull, pr, root, github, loadPaths, loadRoutingFor }));
      const canWait = sameRepo && !isDraft && hasOauth && hasAppKey && (eventName === "workflow_run" || eventName === "workflow_dispatch")
        && !(eventName === "workflow_run" && env.WR_CONCLUSION === "cancelled");
      const summary = waitForChecks({ github, pr, sha, canWait, sleep, waitAttempts, waitIntervalMs });
      checks = summary.checks;
      ciRunUrl = summary.ciRunUrl ?? "";
    }
  }

  // A manual review can supply both seats when the content detector
  // escalated a path the initial path-only screen could not classify.
  const { model, sonnetSeat, secondSeat } = reviewSeats({
    sensitive: sensitive || (homepage && !claudeBuilt && eventName === "workflow_dispatch"),
    claudeBuilt,
  });
  const decision = shouldSkip({
    sameRepo,
    isDraft,
    hasOauth,
    hasAppKey,
    checks,
    eventName,
    workflowConclusion: env.WR_CONCLUSION ?? null,
  });

  return {
    skip: decision.skip ? "true" : "false",
    skip_reason: decision.reason ?? "",
    pr,
    sha,
    base_sha: baseSha,
    model,
    sonnet_seat: sonnetSeat ? "true" : "false",
    second_seat: secondSeat ?? "none",
    claude_built: claudeBuilt ? "true" : "false",
    // Cross-family Codex review (dormant until the OPENAI_API_KEY secret exists): Claude-only
    // builds. A Codex-built or mixed build keeps its Claude review only.
    codex_seat: claudeOnly ? "true" : "false",
    sensitive: sensitive ? "true" : "false",
    classes: classes.join(","),
    checks,
    ci_run_url: ciRunUrl,
    run_qa: shouldRunQa() ? "true" : "false",
    labels: labels.join(","),
  };
}

function defaultGithub(token, repo) {
  return {
    pull(pr) {
      return ghJson(token, `repos/${repo}/pulls/${pr}`);
    },
    pullByHead(sha) {
      const items = ghJson(token, `repos/${repo}/commits/${sha}/pulls`);
      const list = Array.isArray(items) ? items : [];
      const open = list.find((pull) => pull.state === "open" && pull.base?.repo?.full_name === repo);
      return open ?? list[0] ?? null;
    },
    files(pr) {
      return ghPaginate(token, `repos/${repo}/pulls/${pr}/files?per_page=100`);
    },
    checkRuns(sha) {
      const data = runGhJson(
        token,
        ghApiArgs(`repos/${repo}/commits/${sha}/check-runs?per_page=100&filter=all`, { paginate: true, jq: ".check_runs" }),
        { paginate: true },
      );
      return (Array.isArray(data) ? data : []).filter((item) => item?.name);
    },
  };
}

export function main(env = process.env) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is required");
  const root = env.TRUSTED_ROOT || process.cwd();
  const out = env.GITHUB_OUTPUT;
  if (!out) throw new Error("GITHUB_OUTPUT is required");
  const values = prepare({
    env,
    root,
    github: defaultGithub(token, env.REPOSITORY),
  });
  writeOutputs(out, values);
  const summary = env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const lines = [
      "### Claude PR QA prepare",
      "",
      `- skip: ${values.skip}${values.skip_reason ? ` (${values.skip_reason})` : ""}`,
      `- pr: ${values.pr || "(none)"}`,
      `- sha: ${values.sha || "(none)"}`,
      `- model: ${values.model} (sonnet seat: ${values.sonnet_seat}; claude-built: ${values.claude_built}; codex seat: ${values.codex_seat})`,
      `- sensitive: ${values.sensitive} (${values.classes || "none"})`,
      `- checks: ${values.checks}`,
      "",
    ];
    writeFileSync(summary, `${lines.join("\n")}\n`, { flag: "a" });
  }
  return values;
}

if (isEntryPoint(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`claude-pr-review/prepare: ${error.message}\n`);
    process.exit(1);
  }
}
