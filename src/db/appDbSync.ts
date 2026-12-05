import { commonUtil, logger } from "@common";
import { setupAppDbSync } from "@common/db";
import { activationKey } from "@common/db/sync/syncRegistry";
import { reactive } from "vue";
import { LIVE_ORDERS_CHANNEL, OPEN_ORDERS_DOMAIN, ORDER_ITEMS_DOMAIN, PICKLISTS_DOMAIN, PRODUCTS_DOMAIN, SHIPMENTS_DOMAIN, TRANSFER_ORDERS_DOMAIN, liveOrderDomains } from "./domains";
import type { LiveOrdersPage } from "./domains";
import { fulfillmentDb, orderKeyOf } from "./fulfillmentDb";
import fulfillmentSyncWorkerUrl from "./fulfillmentSync.worker.ts?worker&url";
import { shipmentQueueKey } from "./shipmentQueue";

export const liveOrdersStatus = reactive({
  running: false,
  shipmentQueuesSettled: {} as Record<string, boolean>,
  // The last open orders sync whose items are in too.
  lastSyncAt: 0,
  // This session's first open orders sync.
  firstSyncAt: 0,
  ordersSyncedAtByFacility: {} as Record<string, number>,
  itemsSyncedAtByFacility: {} as Record<string, number>,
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
let pageOwner: string | undefined;
// The owner actually registered with the worker can differ while a page has no facility yet.
let registeredOwner: string | undefined;
let focusedPage: LiveOrdersPage | undefined;
let scopeUpdate: Promise<void> = Promise.resolve();
let sessionGeneration = 0;
let focusedFacilityId: string | undefined;
let focusedProductStoreId: string | undefined;
// The user's facilities, handed to the open orders domain as args: the worker can't read the store.
let masterFacilityIds: string[] = [];

// The instance the sync started for, so logout clears the database it filled.
fulfillmentDb.setOmsInstanceResolver(() => activeOms || commonUtil.getOMSInstanceName());

const appDbSync = setupAppDbSync({
  db: fulfillmentDb,
  getWorkerUrl: () => new URL(fulfillmentSyncWorkerUrl, import.meta.url),
  onStatus: (status) => {
    if(status.type === "shipment-queue-settled") {
      const key = shipmentQueueKey(status);
      if(liveOrdersStatus.running && (focusedPage === "in-progress" || focusedPage === "completed") && key === shipmentQueueKey({ facilityId: focusedFacilityId, productStoreId: focusedProductStoreId, stage: focusedPage })) {
        liveOrdersStatus.shipmentQueuesSettled[key] = true;
      }

      return;
    }
    if(status.type !== "sync-end" || status.current === false) {return;}
    if(status.key && !activeDomains().some((domain) => activationKey(domain) === status.key)) {return;}
    // The worker's clock, as the facility announcements use.
    if(status.domain === OPEN_ORDERS_DOMAIN) {
      openOrdersSyncedAt = Number(status.at) || Date.now();
      liveOrdersStatus.firstSyncAt ||= openOrdersSyncedAt;
      if(focusedFacilityId) {liveOrdersStatus.ordersSyncedAtByFacility[focusedFacilityId] = openOrdersSyncedAt;}
      liveOrdersStatus.hiddenOrderKeys.clear();
    }
    if(status.domain === SHIPMENTS_DOMAIN) {liveOrdersStatus.hiddenShipmentIds.clear();}
    if(status.domain === ORDER_ITEMS_DOMAIN) {
      liveOrdersStatus.lastSyncAt = openOrdersSyncedAt;
      if(focusedFacilityId) {liveOrdersStatus.itemsSyncedAtByFacility[focusedFacilityId] = openOrdersSyncedAt;}
    }
  }
});
export const createLiveOrdersOwner = (label: string): string => appDbSync.createSyncDomainOwner(label);

if(typeof BroadcastChannel !== "undefined") {
  new BroadcastChannel(LIVE_ORDERS_CHANNEL).addEventListener("message", ({ data }) => {
    if(data?.type === "facility-synced" && liveOrdersStatus.running && focusedPage === "open" && data.facilityId === focusedFacilityId) {liveOrdersStatus.facilitySyncedAt[data.facilityId] = data.at;}
  });
}

// Returns whether the set of facilities changed.
function setMasterFacilities(facilities: any[]): boolean {
  // Before facilities load, the store holds `{}`.
  const ids = (Array.isArray(facilities) ? facilities : []).map((facility) => String(facility?.facilityId ?? "")).filter(Boolean).sort();
  if(ids.join(",") === masterFacilityIds.join(",")) {return false;}
  masterFacilityIds = ids;

  return true;
}

function activeDomains() {
  return liveOrderDomains(focusedPage, focusedFacilityId, masterFacilityIds, focusedProductStoreId);
}

// Serialize RPCs and read the latest route at execution time, including navigation during startup.
function updateLiveDomains(): Promise<void> {
  scopeUpdate = scopeUpdate.catch(() => undefined).then(async () => {
    if(!liveOrdersStatus.running || !appDbSync.syncService()) {return;}
    if(!pageOwner) {return;}
    if(registeredOwner && registeredOwner !== pageOwner) {
      await appDbSync.deactivateSyncDomains(registeredOwner);
      registeredOwner = undefined;
    }
    if(!liveOrdersStatus.running) {return;}
    const domains = activeDomains();
    if(domains.length) {
      const owner = pageOwner;
      await appDbSync.activateSyncDomains(domains, owner);
      registeredOwner = owner;
    } else if(registeredOwner) {
      await appDbSync.deactivateSyncDomains(registeredOwner);
      registeredOwner = undefined;
    }
  });

  return scopeUpdate;
}

async function start(facilities: any[], generation: number): Promise<void> {
  activeOms = commonUtil.getOMSInstanceName();
  setMasterFacilities(facilities);
  await appDbSync.startAppDbSync();
  if(generation !== sessionGeneration || !liveOrdersStatus.running) {return;}
  if(!appDbSync.syncService()) {throw new Error(appDbSync.bootstrapState.errors.__start || "The sync worker did not start");}
  // Activating starts newly due jobs immediately; no second forced pass is needed.
  await updateLiveDomains();
}

// Later calls only refresh the facility master list. The facility, when known, gets its items and products first.
export async function startLiveOrdersSync(facilities: any[], facilityId?: string, productStoreId?: string): Promise<void> {
  if(starting) {
    await starting;
    await syncMasterFacilities(facilities);

    return;
  }

  if(facilityId) {focusedFacilityId = facilityId;}
  if(productStoreId) {focusedProductStoreId = productStoreId;}
  liveOrdersStatus.running = true;
  const generation = ++sessionGeneration;
  starting = start(facilities, generation).catch((error) => {
    if(generation !== sessionGeneration) {return;}
    starting = null;
    logger.error("Failed to start the live order sync", error);
    liveOrdersStatus.running = false;
  });
  await starting;
}

// Only the visible Ionic page may update worker scope.
export async function setLiveOrdersPage(owner: string, page: LiveOrdersPage, facilityId?: string, productStoreId?: string): Promise<void> {
  if(owner !== pageOwner || page !== focusedPage || facilityId !== focusedFacilityId || productStoreId !== focusedProductStoreId) {
    // Reset synchronously: the worker's domain-level reset arrives too late to prevent an empty-state flash.
    liveOrdersStatus.shipmentQueuesSettled = {};
  }
  pageOwner = owner;
  focusedPage = page;
  focusedFacilityId = facilityId;
  focusedProductStoreId = productStoreId;
  await updateLiveDomains();
}

export async function clearLiveOrdersPage(owner: string): Promise<void> {
  // Ionic leaves the outgoing page after entering its replacement.
  if(pageOwner !== owner) {return;}
  focusedPage = undefined;
  await updateLiveDomains();
}

export async function syncMasterFacilities(facilities: any[]): Promise<void> {
  if(!starting || !liveOrdersStatus.running) {return;}
  if(!setMasterFacilities(facilities)) {return;}
  await updateLiveDomains();
}

export async function refreshLiveOrders(domainNames: string[] = [OPEN_ORDERS_DOMAIN, SHIPMENTS_DOMAIN, PICKLISTS_DOMAIN, TRANSFER_ORDERS_DOMAIN, ORDER_ITEMS_DOMAIN, PRODUCTS_DOMAIN]): Promise<void> {
  if(!liveOrdersStatus.running) {return;}
  await scopeUpdate;
  const refreshed = new Set<string>();
  try {
    for(const name of domainNames) {
      // Explicit mutation refreshes must not resurrect jobs belonging to a page we left.
      if(!liveOrdersStatus.running || !activeDomains().some((domain) => domain.name === name)) {continue;}
      await appDbSync.resyncDomain(name);
      refreshed.add(name);
    }
    // The open orders pass has pruned what a picklist took, so the local hiding is no longer needed.
    if(refreshed.has(OPEN_ORDERS_DOMAIN)) {liveOrdersStatus.hiddenOrderKeys.clear();}
    if(refreshed.has(SHIPMENTS_DOMAIN)) {liveOrdersStatus.hiddenShipmentIds.clear();}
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
  sessionGeneration += 1;
  liveOrdersStatus.running = false;
  liveOrdersStatus.shipmentQueuesSettled = {};
  liveOrdersStatus.lastSyncAt = 0;
  liveOrdersStatus.firstSyncAt = 0;
  liveOrdersStatus.ordersSyncedAtByFacility = {};
  liveOrdersStatus.itemsSyncedAtByFacility = {};
  liveOrdersStatus.facilitySyncedAt = {};
  liveOrdersStatus.hiddenOrderKeys.clear();
  liveOrdersStatus.hiddenShipmentIds.clear();
  masterFacilityIds = [];
  focusedFacilityId = undefined;
  focusedProductStoreId = undefined;
  openOrdersSyncedAt = 0;
  starting = null;
  await scopeUpdate.catch(() => undefined);
  if(registeredOwner) {await appDbSync.deactivateSyncDomains(registeredOwner).catch((error) => logger.error("Failed to stop the live order sync", error));}
  registeredOwner = undefined;
  // Terminates the worker and clears the tables of the instance the sync started for.
  await appDbSync.stopAppDbSync();
  activeOms = "";
}
