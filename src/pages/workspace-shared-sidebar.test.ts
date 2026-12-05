import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pagesDir = path.dirname(fileURLToPath(import.meta.url));

const workspacePages = [
  "ClientHome.tsx",
  "ClientProject.tsx",
  "ClientProjectReview.tsx",
  "ClientPart.tsx",
  "ClientPartReview.tsx",
  "ClientParts.tsx",
  "ClientProjects.tsx",
  "ClientSearch.tsx",
  "ClientTrash.tsx",
  "ClientQuoteDetail.tsx",
] as const;

function usesSharedShell(source: string) {
  return source.includes("QuoteIntelligenceShell") || source.includes("ClientWorkspaceListFrame");
}

describe("shared workspace sidebar", () => {
  it("renders the shared shell on signed-in workspace pages, including detail routes", () => {
    for (const file of workspacePages) {
      const source = readFileSync(path.join(pagesDir, file), "utf8");
      expect(usesSharedShell(source), `${file} should use the shared QuoteIntelligenceShell sidebar`).toBe(true);
      expect(source).not.toContain('from "@/components/chat/WorkspaceSidebar"');
    }
  });
});
