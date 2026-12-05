import type { SyncContext } from "@common/db/types";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: {} as any, post: vi.fn() }));
vi.mock("@common/core/workerRemoteApi", () => ({ workerPost: state.post }));
vi.mock("@/db/fulfillmentDb", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/db/fulfillmentDb")>(), getFulfillmentDb: () => state.db
}));
import { productsDomain } from "@/db/domains/productsDomain";

const ctx = { omsInstance: "test", maargUrl: "https://test/", token: "token", now: 0 } as SyncContext;

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined);
  state.post.mockReset().mockResolvedValue({ response: { docs: [] } });
});

it.each([["orders", undefined, ["ORDER_PRODUCT"]], ["shipments", "in-progress", ["APPROVED_PRODUCT"]], ["shipments", "completed", ["PACKED_PRODUCT"]]] as const)("queries products only for %s %s", async (source, stage, expected) => {
  const orders = [{ orderId: "O1", shipGroupSeqId: "01" }];
  const tables: Record<string, any[]> = {
    orderItems: [{ orderId: "O1", shipGroupSeqId: "01", productId: "ORDER_PRODUCT" }],
    shipments: [
      { stage: "in-progress", shipment: { items: [{ productId: "APPROVED_PRODUCT" }] } },
      { stage: "completed", shipment: { items: [{ productId: "PACKED_PRODUCT" }] } }
    ]
  };
  state.db = { table: (name: string) => ({
    where: () => ({ equals: () => ({ primaryKeys: () => Promise.resolve(orders.map((order) => [order.orderId, order.shipGroupSeqId])), toArray: () => Promise.resolve(tables[name]) }) }),
    each: (visit: (row: any) => void) => Promise.resolve(tables[name].forEach(visit)),
    bulkGet: (ids: string[]) => Promise.resolve(ids.map(() => undefined))
  }) };
  await productsDomain.sync(ctx, { facilityId: "F1", source, stage });
  expect(state.post).toHaveBeenCalledTimes(1);
  expect(state.post.mock.lastCall?.[2].filter).toBe(`docType: PRODUCT AND productId: ("${expected[0]}")`);
});
