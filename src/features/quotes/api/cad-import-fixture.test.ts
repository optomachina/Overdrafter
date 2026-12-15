import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchImportedAssembly } from "./cad-import-assembly-api";
import { fetchJobCadImports } from "./cad-imports-api";

const { readImports } = vi.hoisted(() => ({ readImports: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("./shared/rpc", () => ({
  untypedSupabase: {
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        in: () => query,
        not: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve: (result: unknown) => unknown) => readImports().then(resolve),
      };
      return query;
    },
  },
}));

beforeEach(() => {
  vi.stubEnv("DEV", true);
  vi.stubEnv("MODE", "development");
  window.history.replaceState(null, "", "/?fixture=client-quoted&importedFixture=1");
  readImports.mockResolvedValue({ data: [], error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

describe("CAD import fixture API reads", () => {
  it.each(["development", "test"])("loads the opted-in assembly and progress in %s mode", async (mode) => {
    vi.stubEnv("DEV", mode === "development");
    vi.stubEnv("MODE", mode);
    const assembly = await fetchImportedAssembly("fx-job-quoted-a");
    const imports = await fetchJobCadImports("fx-job-quoted-a");
    expect(assembly).toMatchObject({ name: "Test Fixture Assembly", status: "partial" });
    expect(assembly?.lines).toHaveLength(30);
    expect(imports).toMatchObject([{ status: "partial", partsTotal: 30, partsDone: 29 }]);
    expect(readImports).not.toHaveBeenCalled();
  });

  it("returns empty fixture results for jobs outside the assembly scenario", async () => {
    expect(await fetchImportedAssembly("synthetic-other-job")).toBeNull();
    expect(await fetchJobCadImports("synthetic-other-job")).toEqual([]);
    expect(readImports).not.toHaveBeenCalled();
  });

  it.each([
    "/?fixture=client-quoted",
    "/?fixture=client-quoted&importedFixture=0",
    "/?importedFixture=1",
  ])("reads the database without both fixture opt-ins: %s", async (url) => {
    window.history.replaceState(null, "", url);
    expect(await fetchImportedAssembly("fx-job-quoted-a")).toBeNull();
    expect(await fetchJobCadImports("fx-job-quoted-a")).toEqual([]);
    expect(readImports).toHaveBeenCalledTimes(2);
  });

  it("reads the database in production even with both fixture opt-ins", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("MODE", "production");
    expect(await fetchImportedAssembly("fx-job-quoted-a")).toBeNull();
    expect(await fetchJobCadImports("fx-job-quoted-a")).toEqual([]);
    expect(readImports).toHaveBeenCalledTimes(2);
  });
});
