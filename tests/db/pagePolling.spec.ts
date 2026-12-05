import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { liveOrderDomains } from "@/db/domains";

const statusListener = vi.hoisted(() => ({ onStatus: null as any }));

const sync = vi.hoisted(() => ({
  startAppDbSync: vi.fn(), syncService: vi.fn(), activateSyncDomains: vi.fn(), deactivateSyncDomains: vi.fn(),
  resyncDomain: vi.fn(), stopAppDbSync: vi.fn(), bootstrapState: { errors: {} },
  createSyncDomainOwner: vi.fn((label: string) => `${label}:${Math.random()}`)
}));
vi.mock("@common", () => ({ commonUtil: { getOMSInstanceName: () => "test" }, logger: { error: vi.fn() } }));
vi.mock("@common/db", () => ({ setupAppDbSync: (config: any) => {
  statusListener.onStatus = config.onStatus;

  return sync;
} }));

let facade: typeof import("@/db/appDbSync");
const facilities = [{ facilityId: "F1" }, { facilityId: "F2" }];
const names = (page?: Parameters<typeof liveOrderDomains>[0]) => [...new Set(liveOrderDomains(page, "F1", ["F1", "F2"], "S1").map((domain) => domain.name))];
const latestDomains = () => sync.activateSyncDomains.mock.lastCall?.[0] ?? [];

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("BroadcastChannel", undefined);
  sync.startAppDbSync.mockResolvedValue(undefined);
  sync.syncService.mockReturnValue({});
  sync.activateSyncDomains.mockResolvedValue(undefined);
  sync.deactivateSyncDomains.mockResolvedValue(undefined);
  sync.resyncDomain.mockResolvedValue(undefined);
  facade = await import("@/db/appDbSync");
});

