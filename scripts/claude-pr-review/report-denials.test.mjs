import { describe, expect, it } from "vitest";
import { listDenials } from "./report-denials.mjs";

describe("listDenials", () => {
  it("lists tool name and denied command from the result message only", () => {
    const messages = [
      { type: "system", subtype: "init" },
      {
        type: "result",
        permission_denials: [
          { tool_name: "Bash", tool_use_id: "x", tool_input: { command: "cd /w; git -C head rev-parse HEAD" } },
          { tool_name: "Write", tool_input: { file_path: "/w/a.txt", content: "secret-ish" } },
        ],
      },
    ];
    expect(listDenials(messages)).toEqual(["Bash: cd /w; git -C head rev-parse HEAD", "Write: /w/a.txt"]);
  });

  it("truncates long commands and tolerates missing denials", () => {
    const long = "x".repeat(400);
    const [line] = listDenials([{ type: "result", permission_denials: [{ tool_name: "Bash", tool_input: { command: long } }] }]);
    expect(line.length).toBeLessThan(320);
    expect(listDenials([{ type: "result" }])).toEqual([]);
    expect(listDenials({ type: "result", permission_denials: [] })).toEqual([]);
  });
});
