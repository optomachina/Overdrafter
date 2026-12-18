import { describe, expect, it } from "vitest";
import { loadSensitivePaths } from "../lib/sensitive-paths.mjs";
import { loadTrustedRouting, prepare, resolvePrRef } from "./prepare.mjs";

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

  it("dispatch can add independent Opus review without changing the path classification", () => {
    const result = prepare({
      env: { ...env, EVENT_NAME: "workflow_dispatch", DISPATCH_PR: "12" },
      root: process.cwd(), loadPaths: loadSensitivePaths, github: { ...github, files: () => [{ filename: "index.html" }] },
    });
    expect(result).toMatchObject({ sensitive: "false", model: "opus", sonnet_seat: "true" });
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

  it("gives a non-sensitive Claude-built PR one fresh Opus seat and no Sonnet seat", () => {
    const result = prepare({
      env,
      root: process.cwd(),
      loadPaths: loadSensitivePaths,
      github: { ...github, pull: () => ({ ...github.pull(), body: "Summary\n\nBuilt-by: bot=architect model=model:claude-opus\n" }) },
    });
    expect(result).toMatchObject({ model: "opus", sonnet_seat: "false", claude_built: "true", sensitive: "false", codex_seat: "true" });
  });

  it("keeps both seats on a sensitive Claude-built PR", () => {
    const result = prepare({
      env,
      root: process.cwd(),
      loadPaths: loadSensitivePaths,
      github: {
        ...github,
        pull: () => ({ ...github.pull(), body: "Built-by: bot=architect model=model:claude-opus" }),
        files: () => [{ filename: ".github/workflows/claude-pr-review.yml" }],
      },
    });
    expect(result).toMatchObject({ model: "opus", sonnet_seat: "true", second_seat: "opus", claude_built: "true", sensitive: "true", codex_seat: "true" });
  });

  it("runs the Codex seat only on a Claude-only build", () => {
    const withBody = (body) => prepare({ env, root: process.cwd(), loadPaths: loadSensitivePaths, github: { ...github, pull: () => ({ ...github.pull(), body }) } });
    expect(withBody("Built-by: bot=architect model=model:claude-opus; bot=designer model=model:claude-sonnet").codex_seat).toBe("true");
    for (const body of [
      "Built-by: bot=engineer model=model:codex",
      "Built-by: bot=engineer model=model:codex; bot=architect model=model:claude-opus",
      "Built-by: bot=overflow model=model:grok-overflow",
      "Built-by: bot=overflow model=model:grok-overflow; bot=architect model=model:claude-opus",
      "no builder line",
    ]) expect(withBody(body).codex_seat, body).toBe("false");
  });

  it("reviews other builders, and an unreadable routing file, as before", () => {
    const codex = { ...github, pull: () => ({ ...github.pull(), body: "Built-by: bot=engineer model=model:codex" }) };
    expect(prepare({ env, root: process.cwd(), loadPaths: loadSensitivePaths, github: codex }))
      .toMatchObject({ model: "sonnet", sonnet_seat: "false", claude_built: "false" });
    const claude = { ...github, pull: () => ({ ...github.pull(), body: "Built-by: bot=architect model=model:claude-opus" }) };
    expect(prepare({ env, root: process.cwd(), loadPaths: loadSensitivePaths, loadRoutingFor: () => null, github: claude }))
      .toMatchObject({ model: "sonnet", claude_built: "false", codex_seat: "false" });
    expect(loadTrustedRouting("/nonexistent-root")).toBeNull();
    expect(loadTrustedRouting(process.cwd())).not.toBeNull();
  });

  describe("pending required checks", () => {
    const pendingRuns = (done) => [
      { name: "ci", id: 3, head_sha: SHA, app: { id: 15368 }, status: done ? "completed" : "in_progress", conclusion: done ? "success" : null, html_url: "https://github.com/optomachina/Overdrafter/actions/runs/44/job/1" },
      { name: "provider-go-live", id: 2, head_sha: SHA, app: { id: 15368 }, status: "completed", conclusion: "success" },
      { name: "secret-scan", id: 1, head_sha: SHA, app: { id: 15368 }, status: "completed", conclusion: "success" },
    ];

    it("waits for the checks of a workflow_run and then reviews once they are green", () => {
      let polls = 0;
      const sleeps = [];
      const result = prepare({
        env, root: process.cwd(), loadPaths: loadSensitivePaths,
        github: { ...github, checkRuns: () => pendingRuns(++polls >= 3) },
        sleep: (ms) => sleeps.push(ms), waitAttempts: 5, waitIntervalMs: 7,
      });
      expect(sleeps).toEqual([7, 7]);
      expect(result.checks).toBe("green");
      expect(result.skip).toBe("false");
      expect(result.ci_run_url).toBe("https://github.com/optomachina/Overdrafter/actions/runs/44");
    });

    it("skips with a reason, after a bounded wait, when the checks never finish", () => {
      const sleeps = [];
      const result = prepare({
        env, root: process.cwd(), loadPaths: loadSensitivePaths,
        github: { ...github, checkRuns: () => pendingRuns(false) },
        sleep: (ms) => sleeps.push(ms), waitAttempts: 4, waitIntervalMs: 1,
      });
      expect(sleeps).toHaveLength(4);
      expect(result.skip).toBe("true");
      expect(result.skip_reason).toMatch(/still pending after waiting/);
    });

    it("stops waiting as soon as the PR head moves", () => {
      let sleeps = 0;
      let moved = false;
      const result = prepare({
        env, root: process.cwd(), loadPaths: loadSensitivePaths,
        github: { ...github, pull: () => ({ number: 12, draft: false, head: { sha: moved ? "9".repeat(40) : SHA }, base: { sha: BASE }, labels: [] }), checkRuns: () => pendingRuns(false) },
        sleep: () => { sleeps += 1; moved = true; }, waitAttempts: 10, waitIntervalMs: 1,
      });
      expect(sleeps).toBe(1);
      expect(result.skip).toBe("true");
    });

    it("never waits on a PR event: it skips at once and leaves the work to the CI workflow_run", () => {
      const result = prepare({
        env: { ...env, EVENT_NAME: "pull_request_target", PR_FROM_PULL_REQUEST: "12", HEAD_FROM_PULL_REQUEST: SHA, BASE_FROM_PULL_REQUEST: BASE, HEAD_REPO: "optomachina/Overdrafter", IS_DRAFT: "false", WR_PR: "", WR_HEAD_SHA: "" },
        root: process.cwd(), loadPaths: loadSensitivePaths,
        github: { ...github, checkRuns: () => pendingRuns(false) },
        sleep: () => { throw new Error("must not wait"); },
      });
      expect(result.skip).toBe("true");
      expect(result.skip_reason).toMatch(/waiting for required CI/);
    });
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
