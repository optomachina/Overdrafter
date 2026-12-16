import { describe, expect, it } from "vitest";
import {
  QA_ID,
  VERIFIER_LOGIN,
  alreadyPosted,
  coerceSeat,
  composeComment,
  emptyPayloadsResult,
  findingsFromSeat,
  formatArchitectHeader,
  modelForSensitive,
  reviewSeats,
  normalizeSeatVerdict,
  reviewerIdFor,
  shouldRunQa,
  shouldSkip,
  summarizeRequiredChecks,
  unplacedBlockingCount,
} from "./parse.mjs";

const SHA = "a".repeat(40);
const BASE = "b".repeat(40);

describe("model and QA policy", () => {
  it("uses Opus when any sensitive path matches, Sonnet otherwise", () => {
    expect(modelForSensitive(true)).toBe("opus");
    expect(modelForSensitive(false)).toBe("sonnet");
    expect(reviewSeats({ sensitive: false, claudeBuilt: false })).toEqual({ model: "sonnet", sonnetSeat: false, secondSeat: null });
    expect(reviewSeats({ sensitive: true, claudeBuilt: false })).toEqual({ model: "opus", sonnetSeat: true, secondSeat: "sonnet" });
    expect(reviewSeats({ sensitive: false, claudeBuilt: true })).toEqual({ model: "opus", sonnetSeat: false, secondSeat: null });
    // OVD-1276: a sensitive Claude-built PR runs a second Opus seat in place of Sonnet.
    expect(reviewSeats({ sensitive: true, claudeBuilt: true })).toEqual({ model: "opus", sonnetSeat: true, secondSeat: "opus" });
    expect(reviewerIdFor("opus")).toBe("opus-reviewer");
    expect(reviewerIdFor("sonnet")).toBe("sonnet-reviewer");
  });

  it("always runs QA because the merge gate requires it at every tier", () => {
    expect(shouldRunQa()).toBe(true);
  });
});

describe("normalizeSeatVerdict", () => {
  it("maps INFRA to no verdict", () => {
    expect(normalizeSeatVerdict("INFRA", "verifier")).toEqual({ verdict: null, infra: true });
  });

  it("maps FAIL to CHANGES_REQUIRED for reviewers and FAIL for QA", () => {
    expect(normalizeSeatVerdict("FAIL", "reviewer").verdict).toBe("CHANGES_REQUIRED");
    expect(normalizeSeatVerdict("FAIL", "verifier").verdict).toBe("FAIL");
    expect(normalizeSeatVerdict("CHANGES_REQUIRED", "verifier").verdict).toBe("FAIL");
  });
});

describe("findingsFromSeat", () => {
  it("drops pathless or unsafe paths and keeps repo-relative files", () => {
    const findings = findingsFromSeat({
      findings: [
        { severity: "high", file: "scripts/foo.mjs", line: 3, message: "bug" },
        { severity: "low", file: "../etc/passwd", line: 1, message: "no" },
        { severity: "low", file: "/tmp/x", message: "no" },
        { severity: "low", file: "n/a", message: "skip" },
      ],
    }, "claude");
    expect(findings).toEqual([
      { severity: "high", file: "scripts/foo.mjs", line: 3, model: "claude", message: "bug" },
    ]);
  });

  it("counts dropped high or unrated findings as blocking, but not dropped low/medium/info ones", () => {
    const seat = {
      findings: [
        { severity: "high", file: "scripts/foo.mjs", message: "placed" },
        { severity: "high", file: "n/a", message: "dropped high" },
        { severity: "HIGH", file: "../x", message: "dropped high" },
        { file: "none", message: "dropped, no severity" },
        { severity: "critical", message: "dropped, unknown severity" },
        { severity: "low", file: "n/a", message: "dropped low" },
        { severity: "medium", file: "/abs", message: "dropped medium" },
        { severity: "info", file: "-", message: "dropped info" },
      ],
    };
    expect(unplacedBlockingCount(seat)).toBe(4);
    expect(findingsFromSeat(seat, "codex").map((finding) => finding.message)).toEqual(["placed"]);
    expect(unplacedBlockingCount({})).toBe(0);
  });
});

describe("Architect header", () => {
  it("matches the gate's exact first lines", () => {
    const header = formatArchitectHeader({ model: "sonnet", sha: SHA, verdict: "PASS" });
    expect(header).toBe(`Architect review (sonnet) @ ${SHA}\nVERDICT: PASS\n`);
    expect(header.startsWith("Architect review")).toBe(true);
  });

  it("adds Context and Reviewer-Run for a fresh same-family Opus review", () => {
    const header = formatArchitectHeader({
      model: "opus",
      sha: SHA,
      verdict: "PASS",
      fresh: true,
      runId: "gha-1234567890",
    });
    expect(header).toBe(
      `Architect review (opus) @ ${SHA}\nVERDICT: PASS\nContext: fresh-session; no-build-context\nReviewer-Run: gha-1234567890\n`,
    );
  });

  it("fails closed on a fresh review without a run id", () => {
    expect(() => formatArchitectHeader({ model: "opus", sha: SHA, verdict: "PASS", fresh: true })).toThrow(/Reviewer-Run/);
  });
});

