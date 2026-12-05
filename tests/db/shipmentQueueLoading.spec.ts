import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";

const state = vi.hoisted(() => ({ config: {} as any, service: {} as any }));
vi.mock("@common", () => ({ commonUtil: { getOMSInstanceName: () => "test" }, logger: { error: vi.fn() } }));
vi.mock("@common/db", async () => {
  const { reactive } = await import("vue");

  return {
    serviceState: reactive({ syncedAt: {} as Record<string, number>, errors: {} as Record<string, string> }),
    setupAppDbSync: (config: any) => {
      state.config = config;

      return state.service;
    }
  };
});
vi.mock("@/composables/useCachedLiveEntity", async () => {
  const { ref } = await import("vue");

  return { useCachedLiveEntity: () => ({ records: ref([]), hydrated: ref(true), error: ref(null) }) };
});
vi.mock("@/composables/useProductCacheBridge", () => ({ useProductCacheBridge: () => {} }));
vi.mock("@/store/order", () => ({ useOrderStore: () => ({}) }));
vi.mock("@/store/productStore", () => ({ useProductStore: () => ({ getProductStoreShipmentMethCount: 0 }) }));

let facade: typeof import("@/db/appDbSync");
let useLiveShipments: typeof import("@/composables/useLiveShipments")["useLiveShipments"];
let serviceState: typeof import("@common/db")["serviceState"];
let scope: ReturnType<typeof effectScope>;
const settled = (facilityId = "F1", stage = "completed", productStoreId = "S1") => {
  state.config.onStatus({ type: "shipment-queue-settled", facilityId, stage, productStoreId });
  // Model the shared timestamp before the worker's asynchronous activation-reset message arrives.
  serviceState.syncedAt.shipments = 100;
};

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("BroadcastChannel", undefined);
  state.service = {
    createSyncDomainOwner: (name: string) => name,
    startAppDbSync: () => Promise.resolve(), syncService: () => ({}),
    activateSyncDomains: () => Promise.resolve(), deactivateSyncDomains: () => Promise.resolve(),
    stopAppDbSync: () => Promise.resolve()
  };
  facade = await import("@/db/appDbSync");
  ({ useLiveShipments } = await import("@/composables/useLiveShipments"));
  ({ serviceState } = await import("@common/db"));
  serviceState.syncedAt = {};
  serviceState.errors = {};
  scope = effectScope();
  await facade.startLiveOrdersSync([{ facilityId: "F1" }, { facilityId: "F2" }], "F1", "S1");
});
afterEach(() => { scope.stop(); vi.unstubAllGlobals(); });

const queue = (facilityId = ref<string | undefined>("F1"), productStoreId = ref<string | undefined>("S1")) =>
  scope.run(() => useLiveShipments({ facilityId, productStoreId, stage: "completed" }))!;

describe("shipment queue completion", () => {
  it.each(["previous success", "previous failure"])("does not show Completed as empty after In Progress's %s", async (previous) => {
    await facade.setLiveOrdersPage("progress", "in-progress", "F1", "S1");
    settled("F1", "in-progress");
    serviceState.syncedAt.shipments = 100;
    if(previous === "previous failure") {serviceState.errors.shipments = "failed";}
    await facade.setLiveOrdersPage("completed", "completed", "F1", "S1");
    const live = queue();
    expect(live.loaded.value).toBe(false);
    // Even a delayed response from the outgoing queue cannot finish this queue's loading.
    settled("F1", "in-progress");
    expect(live.loaded.value).toBe(false);
    settled();
    expect(live.loaded.value).toBe(true);
  });

  it.each(["facility", "product store"])("waits for the requested %s and ignores a late old response", async (changed) => {
    const facilityId = ref<string | undefined>("F1");
    const productStoreId = ref<string | undefined>("S1");
    await facade.setLiveOrdersPage("completed", "completed", "F1", "S1");
    const live = queue(facilityId, productStoreId);
    settled();
    expect(live.loaded.value).toBe(true);
    if(changed === "facility") {facilityId.value = "F2";} else {productStoreId.value = "S2";}
    await facade.setLiveOrdersPage("completed", "completed", facilityId.value, productStoreId.value);
    expect(live.loaded.value).toBe(false);
    settled();
    expect(live.loaded.value).toBe(false);
    settled(facilityId.value, "completed", productStoreId.value);
    expect(live.loaded.value).toBe(true);
  });

  it("waits for this visit's pass after leaving and returning to the same queue", async () => {
    await facade.setLiveOrdersPage("completed", "completed", "F1", "S1");
    const live = queue();
    settled();
    expect(live.loaded.value).toBe(true);
    await facade.clearLiveOrdersPage("completed");
    settled();
    await facade.setLiveOrdersPage("completed", "completed", "F1", "S1");
    expect(live.loaded.value).toBe(false);
    settled();
    expect(live.loaded.value).toBe(true);
    await facade.stopLiveOrdersSync();
    expect(facade.liveOrdersStatus.shipmentQueuesSettled).toEqual({});
  });

  it("does not keep loading if the worker fails to start", async () => {
    await facade.setLiveOrdersPage("completed", "completed", "F1", "S1");
    const live = queue();
    expect(live.loaded.value).toBe(false);
    serviceState.errors.__start = "worker failed";
    expect(live.loaded.value).toBe(true);
  });

});
