import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";

const fixture = vi.hoisted(() => ({
  records: {} as Record<string, any[]>,
  status: { running: true, ordersSyncedAtByFacility: {} as Record<string, number>, facilitySyncedAt: {} as Record<string, number>, hiddenOrderKeys: new Set<string>() }
}));
vi.mock("@common/db", async () => {
  const { reactive } = await import("vue");

  return { serviceState: reactive({ errors: {} }) };
});
vi.mock("@/db/appDbSync", async () => {
  const { reactive } = await import("vue");

  return { liveOrdersStatus: reactive(fixture.status) };
});
vi.mock("@/db/deviceSettings", () => ({ deviceSettings: { openOrderFilterDimensions: [] } }));
vi.mock("@/composables/useProductCacheBridge", () => ({ useProductCacheBridge: () => {} }));
vi.mock("@/composables/useCachedLiveEntity", async () => {
  const { computed, reactive, ref } = await import("vue");
  fixture.records = reactive({ orders: [], orderItems: [], products: [], shipmentMethodTypes: [] });

  return { useCachedLiveEntity: (table: string, options?: () => any) => ({
    records: computed(() => fixture.records[table].filter((row) => {
      const scope = options?.().scope;

      return !scope || row[scope.field] === scope.value;
    })), hydrated: ref(true), error: ref(null)
  }) };
});
import { useLiveOpenOrders } from "@/composables/useLiveOpenOrders";
import { liveOrdersStatus } from "@/db/appDbSync";

let scope: ReturnType<typeof effectScope>;
const order = (id = "O1", facilityId = "F1") => ({ orderId: id, shipGroupSeqId: "01", facilityId, productStoreId: "S1", syncedAt: 1 });
const item = (id = "O1") => ({ orderId: id, shipGroupSeqId: "01", orderItemSeqId: "01", productId: "P1" });
const open = (facilityId = ref<string | undefined>("F1")) => scope.run(() => useLiveOpenOrders({ facilityId, productStoreId: ref("S1"), query: ref(""), selections: ref({}), pickSize: ref(10) }))!;

beforeEach(() => {
  for(const name of Object.keys(fixture.records)) { fixture.records[name] = []; }
  liveOrdersStatus.running = true;
  liveOrdersStatus.ordersSyncedAtByFacility = {};
  liveOrdersStatus.facilitySyncedAt = {};
  scope = effectScope();
});
afterEach(() => scope.stop());

it("shows usable cached orders immediately without a progress bar while the first refresh is pending", () => {
  fixture.records.orders = [order()];
  fixture.records.orderItems = [item()];
  const live = open();
  expect(live.allOrders.value).toHaveLength(1);
  expect(live.loadState.value.loaded).toBe(true);
});

it("keeps progress closed while new background orders are hydrating and when the queue becomes empty", () => {
  fixture.records.orders = [order()];
  fixture.records.orderItems = [item()];
  const live = open();
  expect(live.loadState.value.loaded).toBe(true);
  fixture.records.orders = [order(), order("O2")];
  liveOrdersStatus.ordersSyncedAtByFacility.F1 = 100;
  expect(live.allOrders.value).toHaveLength(1);
  expect(live.loadState.value.loaded).toBe(true);
  fixture.records.orderItems = [item(), item("O2")];
  expect(live.allOrders.value).toHaveLength(2);
  expect(live.loadState.value.loaded).toBe(true);
  fixture.records.orders = [];
  expect(live.loadState.value.loaded).toBe(true);
});

it("waits for the first uncached facility instead of borrowing another facility's completion", () => {
  const facilityId = ref<string | undefined>("F1");
  const live = open(facilityId);
  expect(live.loadState.value.loaded).toBe(false);
  liveOrdersStatus.ordersSyncedAtByFacility.F1 = 100;
  expect(live.loadState.value.loaded).toBe(true);
  facilityId.value = "F2";
  expect(live.loadState.value.loaded).toBe(false);
  liveOrdersStatus.ordersSyncedAtByFacility.F2 = 200;
  expect(live.loadState.value.loaded).toBe(true);
});

it("resets initial loading on logout instead of carrying readiness into the next session", () => {
  fixture.records.orders = [order()];
  fixture.records.orderItems = [item()];
  const live = open();
  expect(live.loadState.value.loaded).toBe(true);
  liveOrdersStatus.running = false;
  fixture.records.orders = [];
  fixture.records.orderItems = [];
  liveOrdersStatus.ordersSyncedAtByFacility = {};
  liveOrdersStatus.running = true;
  expect(live.loadState.value.loaded).toBe(false);
});
