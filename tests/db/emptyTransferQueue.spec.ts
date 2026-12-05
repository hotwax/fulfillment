import { serviceState } from "@common/db";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";

const state = vi.hoisted(() => ({ sync: { syncedAt: {} as Record<string, number>, errors: {} as Record<string, string> } }));
vi.mock("@common/db", async () => {
  const { reactive } = await import("vue");

  return { serviceState: reactive(state.sync) };
});
vi.mock("@/db/appDbSync", () => ({ liveOrdersStatus: { running: true } }));
vi.mock("@/composables/useCachedLiveEntity", () => ({ useCachedLiveEntity: () => ({ records: ref([]), hydrated: ref(true), error: ref(null) }) }));
import { useLiveTransferOrders } from "@/composables/useLiveTransferOrders";

beforeEach(() => { serviceState.syncedAt = {}; serviceState.errors = {}; });
afterEach(() => vi.clearAllMocks());

it.each(["success", "failure", "startup failure"])("finishes loading an empty transfer queue on %s without a products pass", (result) => {
  const live = useLiveTransferOrders({ facilityId: ref("F1"), productStoreId: ref("S1"), stage: ref("open"), query: ref("") });
  expect(live.loaded.value).toBe(false);
  if(result === "success") { serviceState.syncedAt.transferOrders = 100; } else { serviceState.errors[result === "failure" ? "transferOrders" : "__start"] = "failed"; }
  expect(live.loaded.value).toBe(true);
});
