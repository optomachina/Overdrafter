/**
 * Pure helpers for the hosted Claude PR QA / review workflow.
 * No I/O, no tokens, no env dumps.
 */
import { extractVerdictBlocks } from "../verdict-schema.mjs";

export const VERIFIER_LOGIN = "overdrafter-verifier[bot]";
export const QA_ID = "cloud-qa";
export const REVIEWER_IDS = Object.freeze({ opus: "opus-reviewer", sonnet: "sonnet-reviewer", codex: "codex-reviewer" });
/** OVD-1276: the second Opus seat on a sensitive Claude-built PR posts under its own id. */
export const SECOND_OPUS_ID = "opus-reviewer-2";
export const ARCHITECT_CONTEXT = "Context: fresh-session; no-build-context";
export const REQUIRED_CHECKS = Object.freeze(["ci", "provider-go-live", "secret-scan"]);
export const GITHUB_ACTIONS_APP_ID = 15368;
export const PASSING = Object.freeze(["PASS", "PASS_NOTES"]);

const HEX40 = /^[0-9a-f]{40}$/;
const SAFE_PATH = /^(?![/\\])(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._+\-/@]+$/;

export function modelForSensitive(sensitive) {
  return sensitive ? "opus" : "sonnet";
}

/**
 * The review seats for a PR. A sensitive PR gets Opus plus a distinct Sonnet seat. A
 * non-sensitive Claude-built PR gets only a fresh-session Opus: the merge gate blocks a
 * same-family Sonnet review (reviewer_same_family) and requires the fresh Opus in its place
 * (requiredReviewModels in scripts/ovd-merge-gate.mjs). Other PRs get Sonnet.
 * A sensitive Claude-built PR gets Opus plus a second, separate fresh-session Opus seat in place
 * of Sonnet (OVD-1276): the gate accepts two fresh Opus passes from distinct reviewer runs there.
 * secondSeat names the second seat's model ("sonnet", "opus" or null); sonnetSeat stays true
 * whenever a second seat runs.
 */
export function reviewSeats({ sensitive, claudeBuilt }) {
  let secondSeat = null;
  if (sensitive) secondSeat = claudeBuilt ? "opus" : "sonnet";
  return { model: sensitive || claudeBuilt ? "opus" : "sonnet", sonnetSeat: Boolean(sensitive), secondSeat };
}

export function reviewerIdFor(model) {
  return REVIEWER_IDS[model] ?? null;
}

/**
 * The merge gate requires a verifier PASS with green checks at every tier
 * (`qa_not_pass`). The mini runner skipped QA on the `tier:low` label; the
 * cloud workflow does not, or those PRs could not merge.
 */
export function shouldRunQa() {
  return true;
}

export function normalizeSeatVerdict(raw, role) {
  const token = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "_");
  if (token === "INFRA") return { verdict: null, infra: true };
  if (token === "PASS" || token === "PASS_NOTES") return { verdict: token, infra: false };
  if (token === "FAIL") return { verdict: role === "reviewer" ? "CHANGES_REQUIRED" : "FAIL", infra: false };
  if (token === "CHANGES_REQUIRED") return { verdict: role === "verifier" ? "FAIL" : "CHANGES_REQUIRED", infra: false };
  return { verdict: null, infra: false };
}

export function severityPrefix(text) {
  const value = String(text ?? "").trim();
  if (/^(high|medium|low|info):\s/i.test(value)) {
    return value.replace(/^(high|medium|low|info):/i, (match) => match.toLowerCase());
  }
  return `low: ${value}`;
}

export function notesFromSeat(seat) {
  const notes = [];
  for (const item of Array.isArray(seat?.notes) ? seat.notes : []) {
    if (typeof item === "string" && item.trim()) notes.push(severityPrefix(item));
  }
  return notes;
}

const SEVERITIES = Object.freeze(["high", "medium", "low", "info"]);

/** A repo-relative file a posted finding can name, or null for a missing, placeholder or unsafe path. */
function placeableFile(item) {
  const file = typeof item?.file === "string" ? item.file.trim() : "";
  if (!file || file === "n/a" || file === "none" || file === "-" || !SAFE_PATH.test(file)) return null;
  return file;
}

/**
 * How many findings findingsFromSeat drops (no usable file) that must still block: a high
 * finding, or one whose severity is missing or unknown. Dropped low/medium/info findings are
 * not counted.
 */
export function unplacedBlockingCount(seat) {
  let count = 0;
  for (const item of Array.isArray(seat?.findings) ? seat.findings : []) {
    if (placeableFile(item)) continue;
    const severity = typeof item?.severity === "string" ? item.severity.trim().toLowerCase() : "";
    if (!["medium", "low", "info"].includes(severity)) count += 1;
  }
  return count;
}

