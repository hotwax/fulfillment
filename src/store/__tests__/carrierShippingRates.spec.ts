import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickShipmentMethodTypeId } from "@/utils/shippingRates";

const apiMock = vi.hoisted(() => vi.fn());

vi.mock("@common", () => ({
  api: apiMock,
  commonUtil: { hasError: () => false, showToast: vi.fn(), getErrorMessage: (err: any) => err?.message },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  translate: (key: string) => key
}));
vi.mock("@/store/productStore", () => ({ useProductStore: () => ({}) }));

const ground = [{ carrierPartyId: "FEDEX", carrierServiceCode: "FEDEX_GROUND", shippingEstimateAmount: "20" }];
const air = [{ carrierPartyId: "FEDEX", carrierServiceCode: "FEDEX_2_DAY", shippingEstimateAmount: "37" }];
const response = (shippingRates: any[], rateError?: string) => ({ data: { shippingRates, rateError } });

// A request the test answers when it wants to.
const deferred = () => {
  let resolve!: (value: any) => void;
  let reject!: (reason: any) => void;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });

  return { promise, resolve, reject };
};

// The cache lives in the module, so every test uses its own shipment.
async function createStore() {
  const { useCarrierStore } = await import("@/store/carrier");

  return useCarrierStore();
}

// What a later visit of the page finds without asking the carriers.
async function cachedRates(shipmentId: string) {
  setActivePinia(createPinia());
  apiMock.mockReset();
  apiMock.mockResolvedValue(response([]));
  const stream = await (await createStore()).streamShippingRates(shipmentId);

  return apiMock.mock.calls.length ? null : stream.rates;
}

beforeEach(() => {
  apiMock.mockReset();
  setActivePinia(createPinia());
});

describe("streamShippingRates", () => {
  it.each([
    ["the request fails", () => apiMock.mockRejectedValueOnce(new Error("Carrier unavailable"))],
    ["the carrier returns only an error", () => apiMock.mockResolvedValueOnce(response([], "Carrier unavailable"))]
  ])("keeps the rates and shows the error when %s on a refresh", async (_case, failNext) => {
    const shipmentId = `KEEP-${_case}`;
    const store = await createStore();
    apiMock.mockResolvedValueOnce(response(ground));
    await store.streamShippingRates(shipmentId);

    failNext();
    const stream = await store.streamShippingRates(shipmentId, { forceRefresh: true });

    expect(stream).toMatchObject({ status: "done", rates: ground, error: "Carrier unavailable" });
  });

  it.each([
    ["answers", (request: ReturnType<typeof deferred>) => request.resolve(response(ground))],
    ["fails", (request: ReturnType<typeof deferred>) => request.reject(new Error("late"))]
  ])("keeps the newer cache entry when an older request %s last", async (_case, settle) => {
    const shipmentId = `RACE-${_case}`;
    const store = await createStore();
    const older = deferred();
    apiMock.mockReturnValueOnce(older.promise).mockResolvedValueOnce(response(air));

    const olderRun = store.streamShippingRates(shipmentId, { forceRefresh: true });
    await store.streamShippingRates(shipmentId, { forceRefresh: true });
    settle(older);
    await olderRun;

    expect(store.rateStreams[shipmentId]).toMatchObject({ status: "done", rates: air, error: "" });
    expect(await cachedRates(shipmentId)).toEqual(air);
  });

  it("shows a partial list with its error and does not cache it", async () => {
    const store = await createStore();
    apiMock.mockResolvedValueOnce(response(ground));
    await store.streamShippingRates("PARTIAL");
    apiMock.mockResolvedValueOnce(response(air, "UPS unavailable"));

    const stream = await store.streamShippingRates("PARTIAL", { forceRefresh: true });

    expect(stream).toMatchObject({ rates: air, error: "UPS unavailable" });
    expect(await cachedRates("PARTIAL")).toBeNull();
  });
});

describe("pickShipmentMethodTypeId", () => {
  const methods = [
    { shipmentMethodTypeId: "FDX_GROUND", carrierServiceCode: "FEDEX_GROUND" },
    { shipmentMethodTypeId: "STANDARD", carrierServiceCode: "FEDEX_GROUND" },
    { shipmentMethodTypeId: "SECOND_DAY", carrierServiceCode: "FEDEX_2_DAY" }
  ];

  it("uses the method mapped to the service", () => {
    expect(pickShipmentMethodTypeId(methods, "FEDEX_2_DAY", "STANDARD")).toBe("SECOND_DAY");
  });

  it("prefers the shipment's own method when it shares the code, else the first", () => {
    expect(pickShipmentMethodTypeId(methods, "FEDEX_GROUND", "STANDARD")).toBe("STANDARD");
    expect(pickShipmentMethodTypeId(methods, "FEDEX_GROUND", "NEXT_DAY")).toBe("FDX_GROUND");
  });

  it("keeps the shipment's method when nothing matches", () => {
    expect(pickShipmentMethodTypeId(methods, "PRIORITY_OVERNIGHT", "STANDARD")).toBe("STANDARD");
    expect(pickShipmentMethodTypeId([], "FEDEX_2_DAY", "STANDARD")).toBe("STANDARD");
  });
});
