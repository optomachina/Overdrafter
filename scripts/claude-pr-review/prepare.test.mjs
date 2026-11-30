import { describe, expect, it } from "vitest";
import { loadSensitivePaths } from "../lib/sensitive-paths.mjs";
import { prepare, resolvePrRef } from "./prepare.mjs";

const SHA = "c".repeat(40);
const BASE = "d".repeat(40);

describe("resolvePrRef", () => {
  it("reads pull_request_target fields", () => {
    expect(resolvePrRef({
      EVENT_NAME: "pull_request_target",
      PR_FROM_PULL_REQUEST: "12",
      HEAD_FROM_PULL_REQUEST: SHA,
      BASE_FROM_PULL_REQUEST: BASE,
      HEAD_REPO: "optomachina/Overdrafter",
      IS_DRAFT: "false",
    })).toEqual({ pr: "12", sha: SHA, baseSha: BASE, headRepo: "optomachina/Overdrafter", isDraft: false });
  });

  it("reads workflow_run and dispatch fields", () => {
    expect(resolvePrRef({ EVENT_NAME: "workflow_dispatch", DISPATCH_PR: "99" }).pr).toBe("99");
    expect(resolvePrRef({ EVENT_NAME: "workflow_run", WR_PR: "7", WR_HEAD_SHA: SHA, WR_HEAD_REPO: "optomachina/Overdrafter" }).sha).toBe(SHA);
  });
});

describe("prepare", () => {
  const files = [{ filename: "src/app.tsx" }];
  const github = {
    pull: () => ({ number: 12, draft: false, head: { sha: SHA }, base: { sha: BASE }, labels: [] }),
    pullByHead: () => github.pull(),
    files: () => files,
    checkRuns: () => [
      { name: "ci", id: 3, head_sha: SHA, app: { id: 15368 }, status: "completed", conclusion: "success", html_url: "https://github.com/optomachina/Overdrafter/actions/runs/44/job/1" },
      { name: "provider-go-live", id: 2, head_sha: SHA, app: { id: 15368 }, status: "completed", conclusion: "success" },
      { name: "secret-scan", id: 1, head_sha: SHA, app: { id: 15368 }, status: "completed", conclusion: "success" },
    ],
  };

  const env = {
    REPOSITORY: "optomachina/Overdrafter",
    EVENT_NAME: "workflow_run",
    HAS_OAUTH: "true",
    HAS_APP_KEY: "true",
    WR_PR: "12",
    WR_HEAD_SHA: SHA,
    WR_HEAD_REPO: "optomachina/Overdrafter",
    WR_CONCLUSION: "success",
  };

  it("classifies a non-sensitive PR as Sonnet and does not skip when CI is green", () => {
    const result = prepare({
      env,
      root: process.cwd(),
      loadPaths: loadSensitivePaths,
      github,
    });
    expect(result.skip).toBe("false");
    expect(result.model).toBe("sonnet");
    expect(result.sensitive).toBe("false");
    expect(result.checks).toBe("green");
    expect(result.ci_run_url).toBe("https://github.com/optomachina/Overdrafter/actions/runs/44");
    expect(result.run_qa).toBe("true");
  });

  it("selects Opus when the trusted matcher reports a sensitive path", () => {
    const result = prepare({
      env,
      root: process.cwd(),
      loadPaths: loadSensitivePaths,
      github: { ...github, files: () => [{ filename: ".github/workflows/claude-pr-review.yml" }] },
    });
    expect(result.model).toBe("opus");
    expect(result.sensitive).toBe("true");
    expect(result.classes).toBe("infra_ci");
  });

  it("skips when the OAuth token is missing, without needing a network call for the reason", () => {
    const result = prepare({
      env: { ...env, HAS_OAUTH: "false", WR_PR: "", WR_HEAD_SHA: "" },
      root: process.cwd(),
      loadPaths: loadSensitivePaths,
      github: { pull() { throw new Error("should not be called"); }, pullByHead() { throw new Error("should not be called"); }, files() { return []; }, checkRuns() { return []; } },
    });
    expect(result.skip).toBe("true");
    expect(result.skip_reason).toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
  });
});