export function findingsFromSeat(seat, modelFamily) {
  const findings = [];
  for (const item of Array.isArray(seat?.findings) ? seat.findings : []) {
    const file = placeableFile(item);
    if (!file) continue;
    const severity = String(item?.severity ?? "low").toLowerCase();
    const line = item?.line == null || item?.line === "" ? null : Number(item.line);
    findings.push({
      severity: SEVERITIES.includes(severity) ? severity : "low",
      file,
      line: Number.isInteger(line) && line >= 1 ? line : null,
      model: modelFamily,
      message: typeof item?.message === "string" ? item.message : "",
    });
  }
  return findings;
}

export function formatArchitectHeader({ model, sha, verdict, fresh = false, runId = null }) {
  if (!["opus", "sonnet", "codex", "jev"].includes(model)) throw new Error(`unknown Architect model: ${model}`);
  if (!HEX40.test(sha)) throw new Error("Architect header needs a full 40-hex SHA");
  if (!["PASS", "PASS_NOTES", "CHANGES_REQUIRED"].includes(verdict)) throw new Error(`unknown Architect verdict: ${verdict}`);
  const lines = [`Architect review (${model}) @ ${sha}`, `VERDICT: ${verdict}`];
  if (fresh) {
    if (typeof runId !== "string" || !/^[\w.:-]{6,128}$/.test(runId)) {
      throw new Error("a Context line needs a Reviewer-Run id of 6-128 word characters");
    }
    lines.push(ARCHITECT_CONTEXT);
    lines.push(`Reviewer-Run: ${runId}`);
  } else if (runId) {
    if (!/^[\w.:-]{6,128}$/.test(runId)) throw new Error("invalid Reviewer-Run id");
    lines.push(`Reviewer-Run: ${runId}`);
  }
  return `${lines.join("\n")}\n`;
}

export function composeComment(header, body) {
  const head = String(header ?? "").replace(/\s+$/, "");
  const rest = String(body ?? "").replace(/^\s+/, "");
  return `${head}\n\n${rest}`;
}

/** readiness.checks of the first verdict block in a comment body, or null when unreadable. */
function postedChecks(body) {
  const [text] = extractVerdictBlocks(body);
  if (text === undefined) return null;
  try {
    const checks = JSON.parse(text)?.readiness?.checks;
    return typeof checks === "string" ? checks : null;
  } catch {
    return null;
  }
}

/**
 * A comment already posted by the verifier bot for this head, role and id.
 * One exception: a QA (verifier) verdict whose earlier posts at this head all
 * recorded readiness.checks pending or red may post again once `checks` is
 * green, because the merge gate counts only a QA verdict with green checks.
 * An earlier green or unreadable post still dedupes, so a SHA gets at most one
 * green QA verdict and never a second non-green one.
 */
export function alreadyPosted(comments, { login = VERIFIER_LOGIN, sha, role, verifierId, checks = null }) {
  const want = login.toLowerCase();
  const prior = (Array.isArray(comments) ? comments : []).filter((comment) => {
    if (String(comment?.user?.login ?? "").toLowerCase() !== want) return false;
    const body = String(comment?.body ?? "");
    if (!body.includes("```overdrafter-verdict")) return false;
    return body.includes(`"sha": "${sha}"`) && body.includes(`"role": "${role}"`) && body.includes(`"id": "${verifierId}"`);
  });
  if (!prior.length) return false;
  if (role !== "verifier" || checks !== "green") return true;
  return !prior.every((comment) => ["pending", "red"].includes(postedChecks(String(comment.body))));
}

/**
 * Latest GitHub Actions result for each required check name at headSha.
 * `checks` is green only when every required check succeeded; pending if any
 * is missing or in progress; red if any completed unsuccessfully.
 */
export function summarizeRequiredChecks(checkRuns, { headSha, required = REQUIRED_CHECKS, actionsAppId = GITHUB_ACTIONS_APP_ID } = {}) {
  const latest = new Map();
  for (const run of Array.isArray(checkRuns) ? checkRuns : []) {
    if (!required.includes(run?.name)) continue;
    if (run?.head_sha !== headSha) continue;
    if (actionsAppId != null && run?.app?.id !== actionsAppId) continue;
    const prior = latest.get(run.name);
    if (!prior || (run.id ?? 0) > (prior.id ?? 0)) latest.set(run.name, run);
  }
  const pending = [];
  const failed = [];
  const missing = [];
  let ciRunUrl = null;
  for (const name of required) {
    const run = latest.get(name);
    if (!run) {
      missing.push(name);
      continue;
    }
    if (name === "ci") {
      const url = typeof run.html_url === "string" ? run.html_url : "";
      const match = url.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)/);
      ciRunUrl = match ? match[1] : null;
    }
    if (run.status !== "completed") pending.push(name);
    else if (run.conclusion !== "success") failed.push(name);
  }
  let checks = "green";
  if (missing.length || pending.length) checks = "pending";
  if (failed.length) checks = "red";
  return { checks, ciRunUrl, missing, pending, failed };
}

