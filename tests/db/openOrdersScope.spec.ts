import type { SyncContext } from "@common/db/types";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as any[], pageAll: vi.fn(), db: {} as any, deletedItems: [] as any[] }));
vi.mock("@common/core/workerRemoteApi", () => ({ pageAll: state.pageAll }));
vi.mock("@/db/fulfillmentDb", async (importOriginal) => ({ ...await importOriginal<typeof import("@/db/fulfillmentDb")>(), getFulfillmentDb: () => state.db }));
import { openOrdersDomain } from "@/db/domains/openOrdersDomain";

const key = (row: any) => JSON.stringify([row.orderId, row.shipGroupSeqId]);
const row = (orderId: string, facilityId: string) => ({ orderId, shipGroupSeqId: "01", facilityId, stage: "open" });
const ctx = { omsInstance: "test", maargUrl: "https://test/", token: "test", now: 0 } as SyncContext;

beforeEach(() => {
  state.rows = [row("old", "F1"), row("cached", "F2")];
  state.deletedItems = [];
  state.pageAll.mockReset();
  state.db = {
    transaction: (_mode: string, _tables: string[], run: () => Promise<any>) => run(),
    table: () => ({
      where: () => ({ equals: () => ({ toArray: () => Promise.resolve(state.rows) }), anyOf: (keys: any[]) => ({ delete: () => {
        state.deletedItems.push(...keys);

        return Promise.resolve();
      } }) }),
      bulkDelete: (keys: any[]) => {
        state.rows = state.rows.filter((row) => !keys.some((item) => JSON.stringify(item) === key(row)));

        return Promise.resolve();
      },
      bulkPut: (rows: any[]) => {
        state.rows = [...state.rows.filter((row) => !rows.some((item) => key(item) === key(row))), ...rows];

        return Promise.resolve();
      }
    })
  };
});

it("replaces only the selected facility and preserves other facilities' cached orders and items", async () => {
  state.pageAll.mockImplementation(({ params }) => Promise.resolve(params.isPriority ? [row("priority", "F1")] : [row("new", "F1"), row("unrelated", "F3")]));
  await openOrdersDomain.sync(ctx, { facilityIds: ["F1"] });
  expect(state.pageAll).toHaveBeenCalledTimes(2);
  for(const [options] of state.pageAll.mock.calls) { expect(options.params.facilityId).toBe("F1"); }
  expect(state.rows.map((row) => row.orderId).sort()).toEqual(["cached", "new", "priority"]);
  expect(state.deletedItems).toEqual([["old", "01"]]);
});

it("does not prune any facility if a paginated snapshot is cancelled or fails", async () => {
  state.pageAll.mockRejectedValue(new DOMException("cancelled", "AbortError"));
  await expect(openOrdersDomain.sync(ctx, { facilityIds: ["F1"] })).rejects.toThrow("cancelled");
  expect(state.rows.map((row) => row.orderId)).toEqual(["old", "cached"]);
  expect(state.deletedItems).toEqual([]);
});
