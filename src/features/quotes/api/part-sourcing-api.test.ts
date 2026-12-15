import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("./shared/rpc", () => ({ callUntypedRpc: rpc }));
import { setCustomOrCots } from "./part-sourcing-api";

beforeEach(() => { rpc.mockReset(); });

describe("setCustomOrCots", () => {
  it("sends saves for the same part one at a time, in the order made, and numbers them as sent", async () => {
    const releases: (() => void)[] = [];
    rpc.mockImplementation((_name: string, args: { p_selection: string }) => new Promise((resolve) => {
      releases.push(() => resolve({ data: { selection: args.p_selection, itemId: "item-1" }, error: null }));
    }));
    const first = setCustomOrCots({ selection: "reference", itemId: "item-1" });
    const second = setCustomOrCots({ selection: "cots", itemId: "item-1" });
    const other = setCustomOrCots({ selection: "custom", itemId: "item-2" });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rpc).toHaveBeenCalledTimes(2);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    releases[0]();
    const firstResult = await first;
    await tick();
    expect(rpc).toHaveBeenCalledTimes(3);
    releases[1]();
    releases[2]();
    const [secondResult, otherResult] = await Promise.all([second, other]);
    expect(rpc.mock.calls.filter(([, args]) => args.p_item_id === "item-1").map(([, args]) => args.p_selection)).toEqual(["reference", "cots"]);
    expect(secondResult.sequence).toBeGreaterThan(firstResult.sequence ?? 0);
    expect(otherResult.selection).toBe("custom");
  });

  it("lets a later save run after an earlier one fails", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error("denied") }).mockResolvedValueOnce({ data: { selection: "cots", itemId: "item-1" }, error: null });
    await expect(setCustomOrCots({ selection: "reference", itemId: "item-1" })).rejects.toThrow();
    await expect(setCustomOrCots({ selection: "cots", itemId: "item-1" })).resolves.toMatchObject({ selection: "cots" });
  });
});
