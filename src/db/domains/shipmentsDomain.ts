// The facility's in progress and packed shipments. The shipments API has no updated-since filter, so each pass re-reads both
// stages when no stage is supplied; page polling reads and prunes only the visible stage.

import { pageAll } from "@common/core/workerRemoteApi";
import type { BaseDB } from "@common/db/storage/baseDb";
import { diffStaleKeys, entityKeyOf, isUnkeyableFetch, projectRows } from "@common/db/storage/projection";
import { defineSyncDomain } from "@common/db/sync/defineSyncDomain";
import type { DbKey, DbRow, SyncContext } from "@common/db/types";
import { SHIPMENT_STAGE, fulfillmentDb, getFulfillmentDb } from "../fulfillmentDb";
import type { ShipmentQueueScope } from "../shipmentQueue";
import { changedRows } from "./rowSync";

export const SHIPMENTS_DOMAIN = "shipments";

const shipmentEntity = fulfillmentDb.entities.shipments;
const SHIPMENT_BATCH_SIZE = 100;

// What each stage asks the API for: approved shipments of approved orders, and packed shipments.
const STAGE_FILTERS: Record<string, Record<string, unknown>> = {
  [SHIPMENT_STAGE.IN_PROGRESS]: { statusId: "SHIPMENT_APPROVED", orderStatusId: "ORDER_APPROVED" },
  [SHIPMENT_STAGE.COMPLETED]: { statusId: "SHIPMENT_PACKED" }
};

function fetchStage(ctx: SyncContext, args: ShipmentQueueScope, stage: string): Promise<any[]> {
  return pageAll({
    ctx,
    url: "poorti/shipments",
    collectionKey: "shipments",
    params: {
      shipmentTypeId: "SALES_SHIPMENT",
      orderBy: "orderDate",
      originFacilityId: args.facilityId,
      ...(args.productStoreId ? { productStoreId: args.productStoreId } : {}),
      ...STAGE_FILTERS[stage]
    },
    batchSize: SHIPMENT_BATCH_SIZE,
    // A short read would prune shipments that are still there, so a truncated walk fails the pass instead.
    requireComplete: true,
    keyOf: (record) => record?.shipmentId,
    label: `${SHIPMENTS_DOMAIN}:${stage}`
  });
}

export function toShipmentRaw(shipment: any, stage: string, facilityId: string) {
  return {
    shipmentId: shipment.shipmentId,
    orderId: shipment.orderId,
    stage,
    facilityId: shipment.originFacilityId || facilityId,
    picklistId: shipment.picklistId,
    statusId: shipment.statusId,
    productStoreId: shipment.productStoreId,
    orderDate: shipment.orderDate,
    shipment
  };
}

function replaceFacilityRows(db: BaseDB, facilityId: string, rawRows: any[], stage?: string): Promise<number> {
  if(isUnkeyableFetch(rawRows, shipmentEntity)) {
    console.warn(`[db] ${SHIPMENTS_DOMAIN}: fetched ${rawRows.length} shipments but none could be keyed. Leaving the table unchanged.`);

    return Promise.resolve(0);
  }
  const fresh = projectRows(rawRows, shipmentEntity, Date.now());
  const keyOf = (row: DbRow) => entityKeyOf(row, shipmentEntity) as DbKey;

  return db.transaction("rw", ["shipments"], async () => {
    const existing = await db.table<DbRow, DbKey>("shipments").where("facilityId").equals(facilityId).toArray();

    const staleKeys = diffStaleKeys(existing.filter((row) => !stage || row.stage === stage).map(keyOf), fresh.map(keyOf));
    if(staleKeys.length) {await db.table("shipments").bulkDelete(staleKeys);}

    const changed = changedRows(fresh, existing, shipmentEntity);
    if(changed.length) {await db.table("shipments").bulkPut(changed);}

    return changed.length;
  });
}

export const shipmentsDomain = defineSyncDomain({
  name: SHIPMENTS_DOMAIN,
  label: "Shipments",
  syncClass: "A",
  table: "shipments",

  async sync(ctx: SyncContext, args: ShipmentQueueScope = {}) {
    // Without a facility there is nothing to scope the prune by, so leave the table alone.
    if(!args.facilityId) {return 0;}
    const stages = args.stage ? [args.stage] : Object.keys(STAGE_FILTERS);
    if(stages.some((stage) => !STAGE_FILTERS[stage])) {return 0;}
    try {
      const db = getFulfillmentDb(ctx.omsInstance);
      const facilityId = args.facilityId;
      const rows = (await Promise.all(stages.map(async (stage) =>
        (await fetchStage(ctx, args, stage)).map((shipment) => toShipmentRaw(shipment, stage, facilityId))))).flat();

      return await replaceFacilityRows(db, facilityId, rows, args.stage);
    } finally {
      // A domain-level timestamp cannot identify which facility/stage succeeded or failed.
      // Report settlement only after the scoped request and its database writes have finished.
      if(!ctx.signal?.aborted && typeof self !== "undefined") {self.postMessage({ type: "shipment-queue-settled", ...args });}
    }
  }
});