export function shouldSkip({
  sameRepo = true,
  isDraft = false,
  hasOauth = false,
  hasAppKey = false,
  checks = "pending",
  eventName = "pull_request_target",
  workflowConclusion = null,
} = {}) {
  if (!sameRepo) return { skip: true, reason: "skipping a fork PR" };
  if (isDraft) return { skip: true, reason: "skipping a draft PR" };
  if (!hasOauth) return { skip: true, reason: "CLAUDE_CODE_OAUTH_TOKEN is not set; add the repo secret and re-run" };
  if (!hasAppKey) return { skip: true, reason: "OVERDRAFTER_VERIFIER_APP_KEY is not set; cannot post as overdrafter-verifier[bot]" };
  if (eventName === "workflow_run" && workflowConclusion === "cancelled") {
    return { skip: true, reason: "the triggering CI run was cancelled" };
  }
  // A counted PASS needs a successful allowlisted CI/Verify run at this SHA.
  // On PR events, wait for the CI workflow_run rather than spending a Claude turn early.
  if (eventName !== "workflow_run" && eventName !== "workflow_dispatch" && checks === "pending") {
    return { skip: true, reason: "waiting for required CI to finish on this SHA" };
  }
  // A workflow_run or dispatch that still sees pending required checks (after prepare.mjs
  // waited for them) cannot post a counted verdict: the QA verdict has no green checks and
  // no ci-run evidence, so the post step would fail after the Claude turns were spent. Skip
  // with a clear reason; the CI run that finishes the checks starts its own workflow_run.
  if (checks === "pending") {
    return { skip: true, reason: "required checks (ci, provider-go-live, secret-scan) were still pending after waiting; re-dispatch once they are green" };
  }
  return { skip: false, reason: null };
}

