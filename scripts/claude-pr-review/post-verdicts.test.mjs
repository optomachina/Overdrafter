// @vitest-environment node

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runGh } from "./gh.mjs";
import { QA_ID, VERIFIER_LOGIN, buildPayloads, coerceSeat } from "./parse.mjs";
import { emitBodies, postBodies, readComments } from "./post-verdicts.mjs";
import { extractVerdictBlocks, validateVerdict } from "../verdict-schema.mjs";

vi.mock("./gh.mjs", async (importOriginal) => ({ ...(await importOriginal()), runGh: vi.fn(() => "https://github.com/o/r/pull/7#issuecomment-1\n") }));

const TRUSTED_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SHA = "e".repeat(40);
const BASE = "f".repeat(40);

describe("buildPayloads", () => {
  it("emits a QA verifier payload and a reviewer payload with an Architect header", () => {
    const { payloads, evidence } = buildPayloads({
      sha: SHA,
      baseSha: BASE,
      model: "sonnet",
      checks: "green",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/44",
      qaSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "verifier"),
      reviewSeat: coerceSeat({ verdict: "PASS", notes: ["low: typo"], findings: [] }, "reviewer"),
    });
    expect(evidence).toEqual(["ci-run=https://github.com/optomachina/Overdrafter/actions/runs/44"]);
    expect(payloads[0]).toMatchObject({ role: "verifier", verdict: "PASS", id: QA_ID });
    expect(payloads[0].header).toMatch(new RegExp(`^QA PASS on ${SHA}`));
    expect(payloads[1]).toMatchObject({ role: "reviewer", verdict: "PASS_NOTES", id: "sonnet-reviewer" });
    expect(payloads[1].header).toBe(`Architect review (sonnet) @ ${SHA}\nVERDICT: PASS_NOTES\n`);
  });

  it("promotes a review PASS with a high finding to a CHANGES_REQUIRED header over a FAIL block", () => {
    const { payloads } = buildPayloads({
      sha: SHA,
      baseSha: BASE,
      model: "opus",
      checks: "green",
      reviewSeat: coerceSeat({
        verdict: "PASS",
        notes: [],
        findings: [{ severity: "high", file: "scripts/x.mjs", line: 2, message: "bug" }],
      }, "reviewer"),
      fresh: true,
      runId: "gha-999888777",
    });
    expect(payloads).toHaveLength(1);
    expect(payloads[0].verdict).toBe("FAIL");
    expect(payloads[0].headerVerdict).toBe("CHANGES_REQUIRED");
    expect(payloads[0].notes.length).toBeGreaterThan(0);
    expect(payloads[0].id).toBe("opus-reviewer");
    expect(payloads[0].header).toContain("Context: fresh-session; no-build-context");
    expect(payloads[0].header).toContain("VERDICT: CHANGES_REQUIRED");
  });

  it.each(["sonnet", "opus"])("posts a distinct second reviewer (%s) for an Opus run", (secondModel) => {
    const { payloads } = buildPayloads({
      sha: SHA,
      baseSha: BASE,
      model: "opus",
      checks: "green",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/44",
      qaSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "verifier"),
      reviewSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "reviewer"),
      secondReviewSeat: coerceSeat({ verdict: "PASS_NOTES", notes: ["low: nit"], findings: [] }, "reviewer"),
      secondModel,
      fresh: true,
      runId: "gha-999888777",
    });
    if (secondModel === "opus") {
      // OVD-1276: the second seat is a fresh-session Opus with its own id and run id.
      expect(payloads.map((item) => item.id)).toEqual([QA_ID, "opus-reviewer", "opus-reviewer-2"]);
      expect(payloads[2].header).toBe(`Architect review (opus) @ ${SHA}\nVERDICT: PASS_NOTES\nContext: fresh-session; no-build-context\nReviewer-Run: gha-999888777-opus2\n`);
      return;
    }
    expect(payloads.map((item) => item.id)).toEqual([QA_ID, "opus-reviewer", "sonnet-reviewer"]);
    expect(payloads[1].header).toContain("Context: fresh-session; no-build-context");
    expect(payloads[2].header).toBe(`Architect review (sonnet) @ ${SHA}\nVERDICT: PASS_NOTES\nReviewer-Run: gha-999888777\n`);
    expect(payloads[2]).toMatchObject({ role: "reviewer", verdict: "PASS_NOTES", modelFamily: "claude" });
  });

  it("a failed Sonnet seat does not block the Opus and QA verdicts", () => {
    const { payloads } = buildPayloads({
      sha: SHA,
      baseSha: BASE,
      model: "opus",
      checks: "green",
      qaSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "verifier"),
      reviewSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "reviewer"),
      secondReviewSeat: coerceSeat({}, "reviewer"),
      fresh: true,
      runId: "gha-999888777",
    });
    expect(payloads.map((item) => item.id)).toEqual([QA_ID, "opus-reviewer"]);
  });

  it("does not post a payload when QA reports INFRA", () => {
    const { payloads } = buildPayloads({
      sha: SHA,
      baseSha: BASE,
      model: "sonnet",
      checks: "pending",
      qaSeat: coerceSeat({ verdict: "INFRA", notes: [], findings: [] }, "verifier"),
    });
    expect(payloads).toEqual([]);
  });

  it("keeps a PASS_NOTES seat with only low/medium findings as PASS_NOTES", () => {
    const { payloads } = buildPayloads({
      sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
      reviewSeat: coerceSeat({
        verdict: "PASS_NOTES",
        notes: [],
        findings: [
          { severity: "medium", file: "scripts/x.mjs", line: 2, message: "later" },
          { severity: "low", file: "scripts/y.mjs", line: 3, message: "nit" },
        ],
      }, "reviewer"),
    });
    expect(payloads[0]).toMatchObject({ verdict: "PASS_NOTES", headerVerdict: "PASS_NOTES" });
    expect(payloads[0].findings.map((finding) => finding.severity)).toEqual(["medium", "low"]);
    expect(payloads[0].notes).toEqual(["info: review notes from hosted Claude review"]);
  });

  it("never posts a plain PASS that carries findings", () => {
    const seat = { verdict: "PASS", infra: false, notes: [], findings: [{ severity: "low", file: "a.mjs", line: 1, model: "claude", message: "" }] };
    const { payloads } = buildPayloads({ sha: SHA, baseSha: BASE, model: "sonnet", checks: "green", reviewSeat: seat });
    expect(payloads[0]).toMatchObject({ verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED" });
  });

  it.each([
    ["a low finding", [{ severity: "low", file: "scripts/x.mjs", line: 2, message: "nit" }]],
    ["a medium finding", [{ severity: "medium", file: "scripts/x.mjs", line: 2, message: "later" }]],
    ["an unplaceable low finding", [{ severity: "low", file: "n/a", message: "nit" }]],
  ])("promotes a raw PASS seat with %s to CHANGES_REQUIRED, even though coerceSeat says PASS_NOTES", (_name, findings) => {
    for (const modelFamily of ["claude", "codex"]) {
      const seat = coerceSeat({ verdict: "PASS", notes: [], findings }, "reviewer", modelFamily);
      expect(seat).toMatchObject({ rawVerdict: "PASS" });
      const { payloads } = buildPayloads({
        sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
        ...(modelFamily === "codex" ? { codexSeat: seat } : { reviewSeat: seat }),
      });
      expect(payloads[0]).toMatchObject({ verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED", modelFamily });
      expect(payloads[0].notes.some((note) => note.startsWith("high: ") && note.includes("gave PASS but reported findings"))).toBe(true);
    }
  });

  it("lets a raw PASS with notes only become PASS_NOTES", () => {
    const seat = coerceSeat({ verdict: "PASS", notes: ["low: typo"], findings: [] }, "reviewer");
    expect(seat).toMatchObject({ verdict: "PASS_NOTES", rawVerdict: "PASS" });
    const { payloads } = buildPayloads({ sha: SHA, baseSha: BASE, model: "sonnet", checks: "green", reviewSeat: seat });
    expect(payloads[0]).toMatchObject({ verdict: "PASS_NOTES", headerVerdict: "PASS_NOTES", notes: ["low: typo"] });
  });

  it("blocks a PASS_NOTES seat with a high finding", () => {
    const { payloads } = buildPayloads({
      sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
      reviewSeat: coerceSeat({ verdict: "PASS_NOTES", notes: ["low: x"], findings: [{ severity: "high", file: "a.mjs", line: 1, message: "bug" }] }, "reviewer"),
    });
    expect(payloads[0]).toMatchObject({ verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED" });
  });

  it.each([
    ["high", "n/a"],
    ["high", undefined],
    ["high", "../etc/passwd"],
    [undefined, "n/a"],
    ["critical", "/tmp/x"],
  ])("blocks a PASS_NOTES seat whose %s-severity finding has no usable file (%s), for Claude and Codex", (severity, file) => {
    for (const modelFamily of ["claude", "codex"]) {
      const seat = coerceSeat({ verdict: "PASS_NOTES", notes: ["low: x"], findings: [{ severity, file, message: "dropped" }] }, "reviewer", modelFamily);
      expect(seat.findings).toEqual([]);
      expect(seat.unplacedBlocking).toBe(1);
      const { payloads } = buildPayloads({
        sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
        ...(modelFamily === "codex" ? { codexSeat: seat } : { reviewSeat: seat }),
      });
      expect(payloads[0]).toMatchObject({ verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED", modelFamily, findings: [] });
      expect(payloads[0].notes).toContain(`high: hosted ${modelFamily === "codex" ? "Codex" : "Claude"} review reported a high or unrated finding with no usable file`);
    }
  });

  it("still drops an unplaceable low/medium/info finding from a PASS_NOTES seat", () => {
    const seat = coerceSeat({
      verdict: "PASS_NOTES",
      notes: ["low: x"],
      findings: ["low", "medium", "info"].map((severity) => ({ severity, file: "n/a", message: "dropped" })),
    }, "reviewer", "codex");
    expect(seat.unplacedBlocking).toBe(0);
    const { payloads } = buildPayloads({ sha: SHA, baseSha: BASE, model: "sonnet", checks: "green", codexSeat: seat });
    expect(payloads[0]).toMatchObject({ verdict: "PASS_NOTES", headerVerdict: "PASS_NOTES", findings: [], notes: ["low: x"] });
  });

  it("posts a codex seat as its own reviewer with model family codex", () => {
    const { payloads } = buildPayloads({
      sha: SHA, baseSha: BASE, model: "opus", checks: "green", fresh: true, runId: "gha-999888777",
      reviewSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "reviewer"),
      codexSeat: coerceSeat({ verdict: "PASS_NOTES", notes: ["low: nit"], findings: [{ severity: "medium", file: "a.mjs", line: 1, message: "m" }] }, "reviewer", "codex"),
    });
    expect(payloads.map((item) => item.id)).toEqual(["opus-reviewer", "codex-reviewer"]);
    expect(payloads[1]).toMatchObject({ role: "reviewer", verdict: "PASS_NOTES", modelFamily: "codex" });
    expect(payloads[1].findings[0].model).toBe("codex");
    expect(payloads[1].header).toBe(`Architect review (codex) @ ${SHA}\nVERDICT: PASS_NOTES\nReviewer-Run: gha-999888777-codex\n`);

    const failed = buildPayloads({
      sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
      codexSeat: coerceSeat({ verdict: "PASS_NOTES", notes: [], findings: [{ severity: "high", file: "a.mjs", line: 1, message: "bug" }] }, "reviewer", "codex"),
    });
    expect(failed.payloads[0]).toMatchObject({ id: "codex-reviewer", verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED" });
    expect(failed.payloads[0].notes).toEqual(["high: hosted Codex review requested changes; see findings"]);

    // A dormant seat (OUT holds {}) posts nothing.
    expect(buildPayloads({ sha: SHA, baseSha: BASE, model: "sonnet", checks: "green", codexSeat: coerceSeat({}, "reviewer", "codex") }).payloads).toEqual([]);
  });

  it("maps a reviewer FAIL or CHANGES_REQUIRED seat to a FAIL block", () => {
    for (const seatVerdict of ["FAIL", "CHANGES_REQUIRED"]) {
      const { payloads } = buildPayloads({
        sha: SHA, baseSha: BASE, model: "sonnet", checks: "green",
        reviewSeat: coerceSeat({ verdict: seatVerdict, notes: ["medium: x"], findings: [] }, "reviewer"),
      });
      expect(payloads[0]).toMatchObject({ verdict: "FAIL", headerVerdict: "CHANGES_REQUIRED" });
      expect(payloads[0].header).toContain("VERDICT: CHANGES_REQUIRED");
    }
  });
});

describe("emitBodies", () => {
  function tempRepo() {
    const dir = mkdtempSync(join(tmpdir(), "ovd-post-verdicts-"));
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "b\n");
    git("commit", "-qam", "head");
    return { dir, base, head: git("rev-parse", "HEAD") };
  }

  const emitIn = (dir, payload) => {
    // As on the runner: findings files are written under $RUNNER_TEMP, which emit-verdict allows.
    const previous = process.env.RUNNER_TEMP;
    process.env.RUNNER_TEMP = mkdtempSync(join(tmpdir(), "ovd-runner-temp-"));
    try {
      return emitBodies({ trustedRoot: TRUSTED_ROOT, gitCwd: dir, pr: 1084, payload });
    } finally {
      if (previous === undefined) delete process.env.RUNNER_TEMP;
      else process.env.RUNNER_TEMP = previous;
    }
  };

  it("emits a valid FAIL block for a review with a high finding instead of throwing (PR #1084 run 46582866937)", () => {
    const { dir, base, head } = tempRepo();
    const payload = buildPayloads({
      sha: head, baseSha: base, model: "opus", checks: "green", fresh: true, runId: "gha-46582866937",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/46581320428",
      qaSeat: coerceSeat({ verdict: "PASS_NOTES", notes: ["info: ok"], findings: [] }, "verifier"),
      reviewSeat: coerceSeat({
        verdict: "PASS_NOTES",
        notes: ["The fix is correct."],
        findings: [
          { severity: "high", file: ".github/workflows/jev-pr-screen.yml", line: 53, message: "dispatch bypass" },
          { severity: "info", file: ".github/workflows/jev-pr-screen.yml", line: 1, message: "no live proof" },
        ],
      }, "reviewer"),
    });
    const bodies = emitIn(dir, payload);
    expect(bodies.map((b) => [b.role, b.verdict])).toEqual([["verifier", "PASS_NOTES"], ["reviewer", "FAIL"]]);
    const review = bodies[1].body;
    expect(review.startsWith(`Architect review (opus) @ ${head}\nVERDICT: CHANGES_REQUIRED\n`)).toBe(true);
    const blocks = extractVerdictBlocks(review);
    expect(blocks).toHaveLength(1);
    const parsed = JSON.parse(blocks[0]);
    expect(validateVerdict(parsed).ok).toBe(true);
    expect(parsed.verdict).toBe("FAIL");
    expect(parsed.findings).toHaveLength(2);
  });

  it("emits a valid FAIL block for a raw PASS with findings and for an unplaceable high Codex finding", () => {
    const { dir, base, head } = tempRepo();
    const payload = buildPayloads({
      sha: head, baseSha: base, model: "opus", checks: "green", fresh: true, runId: "gha-46582866937",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/46581320428",
      reviewSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [{ severity: "low", file: "a.txt", line: 1, message: "nit" }] }, "reviewer"),
      codexSeat: coerceSeat({ verdict: "PASS_NOTES", notes: ["low: x"], findings: [{ severity: "high", file: "n/a", message: "no file" }] }, "reviewer", "codex"),
    });
    const bodies = emitIn(dir, payload);
    expect(bodies.map((b) => [b.id, b.verdict])).toEqual([["opus-reviewer", "FAIL"], ["codex-reviewer", "FAIL"]]);
    for (const body of bodies) {
      expect(body.body).toContain("VERDICT: CHANGES_REQUIRED\n");
      const parsed = JSON.parse(extractVerdictBlocks(body.body)[0]);
      expect(validateVerdict(parsed).ok).toBe(true);
      expect(parsed.notes.some((note) => note.startsWith("high: "))).toBe(true);
    }
  });

  it("emits a valid PASS_NOTES block for a review with only medium/info findings", () => {
    const { dir, base, head } = tempRepo();
    const payload = buildPayloads({
      sha: head, baseSha: base, model: "opus", checks: "green", fresh: true, runId: "gha-46582866937",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/46581320428",
      reviewSeat: coerceSeat({
        verdict: "PASS_NOTES",
        notes: [],
        findings: [
          { severity: "medium", file: ".github/workflows/jev-pr-screen.yml", line: 53, message: "tighten later" },
          { severity: "info", file: ".github/workflows/jev-pr-screen.yml", line: 1, message: "no live proof" },
        ],
      }, "reviewer"),
    });
    const [review] = emitIn(dir, payload);
    expect(review.body.startsWith(`Architect review (opus) @ ${head}\nVERDICT: PASS_NOTES\n`)).toBe(true);
    const parsed = JSON.parse(extractVerdictBlocks(review.body)[0]);
    expect(validateVerdict(parsed).ok).toBe(true);
    expect(parsed.verdict).toBe("PASS_NOTES");
    expect(parsed.findings.map((finding) => finding.severity)).toEqual(["medium", "info"]);
  });

  it("emits a valid codex reviewer block with model family codex", () => {
    const { dir, base, head } = tempRepo();
    const payload = buildPayloads({
      sha: head, baseSha: base, model: "opus", checks: "green", fresh: true, runId: "gha-46582866937",
      ciRunUrl: "https://github.com/optomachina/Overdrafter/actions/runs/46581320428",
      codexSeat: coerceSeat({ verdict: "PASS", notes: [], findings: [] }, "reviewer", "codex"),
    });
    const [review] = emitIn(dir, payload);
    expect(review).toMatchObject({ role: "reviewer", id: "codex-reviewer", verdict: "PASS" });
    expect(review.body.startsWith(`Architect review (codex) @ ${head}\nVERDICT: PASS\nReviewer-Run: gha-46582866937-codex\n`)).toBe(true);
    const parsed = JSON.parse(extractVerdictBlocks(review.body)[0]);
    expect(validateVerdict(parsed).ok).toBe(true);
    expect(parsed.verifier).toMatchObject({ id: "codex-reviewer", model_family: "codex" });
  });
});

describe("postBodies", () => {
  const prior = (checks) => ({
    user: { login: VERIFIER_LOGIN },
    body: `QA\n\`\`\`overdrafter-verdict\n${JSON.stringify({ role: "verifier", sha: SHA, verifier: { id: QA_ID }, readiness: { checks } }, null, 2)}\n\`\`\``,
  });
  const bodies = [{ role: "verifier", id: QA_ID, verdict: "PASS", body: "QA PASS" }];
  const post = (comments, checks) => {
    vi.mocked(runGh).mockClear();
    const result = postBodies({ token: "t", repo: "o/r", pr: "7", sha: SHA, comments, bodies, nowSha: SHA, checks });
    return { result, calls: vi.mocked(runGh).mock.calls.length };
  };

  it("re-posts QA at the same SHA when the earlier verdict had red checks and checks are now green (PR #1137)", () => {
    const { result, calls } = post([prior("red")], "green");
    expect(calls).toBe(1);
    expect(result.posted).toEqual([{ role: "verifier", url: "https://github.com/o/r/pull/7#issuecomment-1", verdict: "PASS" }]);
  });

  it("reads every comment page, so a green re-post on page two still dedupes", () => {
    const calls = [];
    const run = (token, args) => {
      calls.push(args);
      return `${JSON.stringify([prior("red")])}\n${JSON.stringify([prior("green")])}`;
    };
    const comments = readComments("t", "o/r", "7", run);
    expect(calls).toEqual([["api", "--paginate", "repos/o/r/issues/7/comments?per_page=100"]]);
    expect(comments).toHaveLength(2);
    const { result, calls: posts } = post(comments, "green");
    expect(posts).toBe(0);
    expect(result.posted).toEqual([{ role: "verifier", skipped: "already posted for this SHA" }]);
  });

  it("still skips a green QA after an earlier green one, and a red QA after an earlier red one", () => {
    for (const [earlier, now] of [["green", "green"], ["red", "red"], ["red", "pending"]]) {
      const { result, calls } = post([prior(earlier)], now);
      expect(calls).toBe(0);
      expect(result.posted).toEqual([{ role: "verifier", skipped: "already posted for this SHA" }]);
    }
  });
});