describe("composeComment and alreadyPosted", () => {
  it("puts the Architect header above the emit-verdict body", () => {
    const body = composeComment(
      formatArchitectHeader({ model: "sonnet", sha: SHA, verdict: "PASS" }),
      `**OverDrafter verdict: PASS** for \`${SHA}\`\n\n\`\`\`overdrafter-verdict\n{}\n\`\`\`\n`,
    );
    expect(body.startsWith(`Architect review (sonnet) @ ${SHA}\n`)).toBe(true);
    expect(body).toContain("```overdrafter-verdict");
  });

  it("detects a prior bot comment for the same head, role and id", () => {
    const comments = [
      {
        user: { login: VERIFIER_LOGIN },
        body: `x\n\`\`\`overdrafter-verdict\n{"sha": "${SHA}", "role": "verifier", "id": "${QA_ID}"}\n\`\`\``,
      },
    ];
    expect(alreadyPosted(comments, { sha: SHA, role: "verifier", verifierId: QA_ID })).toBe(true);
    expect(alreadyPosted(comments, { sha: SHA, role: "reviewer", verifierId: "sonnet-reviewer" })).toBe(false);
    expect(alreadyPosted(comments, { sha: BASE, role: "verifier", verifierId: QA_ID })).toBe(false);
    expect(alreadyPosted([{ user: { login: "github-actions[bot]" }, body: comments[0].body }], { sha: SHA, role: "verifier", verifierId: QA_ID })).toBe(false);
  });

  // PR #1137 (head ec6cdfc): QA posted with checks red while a CI job re-ran, then every re-run was deduped.
  const qaComment = (checks, role = "verifier", id = QA_ID) => ({
    user: { login: VERIFIER_LOGIN },
    body: `x\n\`\`\`overdrafter-verdict\n${JSON.stringify({ sha: SHA, role, verifier: { id }, readiness: { checks } }, null, 2)}\n\`\`\``,
  });

  it.each(["red", "pending"])("lets QA post again once checks are green after an earlier %s post", (earlier) => {
    expect(alreadyPosted([qaComment(earlier)], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "green" })).toBe(false);
    expect(alreadyPosted([qaComment("red"), qaComment(earlier)], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "green" })).toBe(false);
  });

  it("still dedupes a green QA after an earlier green post", () => {
    expect(alreadyPosted([qaComment("green")], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "green" })).toBe(true);
    expect(alreadyPosted([qaComment("red"), qaComment("green")], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "green" })).toBe(true);
  });

  it("still dedupes a non-green QA, a reviewer seat, and an unreadable earlier post", () => {
    expect(alreadyPosted([qaComment("red")], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "red" })).toBe(true);
    expect(alreadyPosted([qaComment("red")], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "pending" })).toBe(true);
    expect(alreadyPosted([qaComment("red")], { sha: SHA, role: "verifier", verifierId: QA_ID })).toBe(true);
    expect(alreadyPosted([qaComment("red", "reviewer", "opus-reviewer")], { sha: SHA, role: "reviewer", verifierId: "opus-reviewer", checks: "green" })).toBe(true);
    const unreadable = { user: { login: VERIFIER_LOGIN }, body: `x\n\`\`\`overdrafter-verdict\n{"sha": "${SHA}", "role": "verifier", "id": "${QA_ID}", oops\n\`\`\`` };
    expect(alreadyPosted([unreadable], { sha: SHA, role: "verifier", verifierId: QA_ID, checks: "green" })).toBe(true);
  });
});

describe("summarizeRequiredChecks", () => {
  const run = (name, id, extra = {}) => ({
    name,
    id,
    head_sha: SHA,
    app: { id: 15368 },
    status: "completed",
    conclusion: "success",
    html_url: name === "ci" ? "https://github.com/optomachina/Overdrafter/actions/runs/99/job/1" : "",
    ...extra,
  });

  it("is green when ci, provider-go-live and secret-scan succeeded at the head", () => {
    const summary = summarizeRequiredChecks([
      run("ci", 3),
      run("provider-go-live", 2),
      run("secret-scan", 1),
      run("ovd-merge-gate", 9, { conclusion: "failure" }),
    ], { headSha: SHA });
    expect(summary.checks).toBe("green");
    expect(summary.ciRunUrl).toBe("https://github.com/optomachina/Overdrafter/actions/runs/99");
  });

  it("is pending when a required check has not finished, red when one failed", () => {
    expect(summarizeRequiredChecks([run("ci", 1, { status: "in_progress", conclusion: null })], { headSha: SHA }).checks).toBe("pending");
    expect(summarizeRequiredChecks([
      run("ci", 3, { conclusion: "failure" }),
      run("provider-go-live", 2),
      run("secret-scan", 1),
    ], { headSha: SHA }).checks).toBe("red");
  });
});

