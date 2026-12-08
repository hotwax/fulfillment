import { commonUtil, logger } from "@common";
import { setupAppDbSync } from "@common/db";
import { reactive } from "vue";
import { LIVE_ORDERS_CHANNEL, OPEN_ORDERS_DOMAIN, ORDER_ITEMS_DOMAIN, SHIPMENTS_DOMAIN } from "./domains";
import { fulfillmentDb, orderKeyOf } from "./fulfillmentDb";
import fulfillmentSyncWorkerUrl from "./fulfillmentSync.worker.ts?worker&url";

export const liveOrdersStatus = reactive({
  running: false,
  // The last open orders sync whose items are in too.
  lastSyncAt: 0,
  // This session's first open orders sync.
  firstSyncAt: 0,
  // When each facility's own items and products pass last finished.
  facilitySyncedAt: {} as Record<string, number>,
  // Orders a picklist just took, hidden until the confirming open orders pass has pruned them.
  hiddenOrderKeys: new Set<string>(),
  // Shipments just packed or rejected, hidden until the confirming shipments pass has pruned them.
  hiddenShipmentIds: new Set<string>()
});

let activeOms = "";
let starting: Promise<void> | null = null;
let openOrdersSyncedAt = 0;

// The instance the sync started for, so logout clears the database it filled.
fulfillmentDb.setOmsInstanceResolver(() => activeOms || commonUtil.getOMSInstanceName());

const appDbSync = setupAppDbSync({
  db: fulfillmentDb,
  getWorkerUrl: () => new URL(fulfillmentSyncWorkerUrl, import.meta.url),
  onStatus: (status) => {
    // Open was left: the next visit waits for its own first pass again.
    if(status.type === "activations-reset" && status.domains?.includes(OPEN_ORDERS_DOMAIN)) {liveOrdersStatus.firstSyncAt = 0;}
    // A pass for a page that has since left, or a refresh of a domain no page holds, says nothing about the page on screen.
    if(status.type !== "sync-end" || status.current === false) {return;}
    // The worker's clock, as the facility announcements use.
    if(status.domain === OPEN_ORDERS_DOMAIN) {
      openOrdersSyncedAt = Number(status.at) || Date.now();
      liveOrdersStatus.firstSyncAt ||= openOrdersSyncedAt;
    }
    if(status.domain === ORDER_ITEMS_DOMAIN) {liveOrdersStatus.lastSyncAt = openOrdersSyncedAt;}
  }
});

// Each order page activates the domains it shows while it is on screen, and deactivates them when it leaves.
export const { activateSyncDomains, deactivateSyncDomains, createSyncDomainOwner, syncNow } = appDbSync;

if(typeof BroadcastChannel !== "undefined") {
  new BroadcastChannel(LIVE_ORDERS_CHANNEL).addEventListener("message", ({ data }) => {
    if(data?.type === "facility-synced" && liveOrdersStatus.running) {liveOrdersStatus.facilitySyncedAt[data.facilityId] = data.at;}
  });
}

async function start(): Promise<void> {
  activeOms = commonUtil.getOMSInstanceName();
  await appDbSync.startAppDbSync();
  if(!appDbSync.syncService()) {throw new Error(appDbSync.bootstrapState.errors.__start || "The sync worker did not start");}
}

// Starts the worker once per login. It polls nothing until a page activates its domains.
export async function startLiveOrdersSync(): Promise<void> {
  if(starting) {return starting;}

  liveOrdersStatus.running = true;
  starting = start().catch((error) => {
    logger.error("Failed to start the live order sync", error);
    liveOrdersStatus.running = false;
  });
  await starting;
}

// A forced pass of the named domains, with the args the page on screen activated them with. A domain no page holds runs
// without its scope, which the scoped domains answer with nothing.
export async function refreshLiveOrders(domainNames: string[]): Promise<void> {
  if(!liveOrdersStatus.running) {return;}
  try {
    for(const name of domainNames) {await appDbSync.resyncDomain(name);}
    // The open orders pass has pruned what a picklist took, so the local hiding is no longer needed.
    if(domainNames.includes(OPEN_ORDERS_DOMAIN)) {liveOrdersStatus.hiddenOrderKeys.clear();}
    if(domainNames.includes(SHIPMENTS_DOMAIN)) {liveOrdersStatus.hiddenShipmentIds.clear();}
  } catch (error) {
    logger.error("Failed to refresh live orders", error);
  }
}

// Ahead of the confirming resync. Only a sync domain writes the tables, so the orders are hidden in memory.
export function removeOpenOrdersLocally(items: Array<{ orderId: string; shipGroupSeqId: string }>): void {
  if(!items.length || !liveOrdersStatus.running) {return;}
  items.forEach((item) => {
    const key = orderKeyOf(item.orderId, item.shipGroupSeqId);
    if(key) {liveOrdersStatus.hiddenOrderKeys.add(key);}
  });
}

// Ahead of the confirming resync, as for open orders.
export function hideShipmentsLocally(shipmentIds: string[]): void {
  if(!shipmentIds.length || !liveOrdersStatus.running) {return;}
  shipmentIds.forEach((shipmentId) => liveOrdersStatus.hiddenShipmentIds.add(String(shipmentId)));
}

export async function stopLiveOrdersSync(): Promise<void> {
  liveOrdersStatus.running = false;
  liveOrdersStatus.lastSyncAt = 0;
  liveOrdersStatus.firstSyncAt = 0;
  liveOrdersStatus.facilitySyncedAt = {};
  liveOrdersStatus.hiddenOrderKeys.clear();
  liveOrdersStatus.hiddenShipmentIds.clear();
  openOrdersSyncedAt = 0;
  starting = null;
  // Logout leaves no page to activate the next login's polling: a page whose leave hook never ran (a tab in the
  // background, say) would otherwise have its last activation replayed for the next user when the worker starts.
  await appDbSync.deactivateSyncDomains().catch((error) => logger.error("Failed to clear the page sync domains", error));
  // Terminates the worker and clears the tables of the instance the sync started for.
  await appDbSync.stopAppDbSync();
  activeOms = "";
}
