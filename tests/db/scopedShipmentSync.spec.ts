import type { SyncContext } from "@common/db/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as any[], pageAll: vi.fn(), post: vi.fn(), db: {} as any }));
vi.mock("@common/core/workerRemoteApi", () => ({ pageAll: state.pageAll }));
vi.mock("@/db/fulfillmentDb", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/db/fulfillmentDb")>(),
  getFulfillmentDb: () => state.db
}));
import { shipmentsDomain } from "@/db/domains/shipmentsDomain";

const ctx = { omsInstance: "test", maargUrl: "https://test/", token: "token", now: 0 } as SyncContext;

beforeEach(() => {
  state.post.mockReset();
  vi.stubGlobal("self", { postMessage: state.post });
  state.pageAll.mockReset().mockResolvedValue([]);
  state.rows = [
    { shipmentId: "approved", stage: "in-progress", facilityId: "F1" },
    { shipmentId: "packed", stage: "completed", facilityId: "F1" },
    { shipmentId: "elsewhere", stage: "completed", facilityId: "F2" }
  ];
  state.db = {
    transaction: (_mode: string, _tables: string[], run: () => Promise<any>) => run(),
    table: () => ({
      where: (field: string) => ({ equals: (value: string) => ({ toArray: () => Promise.resolve(state.rows.filter((row) => row[field] === value)) }) }),
      bulkDelete: (keys: string[]) => { state.rows = state.rows.filter((row) => !keys.includes(row.shipmentId)); },
      bulkPut: (rows: any[]) => { state.rows = [...state.rows.filter((row) => !rows.some((next) => next.shipmentId === row.shipmentId)), ...rows]; }
    })
  };
});

afterEach(() => vi.unstubAllGlobals());

describe("stage-scoped shipment polling", () => {
  it.each([["in-progress", "SHIPMENT_APPROVED", "packed"], ["completed", "SHIPMENT_PACKED", "approved"]])("fetches only %s and preserves the other stage and facility", async (stage, statusId, preservedId) => {
    await shipmentsDomain.sync(ctx, { facilityId: "F1", productStoreId: "S1", stage });
    expect(state.post).toHaveBeenCalledWith({ type: "shipment-queue-settled", facilityId: "F1", productStoreId: "S1", stage });
    expect(state.pageAll).toHaveBeenCalledTimes(1);
    expect(state.pageAll.mock.lastCall?.[0]).toMatchObject({ params: { originFacilityId: "F1", productStoreId: "S1", statusId } });
    expect(state.rows.map((row) => row.shipmentId).sort()).toEqual(["elsewhere", preservedId].sort());
  });

  it("moves a shipment into the newly requested stage without pruning unrelated rows", async () => {
    state.pageAll.mockResolvedValue([{ shipmentId: "approved", originFacilityId: "F1", statusId: "SHIPMENT_PACKED" }]);
    await shipmentsDomain.sync(ctx, { facilityId: "F1", stage: "completed" });
    expect(state.rows.find((row) => row.shipmentId === "approved").stage).toBe("completed");
    expect(state.rows.find((row) => row.shipmentId === "packed")).toBeUndefined();
    expect(state.rows.find((row) => row.shipmentId === "elsewhere")).toBeDefined();
  });

  it("does not prune cached rows when the request fails", async () => {
    state.pageAll.mockRejectedValue(new Error("network"));
    await expect(shipmentsDomain.sync(ctx, { facilityId: "F1", stage: "completed" })).rejects.toThrow("network");
    expect(state.rows).toHaveLength(3);
    expect(state.post).toHaveBeenCalledWith({ type: "shipment-queue-settled", facilityId: "F1", stage: "completed" });
  });

  it("does not announce completion until the scoped database write finishes", async () => {
    let finish!: (written: number) => void;
    state.db.transaction = vi.fn(() => new Promise<number>((resolve) => { finish = resolve; }));
    const pending = shipmentsDomain.sync(ctx, { facilityId: "F1", stage: "completed" });
    await vi.waitFor(() => expect(state.db.transaction).toHaveBeenCalled());
    expect(state.post).not.toHaveBeenCalled();
    finish(0);
    await pending;
    expect(state.post).toHaveBeenCalledWith({ type: "shipment-queue-settled", facilityId: "F1", stage: "completed" });
  });

  it("reports a scoped database failure while preserving the original error", async () => {
    const failure = new Error("write failed");
    state.db.transaction = () => Promise.reject(failure);
    await expect(shipmentsDomain.sync(ctx, { facilityId: "F1", stage: "completed" })).rejects.toBe(failure);
    expect(state.post).toHaveBeenCalledWith({ type: "shipment-queue-settled", facilityId: "F1", stage: "completed" });
  });

  it("makes no requests without a facility or with an unknown stage", async () => {
    await shipmentsDomain.sync(ctx, { stage: "completed" });
    await shipmentsDomain.sync(ctx, { facilityId: "F1", stage: "unknown" });
    expect(state.pageAll).not.toHaveBeenCalled();
    expect(state.post).not.toHaveBeenCalled();
  });
});
