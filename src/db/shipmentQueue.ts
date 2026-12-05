// Shared by the worker and main thread; no Vue or store dependencies.
export interface ShipmentQueueScope {
  facilityId?: string;
  productStoreId?: string;
  stage?: string;
}

export const shipmentQueueKey = (scope: ShipmentQueueScope): string =>
  JSON.stringify([scope.facilityId ?? "", scope.productStoreId ?? "", scope.stage ?? ""]);
