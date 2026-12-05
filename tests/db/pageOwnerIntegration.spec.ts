import { type SyncHarness, createSyncHarness } from "@common/db/sync/pollingWorkerHarness";
import { clearSyncRegistry, registerDomains } from "@common/db/sync/syncRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ harness: null as SyncHarness | null, onStatus: (() => {}) as (data: any) => void }));
vi.mock("@common", () => ({ commonUtil: { getOMSInstanceName: () => "test" }, logger: { error: vi.fn() } }));
vi.mock("@common/db/storage/dbClient", () => ({ dbClient: () => ({ ready: () => Promise.resolve(), syncedThisLogin: () => Promise.resolve(true) }) }));
vi.mock("@common/db/sync/channels", () => ({ DB_SYNC_CHANNEL: "test-sync", subscribeToken: () => {} }));
vi.mock("@/db/fulfillmentDb", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/db/fulfillmentDb")>();

  return { ...original, fulfillmentDb: { ...original.fulfillmentDb, client: () => ({ clearAllTables: () => Promise.resolve() }) } };
});
vi.mock("@common/db", async () => {
  // Keep the real owner management. Replace only the service's worker transport and database.
  const { setupAppDbSync } = await import("@common/db/sync/setupAppDbSync");

  return { setupAppDbSync: (config: any) => setupAppDbSync({
    ...config,
    createSyncService: (options: any) => {
      state.onStatus = options.onStatus;

      return {
        ...state.harness!,
        start: () => state.harness!.start({ omsInstance: "test", maargUrl: "https://test/", token: "test", domains: [] }),
        setDomains: (domains: any) => {
          state.harness!.setDomains(domains);

          return Promise.resolve();
        }
      } as any;
    }
  }) };
});

let facade: typeof import("@/db/appDbSync");
const calls = new Map(["ordersOpen", "orderItems", "products", "pickers", "shipments", "picklists", "transferOrders"].map((name) => [name, vi.fn(() => Promise.resolve(0))]));

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("self", { postMessage: (data: any) => state.onStatus(data) });
  clearSyncRegistry();
  for(const call of calls.values()) {call.mockClear();}
  registerDomains([...calls].map(([name, sync]) => ({ name, sync, label: name, syncClass: "A" as const })));
  state.harness = createSyncHarness(() => ({} as any));
  facade = await import("@/db/appDbSync");
  await facade.startLiveOrdersSync([{ facilityId: "F1" }], "F1", "S1");
});
afterEach(async () => {
  await facade.stopLiveOrdersSync();
  state.harness?.stop();
  clearSyncRegistry();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("replaces Open's domains through the real owner API, ignores its late leave, and releases Completed's domains", async () => {
  const openOwner = facade.createLiveOrdersOwner("open");
  const completedOwner = facade.createLiveOrdersOwner("completed");
  await facade.setLiveOrdersPage(openOwner, "open", "F1", "S1");
  await state.harness!.syncNow();
  expect(calls.get("ordersOpen")).toHaveBeenCalled();

  await facade.setLiveOrdersPage(completedOwner, "completed", "F1", "S1");
  await facade.clearLiveOrdersPage(openOwner);
  await state.harness!.syncNow();
  for(const call of calls.values()) {call.mockClear();}
  await vi.advanceTimersByTimeAsync(30_000);
  expect(calls.get("ordersOpen")).not.toHaveBeenCalled();
  expect(calls.get("orderItems")).not.toHaveBeenCalled();
  expect(calls.get("pickers")).not.toHaveBeenCalled();
  expect(calls.get("shipments")).toHaveBeenCalledTimes(2);

  await facade.clearLiveOrdersPage(completedOwner);
  for(const call of calls.values()) {call.mockClear();}
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...calls.values()].every((call) => call.mock.calls.length === 0)).toBe(true);
});

it("releases Open's registrations when the incoming page has no facility yet", async () => {
  const openOwner = facade.createLiveOrdersOwner("open");
  const completedOwner = facade.createLiveOrdersOwner("completed");
  await facade.setLiveOrdersPage(openOwner, "open", "F1", "S1");
  await state.harness!.syncNow();
  await facade.setLiveOrdersPage(completedOwner, "completed");
  await facade.clearLiveOrdersPage(openOwner);
  for(const call of calls.values()) {call.mockClear();}
  await vi.advanceTimersByTimeAsync(30_000);
  expect([...calls.values()].every((call) => call.mock.calls.length === 0)).toBe(true);
});
