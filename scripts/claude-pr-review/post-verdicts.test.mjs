import { describe, expect, it } from "vitest";
import { QA_ID, buildPayloads, coerceSeat } from "./parse.mjs";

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

  it("promotes a review PASS with findings to CHANGES_REQUIRED", () => {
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
    expect(payloads[0].verdict).toBe("CHANGES_REQUIRED");
    expect(payloads[0].id).toBe("opus-reviewer");
    expect(payloads[0].header).toContain("Context: fresh-session; no-build-context");
    expect(payloads[0].header).toContain("VERDICT: CHANGES_REQUIRED");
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
});
