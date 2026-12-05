// Read from Solr, the one source that returns card data, identifiers, features and tags in one record.

import { workerPost } from "@common/core/workerRemoteApi";
import type { BaseDB } from "@common/db/storage/baseDb";
import { canonicalKey, projectRows } from "@common/db/storage/projection";
import { defineSyncDomain } from "@common/db/sync/defineSyncDomain";
import type { DbKey, DbRow, SyncContext } from "@common/db/types";
import { fulfillmentDb, getFulfillmentDb } from "../fulfillmentDb";
import { chunk } from "./rowSync";

export const PRODUCTS_DOMAIN = "products";
// Where the worker announces a facility whose own items and products pass finished, so the Open page knows its fill is done.
export const LIVE_ORDERS_CHANNEL = "fulfillment-live-orders";

const PRODUCT_TTL_MS = 30 * 60 * 1000;
const PRODUCT_BATCH_SIZE = 50;
const UNIONED_FIELDS = ["tags"];

// So a product Solr doesn't return isn't re-queried every tick.
const lastQueriedAt = new Map<string, number>();

let liveOrdersChannel: BroadcastChannel | null = null;
function announceFacilitySynced(facilityId: string): void {
  if(typeof BroadcastChannel === "undefined") {return;}
  liveOrdersChannel ??= new BroadcastChannel(LIVE_ORDERS_CHANNEL);
  liveOrdersChannel.postMessage({ type: "facility-synced", facilityId, at: Date.now() });
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);

// Solr can hold several records for one product, for example a stale copy beside a fresh one. Keep the
// fullest, fill its gaps from the others and union the tags, so a thin copy can't hide the full one.
export function mergeProductDocs(docs: any[]): any[] {
  const byId = new Map<string, any[]>();
  for(const doc of docs) {
    const productId = doc?.productId;
    if(!productId) {continue;}
    const copies = byId.get(productId) ?? [];
    copies.push(doc);
    byId.set(productId, copies);
  }

  return [...byId.values()].map((copies) => {
    const filled = (doc: any) => Object.values(doc).filter((value) => !isEmpty(value)).length;
    const [primary, ...others] = [...copies].sort((a, b) => filled(b) - filled(a));
    const merged = { ...primary };
    for(const other of others) {
      for(const [field, value] of Object.entries(other)) {
        if(isEmpty(merged[field])) {merged[field] = value;}
      }
    }
    for(const field of UNIONED_FIELDS) {
      const values = copies.flatMap((doc) => (Array.isArray(doc[field]) ? doc[field] : []));
      if(values.length) {merged[field] = [...new Set(values)];}
    }

    return merged;
  });
}

const quoted = (value: string) => `"${value.replace(/(["\\])/g, "\\$1")}"`;

function productQuery(productIds: string[]) {
  return {
    // Twice the batch, so duplicate records can't push a product out of the page.
    params: { rows: productIds.length * 2, start: 0 },
    query: "*:*",
    filter: `docType: PRODUCT AND productId: (${productIds.map(quoted).join(" OR ")})`
  };
}

async function syncProducts(db: BaseDB, ctx: SyncContext, productIds: string[]): Promise<number> {
  if(!productIds.length) {return 0;}
  const now = Date.now();
  const stored = await db.table<DbRow, string>("products").bulkGet(productIds);
  const due = productIds.filter((productId, index) => {
    const row = stored[index];
    const isFresh = row && now - (Number(row.syncedAt) || 0) < PRODUCT_TTL_MS;
    const askedRecently = now - (lastQueriedAt.get(productId) ?? 0) < PRODUCT_TTL_MS;

    return !isFresh && !askedRecently;
  });

  let written = 0;
  for(const batch of chunk(due, PRODUCT_BATCH_SIZE)) {
    const response = await workerPost(ctx, "admin/search/query", productQuery(batch));
    batch.forEach((productId) => lastQueriedAt.set(productId, now));
    const docs = response?.response?.response?.docs ?? response?.response?.docs ?? [];
    const rows = projectRows(mergeProductDocs(docs), fulfillmentDb.entities.products, Date.now());
    if(rows.length) {await db.table("products").bulkPut(rows);}
    written += rows.length;
  }

  return written;
}

export const productsDomain = defineSyncDomain({
  name: PRODUCTS_DOMAIN,
  label: "Products",
  syncClass: "A",
  table: "products",

  // Only products referenced by the active page's source and shipment stage.
  async sync(ctx: SyncContext, args: { facilityId?: string; source?: "orders" | "shipments"; stage?: string } = {}) {
    const db = getFulfillmentDb(ctx.omsInstance);
    const referenced = new Set<string>();
    if(args.source !== "shipments") {
      const shipGroups = args.facilityId
        ? new Set((await db.table<DbRow, DbKey>("orders").where("facilityId").equals(args.facilityId).primaryKeys()).map(canonicalKey))
        : undefined;
      await db.table<DbRow, DbKey>("orderItems").each((item) => {
        if(item.productId && (!shipGroups || shipGroups.has(canonicalKey([String(item.orderId), String(item.shipGroupSeqId)])))) {referenced.add(String(item.productId));}
      });
    }
    if(args.source !== "orders") {
      const shipments = args.facilityId
        ? await db.table<DbRow, DbKey>("shipments").where("facilityId").equals(args.facilityId).toArray()
        : await db.table<DbRow, DbKey>("shipments").toArray();
      for(const row of shipments) {
        if(args.stage && row.stage !== args.stage) {continue;}
        for(const item of (row.shipment as any)?.items ?? []) {
          if(item?.productId) {referenced.add(String(item.productId));}
        }
      }
    }
    const written = await syncProducts(db, ctx, [...referenced]);
    if(args.facilityId && !ctx.signal?.aborted) {announceFacilitySynced(args.facilityId);}

    return written;
  }
});
