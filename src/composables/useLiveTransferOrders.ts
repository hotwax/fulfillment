import { serviceState } from "@common";
import type { DbRow } from "@common/db";
import { type Ref, computed } from "vue";
import { useCachedLiveEntity } from "@/composables/useCachedLiveEntity";
import { liveOrdersStatus } from "@/db/appDbSync";
import { TRANSFER_ORDERS_DOMAIN } from "@/db/domains";
import { fulfillmentDb } from "@/db/fulfillmentDb";
import { filterTransferOrders, sortTransferOrders, toTransferOrderView } from "@/utils/transferOrderView";

interface LiveTransferOrdersOptions {
  facilityId: Ref<string | undefined>;
  stage: Ref<string>;
  query: Ref<string>;
}

// The facility's transfer orders in one stage, kept live from the app database. A visit shows the last sync at once and the
// worker's next pass updates the list in place.
export function useLiveTransferOrders(options: LiveTransferOrdersOptions) {
  const live = useCachedLiveEntity<DbRow>(fulfillmentDb.tables.transferOrders, () => {
    const facilityId = options.facilityId.value;
    const stage = options.stage.value;

    return facilityId ? { scope: { field: "facilityId", value: facilityId }, filter: (row: DbRow) => row.stage === stage } : { filter: () => false };
  }, () => `transferOrders:${options.stage.value}:${options.facilityId.value ?? ""}`);

  const all = computed(() => sortTransferOrders(live.records.value.map(toTransferOrderView), options.stage.value));
  const orders = computed(() => filterTransferOrders(all.value, options.query.value));
  const hydrated = computed(() => !!options.facilityId.value && (live.hydrated.value || !!live.error.value));
  // Nothing to wait for once rows are in, or this visit's first pass has landed or failed. The page keeps the worker's
  // transfer order pass to itself, so its own clock says when, not the order pages' facility announcements.
  const loaded = computed(() => {
    if(!hydrated.value) {return false;}
    if(all.value.length) {return true;}

    return !liveOrdersStatus.running || !!serviceState.syncedAt[TRANSFER_ORDERS_DOMAIN] || !!serviceState.errors[TRANSFER_ORDERS_DOMAIN] || !!serviceState.errors.__start;
  });

  return { orders, all, loaded };
}