describe("shouldSkip", () => {
  const ready = { sameRepo: true, isDraft: false, hasOauth: true, hasAppKey: true, checks: "green", eventName: "workflow_run" };

  it("skips forks, drafts, missing secrets, cancelled CI, and PR events still waiting on CI", () => {
    expect(shouldSkip({ ...ready, sameRepo: false }).skip).toBe(true);
    expect(shouldSkip({ ...ready, isDraft: true }).skip).toBe(true);
    expect(shouldSkip({ ...ready, hasOauth: false }).reason).toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(shouldSkip({ ...ready, hasAppKey: false }).reason).toMatch(/OVERDRAFTER_VERIFIER_APP_KEY/);
    expect(shouldSkip({ ...ready, workflowConclusion: "cancelled" }).skip).toBe(true);
    expect(shouldSkip({ ...ready, eventName: "pull_request_target", checks: "pending" }).reason).toMatch(/waiting for required CI/);
  });

  it("runs on a finished CI workflow_run or a dispatch even if checks were red", () => {
    expect(shouldSkip({ ...ready, checks: "red" }).skip).toBe(false);
    expect(shouldSkip({ ...ready, eventName: "pull_request_target", checks: "green" }).skip).toBe(false);
  });

  // OVD-1255: a workflow_run for a superseded CI run saw pending checks, ran both Claude seats, then
  // failed to post (no ci-run evidence). Pending checks (after prepare.mjs waited) skip with a reason.
  it("skips a workflow_run or dispatch whose required checks are still pending", () => {
    for (const eventName of ["workflow_run", "workflow_dispatch"]) {
      const result = shouldSkip({ ...ready, eventName, checks: "pending" });
      expect(result.skip).toBe(true);
      expect(result.reason).toMatch(/still pending after waiting/);
    }
  });
});

describe("coerceSeat", () => {
  it("parses structured JSON and keeps INFRA from posting", () => {
    const seat = coerceSeat(JSON.stringify({ verdict: "INFRA", notes: ["rate limited"], findings: [] }), "verifier");
    expect(seat.infra).toBe(true);
    expect(seat.verdict).toBeNull();
  });

  it("turns a PASS with findings into PASS_NOTES and tags findings with the seat's family", () => {
    const raw = { verdict: "PASS", notes: [], findings: [{ severity: "medium", file: "a.mjs", line: 1, message: "m" }] };
    expect(coerceSeat(raw, "reviewer")).toMatchObject({ verdict: "PASS_NOTES", findings: [{ model: "claude" }] });
    expect(coerceSeat(raw, "reviewer", "codex")).toMatchObject({ verdict: "PASS_NOTES", findings: [{ model: "codex" }] });
  });

  it("keeps the seat's raw verdict and raw finding count next to the coerced verdict", () => {
    expect(coerceSeat({ verdict: "PASS", notes: [], findings: [{ severity: "low", file: "n/a" }] }, "reviewer")).toMatchObject({
      verdict: "PASS", rawVerdict: "PASS", rawFindingCount: 1, unplacedBlocking: 0, findings: [],
    });
    expect(coerceSeat({ verdict: "PASS_NOTES", notes: ["low: x"], findings: [] }, "reviewer")).toMatchObject({ verdict: "PASS_NOTES", rawVerdict: "PASS_NOTES", rawFindingCount: 0 });
    expect(coerceSeat({ verdict: "FAIL", notes: [], findings: [] }, "reviewer")).toMatchObject({ verdict: "CHANGES_REQUIRED", rawVerdict: "CHANGES_REQUIRED" });
  });
});

describe("emptyPayloadsResult", () => {
  it("skips when a seat reported INFRA, and fails closed on empty seats", () => {
    expect(emptyPayloadsResult(coerceSeat({ verdict: "INFRA", notes: [], findings: [] }, "verifier"), null)).toEqual({
      posted: [],
      skipped: "QA reported INFRA; not posting a verdict",
    });
    expect(() => emptyPayloadsResult(coerceSeat({}, "verifier"), coerceSeat({}, "reviewer"))).toThrow(/no structured output/);
  });
});
