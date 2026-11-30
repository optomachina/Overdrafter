import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertGhArgs,
  ghApiArgs,
  ghPrCommentArgs,
  ghPrViewHeadArgs,
  parseGhJson,
  resolveGhBin,
  runGh,
  runGhJson,
} from "./gh.mjs";

const REPO = "optomachina/Overdrafter";
const SHA = "a".repeat(40);

describe("gh api argv", () => {
  it("builds GET argv without --repo, matching the endpoints prepare and post-verdicts use", () => {
    expect(ghApiArgs(`repos/${REPO}/pulls/1073`)).toEqual(["api", `repos/${REPO}/pulls/1073`]);
    expect(ghApiArgs(`repos/${REPO}/commits/${SHA}/pulls`)).toEqual(["api", `repos/${REPO}/commits/${SHA}/pulls`]);
    expect(ghApiArgs(`repos/${REPO}/pulls/1073/files?per_page=100`, { paginate: true })).toEqual([
      "api",
      "--paginate",
      `repos/${REPO}/pulls/1073/files?per_page=100`,
    ]);
    expect(ghApiArgs(`repos/${REPO}/issues/1073/comments?per_page=100`)).toEqual([
      "api",
      `repos/${REPO}/issues/1073/comments?per_page=100`,
    ]);
    expect(
      ghApiArgs(`repos/${REPO}/commits/${SHA}/check-runs?per_page=100&filter=all`, { paginate: true, jq: ".check_runs" }),
    ).toEqual([
      "api",
      "--paginate",
      `repos/${REPO}/commits/${SHA}/check-runs?per_page=100&filter=all`,
      "--jq",
      ".check_runs",
    ]);
  });

  it("rejects the --repo flag that failed workflow_dispatch on #1073", () => {
    const failed = ["api", `--repo=${REPO}`, `repos/${REPO}/pulls/1073`];
    expect(() => assertGhArgs(failed)).toThrow(/does not accept --repo/);
    expect(() => assertGhArgs(["api", "--repo", REPO, `repos/${REPO}/pulls/1073`])).toThrow(/does not accept --repo/);
    expect(() => assertGhArgs(["api", "-R", REPO, `repos/${REPO}/pulls/1073`])).toThrow(/does not accept --repo/);
    expect(() => ghApiArgs(`repos/${REPO}/pulls/1073`)).not.toThrow();
    expect(ghApiArgs(`repos/${REPO}/pulls/1073`).some((arg) => arg === "--repo" || String(arg).startsWith("--repo=") || arg === "-R")).toBe(false);
  });

  it("rejects write-oriented or unknown api flags", () => {
    expect(() => assertGhArgs(["api", "-X", "POST", `repos/${REPO}/issues/1073/comments`])).toThrow(/unsupported gh api flag/);
    expect(() => assertGhArgs(["api", "--input", "body.json", `repos/${REPO}/pulls/1073`])).toThrow(/unsupported gh api flag/);
    expect(() => assertGhArgs(["api", "search/issues"])).toThrow(/repos\/<owner>\/<repo>/);
  });
});

describe("gh pr argv", () => {
  it("passes --repo as a separate flag for view and comment", () => {
    expect(ghPrViewHeadArgs(1073, REPO)).toEqual(["pr", "view", "1073", "--repo", REPO, "--json", "headRefOid"]);
    expect(ghPrCommentArgs(1073, REPO, "/tmp/comment.md")).toEqual([
      "pr",
      "comment",
      "1073",
      "--repo",
      REPO,
      "--body-file",
      "/tmp/comment.md",
    ]);
  });

  it("rejects --repo= bundling and missing --body-file", () => {
    expect(() => assertGhArgs(["pr", "view", "1073", `--repo=${REPO}`, "--json", "headRefOid"])).toThrow(/separate flag/);
    expect(() => assertGhArgs(["pr", "comment", "1073", "--repo", REPO, "--body", "hi"])).toThrow(/--body-file/);
  });
});

describe("runGh", () => {
  it("invokes the resolved absolute binary and never a PATH name", () => {
    const calls = [];
    const stdout = runGh("token", ghApiArgs(`repos/${REPO}/pulls/1073`), {
      exec: (bin, args, options) => {
        calls.push({ bin, args, envToken: options.env.GH_TOKEN, pathName: bin === "gh" });
        return '{"number":1073}';
      },
      resolve: () => "/usr/local/bin/gh",
    });
    expect(stdout).toBe('{"number":1073}');
    expect(calls).toEqual([
      { bin: "/usr/local/bin/gh", args: ["api", `repos/${REPO}/pulls/1073`], envToken: "token", pathName: false },
    ]);
    expect(isAbsolute(calls[0].bin)).toBe(true);
  });

  it("does not spawn when the argv shape is invalid", () => {
    expect(() =>
      runGh("token", ["api", `--repo=${REPO}`, `repos/${REPO}/pulls/1073`], {
        exec: () => {
          throw new Error("should not spawn");
        },
        resolve: () => "/usr/local/bin/gh",
      }),
    ).toThrow(/does not accept --repo/);
  });

  it("refuses a non-absolute gh path", () => {
    expect(() =>
      runGh("token", ghApiArgs(`repos/${REPO}/pulls/1073`), {
        exec: () => {
          throw new Error("should not spawn");
        },
        resolve: () => "gh",
      }),
    ).toThrow(/absolute path/);
  });

  it("parses paginated JSON chunks", () => {
    expect(parseGhJson('[{"filename":"a"}][{"filename":"b"}]', { paginate: true })).toEqual([
      { filename: "a" },
      { filename: "b" },
    ]);
    expect(
      runGhJson("token", ghApiArgs(`repos/${REPO}/pulls/1073/files?per_page=100`, { paginate: true }), {
        paginate: true,
        exec: () => '[{"filename":"a"}][{"filename":"b"}]',
        resolve: () => "/usr/bin/gh",
      }),
    ).toEqual([{ filename: "a" }, { filename: "b" }]);
  });
});

describe("resolveGhBin", () => {
  it("uses the fixed-directory lookup when GH_BIN is unset, and requires an absolute override", () => {
    const lookup = () => "/usr/bin/gh";
    expect(resolveGhBin({}, { lookup })).toBe("/usr/bin/gh");
    expect(resolveGhBin({ GH_BIN: "" }, { lookup })).toBe("/usr/bin/gh");
    expect(() => resolveGhBin({ GH_BIN: "gh" }, { lookup })).toThrow(/must be an absolute path/);
    expect(isAbsolute(resolveGhBin({}))).toBe(true);
  });
});
