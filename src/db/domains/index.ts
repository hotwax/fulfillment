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

export type LivePage = "open" | "inProgress" | "completed" | "transferOrders";

export interface LivePageScope {
  facilityId?: string;
  // The user's facilities. The open orders pass reads them from its args, since the worker can't read the store.
  facilityIds?: string[];
  productStoreId?: string;
}

const live = (name: string, args?: Record<string, unknown>): ActiveDomain => ({ name, intervalMs: LIVE_ORDERS_INTERVAL_MS, ...(args ? { args } : {}) });
// The Assign Pickers modal opens from the order lists, so they all keep the pickers. Same key everywhere, so moving
// between those pages and an open order's detail keeps its clock rather than reading the staff again.
const pickers: ActiveDomain = { name: PICKERS_DOMAIN, intervalMs: PICKERS_INTERVAL_MS };

// The domains each page polls while it is on screen, in tick order: items follow orders, products follow items and shipments.
const PAGE_DOMAINS: Record<LivePage, (facilityId: string, facilityIds: string[], productStoreId?: string) => ActiveDomain[]> = {
  // The facility on screen gets its items and products first, so its cards are complete before the rest of the queue's.
  open: (facilityId, facilityIds) => [
    live(OPEN_ORDERS_DOMAIN, { facilityIds }),
    live(ORDER_ITEMS_DOMAIN, { facilityId, only: true }),
    live(PRODUCTS_DOMAIN, { facilityId }),
    live(ORDER_ITEMS_DOMAIN, { facilityId }),
    live(PRODUCTS_DOMAIN),
    pickers
  ],
  inProgress: (facilityId, _facilityIds, productStoreId) => [live(SHIPMENTS_DOMAIN, { facilityId, productStoreId }), live(PICKLISTS_DOMAIN, { facilityId, productStoreId }), live(PRODUCTS_DOMAIN, { facilityId }), pickers],
  completed: (facilityId, _facilityIds, productStoreId) => [live(SHIPMENTS_DOMAIN, { facilityId, productStoreId }), live(PRODUCTS_DOMAIN, { facilityId }), pickers],
  transferOrders: (facilityId) => [live(TRANSFER_ORDERS_DOMAIN, { facilityId })]
};

// An open order's detail page opens the Assign Pickers modal too, and can be the first page of a session (a link
// opened directly), so it fills the pickers itself.
export function orderDetailDomains(category?: string): ActiveDomain[] {
  return category === "open" ? [pickers] : [];
}

// Nothing until the facility is known: an unscoped pass would cache rows that belong to no page.
export function livePageDomains(page: LivePage, { facilityId, facilityIds = [], productStoreId }: LivePageScope): ActiveDomain[] {
  return facilityId ? PAGE_DOMAINS[page](facilityId, facilityIds, productStoreId) : [];
}
