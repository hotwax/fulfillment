import { type SyncHarness, createSyncHarness } from "@common/db/sync/pollingWorkerHarness";
import { clearSyncRegistry, registerDomains } from "@common/db/sync/syncRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { liveOrderDomains } from "@/db/domains";

vi.mock("@common/db/storage/dbClient", () => ({ dbClient: () => ({ ready: async () => {}, syncedThisLogin: () => Promise.resolve(true) }) }));
vi.mock("@common/db/sync/channels", () => ({ DB_SYNC_CHANNEL: "test-sync", subscribeToken: () => {} }));

let harness: SyncHarness;
const calls = new Map(["ordersOpen", "orderItems", "products", "pickers", "shipments", "picklists", "transferOrders"].map((name) => [name, vi.fn(() => Promise.resolve(0))]));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("self", { postMessage: vi.fn() });
  clearSyncRegistry();
  registerDomains([...calls].map(([name, sync]) => ({ name, sync, label: name, syncClass: "A" as const })));
  harness = createSyncHarness(() => ({} as any));
  await harness.start({ omsInstance: "test", maargUrl: "https://test/", token: "test", domains: [] });
});
afterEach(() => {
  harness.stop();
  clearSyncRegistry();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("stops off-page jobs across real worker ticks, preserves the current page's polling, and restarts on return", async () => {
  harness.setDomains(liveOrderDomains("open", "F1", ["F1"]));
  await harness.syncNow();
  expect(calls.get("ordersOpen")).toHaveBeenCalled();
  for(const call of calls.values()) {call.mockClear();}

  harness.setDomains(liveOrderDomains("completed", "F1", ["F1"]));
  await harness.syncNow();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(calls.get("ordersOpen")).not.toHaveBeenCalled();
  expect(calls.get("orderItems")).not.toHaveBeenCalled();
  expect(calls.get("pickers")).not.toHaveBeenCalled();
  expect(calls.get("picklists")).not.toHaveBeenCalled();
  expect(calls.get("transferOrders")).not.toHaveBeenCalled();
  expect(calls.get("shipments")!.mock.calls.length).toBeGreaterThanOrEqual(3);

  harness.setDomains([]);
  for(const call of calls.values()) {call.mockClear();}
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...calls.values()].every((call) => call.mock.calls.length === 0)).toBe(true);

  harness.setDomains(liveOrderDomains("open", "F1", ["F1"]));
  await harness.syncNow();
  expect(calls.get("ordersOpen")).toHaveBeenCalled();
});
