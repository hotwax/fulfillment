import { commonDomains } from "@common/db/domain/commonDomains";
import type { ActiveDomain } from "@common/db/sync/syncRegistry";
import type { SyncDomain } from "@common/db/types";
import { OPEN_ORDERS_DOMAIN, openOrdersDomain } from "./openOrdersDomain";
import { ORDER_ITEMS_DOMAIN, orderItemsDomain } from "./orderItemsDomain";
import { PICKERS_DOMAIN, pickersDomain } from "./pickersDomain";
import { PICKLISTS_DOMAIN, picklistsDomain } from "./picklistsDomain";
import { PRODUCTS_DOMAIN, productsDomain } from "./productsDomain";
import { SHIPMENTS_DOMAIN, shipmentsDomain } from "./shipmentsDomain";
import { TRANSFER_ORDERS_DOMAIN, transferOrdersDomain } from "./transferOrdersDomain";

export { OPEN_ORDERS_DOMAIN, ORDER_ITEMS_DOMAIN, PICKERS_DOMAIN, PICKLISTS_DOMAIN, PRODUCTS_DOMAIN, SHIPMENTS_DOMAIN, TRANSFER_ORDERS_DOMAIN };
export { LIVE_ORDERS_CHANNEL } from "./productsDomain";

const LIVE_ORDERS_INTERVAL_MS = 15_000;
// Who can pick changes rarely.
const PICKERS_INTERVAL_MS = 5 * 60 * 1000;

export const FULFILLMENT_SYNC_DOMAINS: SyncDomain[] = [commonDomains.shipmentMethodType, openOrdersDomain, orderItemsDomain, shipmentsDomain, picklistsDomain, pickersDomain, transferOrdersDomain, productsDomain];

// A route owns only the queue and dependencies it displays. Detail/settings pages fetch their own data.
export type LiveOrdersPage = "open" | "in-progress" | "completed" | "transfer-orders";

export function liveOrderDomains(page?: LiveOrdersPage, facilityId?: string, facilityIds: string[] = [], productStoreId?: string): ActiveDomain[] {
  if(!page || !facilityId) {return [];}
  const poll = (name: string, args?: Record<string, unknown>): ActiveDomain => ({ name, intervalMs: LIVE_ORDERS_INTERVAL_MS, ...(args ? { args } : {}) });
  if(page === "transfer-orders") {return [poll(TRANSFER_ORDERS_DOMAIN, { facilityId })];}
  if(page === "open") {
    // Items and products for the current facility first, followed by the rest of the open queue.
    return [
      poll(OPEN_ORDERS_DOMAIN, { facilityIds }),
      poll(ORDER_ITEMS_DOMAIN, { facilityId, only: true }),
      poll(PRODUCTS_DOMAIN, { facilityId, source: "orders" }),
      poll(ORDER_ITEMS_DOMAIN, { facilityId }),
      poll(PRODUCTS_DOMAIN, { source: "orders" }),
      { name: PICKERS_DOMAIN, intervalMs: PICKERS_INTERVAL_MS }
    ];
  }

  return [
    poll(SHIPMENTS_DOMAIN, { facilityId, productStoreId, stage: page }),
    ...(page === "in-progress" ? [poll(PICKLISTS_DOMAIN, { facilityId, productStoreId })] : []),
    poll(PRODUCTS_DOMAIN, { facilityId, source: "shipments", stage: page })
  ];
}