export function parseStructuredOutput(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function coerceSeat(raw, role, modelFamily = "claude") {
  const seat = parseStructuredOutput(raw) ?? {};
  const { verdict, infra } = normalizeSeatVerdict(seat.verdict, role);
  const notes = notesFromSeat(seat);
  const findings = findingsFromSeat(seat, modelFamily);
  let next = verdict;
  if (next === "PASS" && (notes.length || findings.length)) next = "PASS_NOTES";
  return {
    verdict: next,
    // The verdict the seat itself gave, before the PASS -> PASS_NOTES coercion above.
    rawVerdict: verdict,
    // Any finding entry at all, placed or dropped: a raw PASS with one does not pass.
    rawFindingCount: Array.isArray(seat.findings) ? seat.findings.length : 0,
    unplacedBlocking: unplacedBlockingCount(seat),
    infra,
    notes,
    findings,
    raw: seat,
  };
}

const PASSING_REVIEW = new Set(["PASS", "PASS_NOTES"]);

/** One reviewer verdict payload for a seat, or null when the seat gave no usable verdict. */
function reviewerPayload({ reviewSeat, model, sha, fresh, runId, id = reviewerIdFor(model), modelFamily = "claude" }) {
  if (!reviewSeat || reviewSeat.infra || !reviewSeat.verdict) return null;
  const notes = [...reviewSeat.notes];
  const label = modelFamily === "codex" ? "Codex" : "Claude";
  // A high finding on a pass blocks the gate (actionable_findings). Promote it to CHANGES_REQUIRED.
  // Low/medium findings ride on PASS_NOTES, which the gate counts as a pass, but only when the
  // seat itself said PASS_NOTES: a seat that said plain PASS and still reported a finding is
  // inconsistent and is promoted to CHANGES_REQUIRED. A high or unknown-severity finding with no
  // usable file is dropped from the posted findings, so it blocks through a high note instead.
  let headerVerdict = reviewSeat.verdict;
  const rawVerdict = reviewSeat.rawVerdict ?? reviewSeat.verdict;
  const rawFindingCount = reviewSeat.rawFindingCount ?? reviewSeat.findings.length;
  const unplaced = reviewSeat.unplacedBlocking ?? 0;
  if (PASSING_REVIEW.has(headerVerdict)) {
    if (reviewSeat.findings.some((finding) => finding.severity === "high")) headerVerdict = "CHANGES_REQUIRED";
    if (rawVerdict === "PASS" && rawFindingCount > 0) {
      headerVerdict = "CHANGES_REQUIRED";
      notes.push(`high: hosted ${label} review gave PASS but reported findings; a pass with findings must be PASS_NOTES`);
    }
    if (unplaced > 0) headerVerdict = "CHANGES_REQUIRED";
  }
  if (unplaced > 0) notes.push(`high: hosted ${label} review reported a high or unrated finding with no usable file`);
  if (headerVerdict === "PASS_NOTES" && notes.length === 0) notes.push(`info: review notes from hosted ${label} review`);
  // overdrafter.verdict/v1 only carries PASS | PASS_NOTES | FAIL. The gate reads a
  // FAIL block under an Architect header as CHANGES_REQUIRED (HEADER_VERDICT), so a
  // changes-required review posts as a FAIL block instead of crashing emit-verdict.
  const verdict = headerVerdict === "CHANGES_REQUIRED" ? "FAIL" : headerVerdict;
  if (verdict === "FAIL" && notes.length === 0) notes.push(`high: hosted ${label} review requested changes; see findings`);
  return {
    role: "reviewer",
    verdict,
    headerVerdict,
    id,
    modelFamily,
    notes,
    findings: reviewSeat.findings,
    header: formatArchitectHeader({ model, sha, verdict: headerVerdict, fresh, runId }),
  };
}

export function buildPayloads({
  sha,
  baseSha,
  model,
  checks,
  conflicts = 0,
  threads = 0,
  ciRunUrl,
  evidenceUrl,
  qaSeat,
  reviewSeat,
  secondReviewSeat = null,
  secondModel = "sonnet",
  codexSeat = null,
  runId,
  fresh = false,
}) {
  const evidence = [];
  const url = ciRunUrl || evidenceUrl;
  if (url) evidence.push(`ci-run=${url}`);
  const payloads = [];

  if (qaSeat && !qaSeat.infra && qaSeat.verdict) {
    const notes = [...qaSeat.notes];
    if (qaSeat.verdict === "PASS_NOTES" && notes.length === 0) notes.push("info: QA notes from hosted Claude review");
    payloads.push({
      role: "verifier",
      verdict: qaSeat.verdict,
      id: QA_ID,
      modelFamily: "claude",
      notes,
      findings: null,
      header: `QA ${qaSeat.verdict} on ${sha}\nHosted Claude QA (subscription). Model: ${model}.`,
    });
  }

  for (const seat of [
    { reviewSeat, model, fresh, runId },
    // OVD-1255: the gate needs an opus AND a sonnet reviewer on a sensitive PR, so the
    // hosted run posts both. The Sonnet seat is never "fresh" (that context line only
    // exists for same-family Opus review) and has its own verifier id.
    // OVD-1276: on a sensitive Claude-built PR the second seat is a fresh-session Opus with its
    // own verifier id and a run id distinct from the first Opus seat's.
    secondModel === "opus"
      ? { reviewSeat: secondReviewSeat, model: "opus", fresh: true, runId: typeof runId === "string" && runId ? `${runId}-opus2` : runId, id: SECOND_OPUS_ID }
      : { reviewSeat: secondReviewSeat, model: "sonnet", fresh: false, runId },
  ]) {
    const payload = reviewerPayload({ ...seat, sha });
    if (payload) payloads.push(payload);
  }

  // Cross-family seat on a Claude-built PR (prepare.mjs codex_seat): a Codex review posted as
  // "Architect review (codex)" under its own verifier id and model family codex. It fills no
  // Opus/Sonnet seat; the gate only lets it excuse reviewer_same_family for Claude reviewers.
  const codex = reviewerPayload({ reviewSeat: codexSeat, model: "codex", sha, fresh: false, runId: typeof runId === "string" && runId ? `${runId}-codex` : runId, modelFamily: "codex" });
  if (codex) payloads.push(codex);

  return { evidence, payloads, sha, baseSha, checks, conflicts, threads };
}

/** Result when buildPayloads produced nothing. Infra is an intentional skip; an empty seat is an error. */
export function emptyPayloadsResult(qaSeat, reviewSeat, secondReviewSeat = null, codexSeat = null) {
  if (qaSeat?.infra || reviewSeat?.infra || secondReviewSeat?.infra || codexSeat?.infra) {
    return { posted: [], skipped: "QA reported INFRA; not posting a verdict" };
  }
  throw new Error("no structured output from Claude QA or review; not posting a silent empty result");
}