describe("page-specific polling", () => {
  it("activates only a page's queue and dependencies", () => {
    expect(names("open")).toEqual(["ordersOpen", "orderItems", "products", "pickers"]);
    expect(names("in-progress")).toEqual(["shipments", "picklists", "products"]);
    expect(names("completed")).toEqual(["shipments", "products"]);
    expect(names("transfer-orders")).toEqual(["transferOrders"]);
    expect(names()).toEqual([]);
    expect(liveOrderDomains("open")).toEqual([]);
    expect(liveOrderDomains("completed", "F1")[0].args.stage).toBe("completed");
  });

  it("starts no queue on an unrelated page and activates on entering a queue", async () => {
    await facade.startLiveOrdersSync(facilities, "F1", "S1");
    expect(sync.activateSyncDomains).not.toHaveBeenCalled();
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    expect(latestDomains().map((domain: any) => domain.name)).toContain("ordersOpen");
    await facade.clearLiveOrdersPage("open:1");
    expect(sync.deactivateSyncDomains).toHaveBeenLastCalledWith("open:1");
    await facade.refreshLiveOrders();
    expect(sync.resyncDomain).not.toHaveBeenCalled();
    expect(sync.stopAppDbSync).not.toHaveBeenCalled();
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    expect(sync.activateSyncDomains).toHaveBeenCalledTimes(2);
  });

  it("ignores the departing Ionic page's late teardown", async () => {
    await facade.startLiveOrdersSync(facilities, "F1", "S1");
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    await facade.setLiveOrdersPage("completed:2", "completed", "F1", "S1");
    expect(sync.deactivateSyncDomains).toHaveBeenCalledOnce();
    expect(sync.deactivateSyncDomains).toHaveBeenCalledWith("open:1");
    await facade.clearLiveOrdersPage("open:1");
    expect(sync.deactivateSyncDomains).toHaveBeenCalledOnce();
    expect(latestDomains().map((domain: any) => domain.name)).toEqual(["shipments", "products"]);
    await facade.refreshLiveOrders();
    expect(sync.resyncDomain.mock.calls.map(([name]) => name)).toEqual(["shipments", "products"]);
  });

  it("uses the latest page when navigation happens during worker startup", async () => {
    let ready!: () => void;
    let service: object | null = null;
    sync.syncService.mockImplementation(() => service);
    sync.startAppDbSync.mockImplementation(() => new Promise<void>((resolve) => { ready = () => { service = {}; resolve(); }; }));
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    const start = facade.startLiveOrdersSync(facilities, "F1", "S1");
    await facade.setLiveOrdersPage("transfer:2", "transfer-orders", "F2", "S2");
    await facade.clearLiveOrdersPage("open:1");
    ready();
    await start;
    expect(latestDomains()).toEqual([{ name: "transferOrders", intervalMs: 15000, args: { facilityId: "F2" } }]);
  });

  it("does not activate queues after logout interrupts startup", async () => {
    let ready!: () => void;
    sync.startAppDbSync.mockImplementation(() => new Promise<void>((resolve) => { ready = resolve; }));
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    const start = facade.startLiveOrdersSync(facilities, "F1", "S1");
    await facade.stopLiveOrdersSync();
    ready();
    await start;
    expect(sync.activateSyncDomains).not.toHaveBeenCalled();
    expect(facade.liveOrdersStatus.running).toBe(false);
  });

  it("keeps cached page watchers from taking back the worker on a facility change", async () => {
    const { useLiveOrdersPolling } = await import("@/composables/useLiveOrdersPolling");
    const scope = effectScope();
    const facility = ref<string | undefined>("F1");
    const store = ref<string | undefined>("S1");
    const open = scope.run(() => useLiveOrdersPolling("open", facility, store))!;
    const completed = scope.run(() => useLiveOrdersPolling("completed", facility, store))!;
    await facade.startLiveOrdersSync(facilities, "F1", "S1");
    await open.activate();
    await completed.activate();
    await open.deactivate();
    facility.value = "F2";
    store.value = undefined;
    await nextTick();
    await facade.refreshLiveOrders([]);
    expect(latestDomains()[0]).toMatchObject({ name: "shipments", args: { facilityId: "F2", productStoreId: undefined, stage: "completed" } });
    await completed.deactivate();
    sync.activateSyncDomains.mockClear();
    facility.value = "F1";
    await nextTick();
    expect(sync.activateSyncDomains).not.toHaveBeenCalled();
    scope.stop();
  });

  it("stops a multi-domain refresh when its page leaves mid-refresh", async () => {
    await facade.startLiveOrdersSync(facilities, "F1", "S1");
    await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
    sync.resyncDomain.mockImplementationOnce(async () => { await facade.clearLiveOrdersPage("open:1"); });
    await facade.refreshLiveOrders();
    expect(sync.resyncDomain.mock.calls.map(([name]) => name)).toEqual(["ordersOpen"]);
  });
});

it("keeps picklist freshness scoped to the facility whose orders and items actually synced", async () => {
  const { activationKey } = await import("@common/db/sync/syncRegistry");
  await facade.startLiveOrdersSync(facilities, "F1", "S1");
  await facade.setLiveOrdersPage("open:1", "open", "F1", "S1");
  const orderStatus = { type: "sync-end", domain: "ordersOpen", key: activationKey({ name: "ordersOpen", args: { facilityIds: ["F1"] } }), at: 100 };
  const itemStatus = { type: "sync-end", domain: "orderItems", key: activationKey({ name: "orderItems", args: { facilityId: "F1", only: true } }), at: 101 };
  statusListener.onStatus(orderStatus);
  statusListener.onStatus(itemStatus);
  expect(facade.liveOrdersStatus.itemsSyncedAtByFacility.F1).toBe(100);
  await facade.setLiveOrdersPage("open:1", "open", "F2", "S2");
  // An old worker message can arrive before its activation-reset response.
  statusListener.onStatus(orderStatus);
  statusListener.onStatus(itemStatus);
  expect(facade.liveOrdersStatus.ordersSyncedAtByFacility.F2).toBeUndefined();
  expect(facade.liveOrdersStatus.itemsSyncedAtByFacility.F2).toBeUndefined();
});
