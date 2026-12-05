import { type DbRow, serviceState } from "@common/db";
import { type Ref, computed, markRaw, reactive, watch } from "vue";
import { useCachedLiveEntity } from "@/composables/useCachedLiveEntity";
import { useProductCacheBridge } from "@/composables/useProductCacheBridge";
import { liveOrdersStatus } from "@/db/appDbSync";
import { deviceSettings } from "@/db/deviceSettings";
import { OPEN_ORDERS_DOMAIN } from "@/db/domains";
import { ORDER_STAGE, fulfillmentDb, orderKeyOf } from "@/db/fulfillmentDb";
import { liveOrdersLoad } from "@/utils/liveOrdersLoad";
import { type FilterSelections, OPEN_ORDER_FILTER_DIMENSIONS, filterOpenOrders, openOrderFacets } from "@/utils/openOrderFilters";

interface LiveOpenOrdersOptions {
  facilityId: Ref<string | undefined>;
  productStoreId: Ref<string | undefined>;
  query: Ref<string>;
  selections: Ref<FilterSelections>;
  pickSize: Ref<number>;
}

const orderKeyOfRow = (row: DbRow) => String(orderKeyOf(row.orderId, row.shipGroupSeqId));

function toOrderView(order: any, items: DbRow[]) {
  return markRaw({
    category: "open",
    orderKey: orderKeyOfRow(order),
    orderId: order.orderId,
    orderName: order.orderName,
    orderDate: order.orderDate,
    shipGroupSeqId: order.shipGroupSeqId,
    shipmentMethodTypeId: order.shipmentMethodTypeId,
    customerName: [order.firstName, order.lastName].filter(Boolean).join(" "),
    // Picklist creation reads the ship method from the items.
    items: items.map((item) => ({ ...item, shipmentMethodTypeId: order.shipmentMethodTypeId }))
  });
}

export function useLiveOpenOrders(options: LiveOpenOrdersOptions) {
  // Each read re-subscribes when its options change, and starts empty until its first emit.
  const orders = useCachedLiveEntity<DbRow>(fulfillmentDb.tables.orders, () => {
    const facilityId = options.facilityId.value;

    return facilityId
      ? { scope: { field: "facilityId", value: facilityId }, filter: (row: DbRow) => row.stage === ORDER_STAGE.OPEN }
      : { filter: () => false };
  }, () => `orders:${options.facilityId.value ?? ""}`);
  const orderRows = orders.records;
  const itemRows = useCachedLiveEntity<DbRow>(fulfillmentDb.tables.orderItems, undefined, () => "orderItems").records;
  const productRows = useCachedLiveEntity<DbRow>(fulfillmentDb.tables.products, undefined, () => "products").records;
  const shipmentMethodRows = useCachedLiveEntity<DbRow>(fulfillmentDb.tables.shipmentMethodTypes, undefined, () => "shipmentMethodTypes").records;
  // A failed read counts as loaded, so the page doesn't wait on it for ever.
  const hydrated = computed(() => !!options.facilityId.value && (orders.hydrated.value || !!orders.error.value));

  const productsById = computed(() => new Map(productRows.value.map((row) => [String(row.productId), row as any])));
  const productVersions = computed(() => new Map(productRows.value.map((row) => [String(row.productId), Number(row.syncedAt) || 0])));

  useProductCacheBridge(productRows);

  const itemsByOrderKey = computed(() => {
    const grouped = new Map<string, DbRow[]>();
    for(const row of itemRows.value) {
      const key = orderKeyOfRow(row);
      const items = grouped.get(key) ?? [];
      items.push(row);
      grouped.set(key, items);
    }
    grouped.forEach((items) => items.sort((a, b) => String(a.orderItemSeqId).localeCompare(String(b.orderItemSeqId))));

    return grouped;
  });

  // Reused while unchanged, so a sync that touches one order hands Vue the same objects for every other card.
  let viewCache = new Map<string, { version: string; view: any }>();

  const allOrders = computed(() => {
    const productStoreId = options.productStoreId.value;
    const nextCache = new Map<string, { version: string; view: any }>();
    const views: any[] = [];

    for(const row of orderRows.value) {
      if(productStoreId && row.productStoreId && row.productStoreId !== productStoreId) {continue;}
      const key = orderKeyOfRow(row);
      // A picklist just took it, and the next open orders pass has yet to prune it.
      if(liveOrdersStatus.hiddenOrderKeys.has(key)) {continue;}
      const items = itemsByOrderKey.value.get(key) ?? [];
      // An order joins the view once its items are stored, so a card is never shown half-filled.
      if(!items.length) {continue;}
      const version = [
        row.syncedAt,
        ...items.map((item) => `${item.orderItemSeqId}:${item.syncedAt}:${productVersions.value.get(String(item.productId)) ?? 0}`)
      ].join("|");
      const cached = viewCache.get(key);
      const view = cached && cached.version === version ? cached.view : toOrderView(row, items);
      nextCache.set(key, { version, view });
      views.push(view);
    }

    viewCache = nextCache;

    // Oldest first, as the Open page has always been.
    return views.sort((a, b) => (Number(a.orderDate) || 0) - (Number(b.orderDate) || 0) || a.orderKey.localeCompare(b.orderKey));
  });

  const shipmentMethodLabels = computed(() => new Map(shipmentMethodRows.value.map((row) => [
    String(row.shipmentMethodTypeId),
    String(row.description ?? row.shipmentMethodTypeId)
  ])));

  const dimensions = computed(() => OPEN_ORDER_FILTER_DIMENSIONS.filter((dimension) => deviceSettings.openOrderFilterDimensions.includes(dimension.id)));

  const filterOptions = computed(() => ({
    dimensions: dimensions.value,
    selections: options.selections.value,
    productsById: productsById.value,
    query: options.query.value
  }));

  const filteredOrders = computed(() => filterOpenOrders(allOrders.value, filterOptions.value));
  const facets = computed(() => openOrderFacets(allOrders.value, filterOptions.value));
  const visibleOrders = computed(() => filteredOrders.value.slice(0, Math.max(0, Number(options.pickSize.value) || 0)));

  // How far the facility's fill has come. A sync that never started leaves nothing to wait for.
  const initialLoadState = computed(() => {
    if(!hydrated.value) {return { loaded: false };}
    const productStoreId = options.productStoreId.value;
    const facilityId = options.facilityId.value;
    const firstSyncAt = facilityId ? liveOrdersStatus.ordersSyncedAtByFacility[facilityId] : 0;
    const productIds = new Set(allOrders.value.flatMap((order) => order.items.map((item: any) => String(item.productId))));

    return liveOrdersLoad({
      synced: !!firstSyncAt || !liveOrdersStatus.running || !!serviceState.errors[OPEN_ORDERS_DOMAIN] || !!serviceState.errors.__start,
      facilityPassed: !!facilityId && !!firstSyncAt && (liveOrdersStatus.facilitySyncedAt[facilityId] ?? 0) >= firstSyncAt,
      orders: orderRows.value.filter((row) => !productStoreId || !row.productStoreId || row.productStoreId === productStoreId).length,
      ordersWithItems: allOrders.value.length,
      products: productIds.size,
      productsLoaded: [...productIds].filter((productId) => productsById.value.has(productId)).length
    });
  });

  // Once a queue is usable, later worker passes update it without re-opening the initial progress bar.
  const readyQueues = reactive(new Set<string>());
  const queueKey = computed(() => JSON.stringify([options.facilityId.value, options.productStoreId.value]));
  watch(() => ({ key: queueKey.value, running: liveOrdersStatus.running, hydrated: hydrated.value, cards: allOrders.value.length, loaded: initialLoadState.value.loaded }), (state) => {
    if(!state.running) {
      readyQueues.clear();

      return;
    }
    if(state.hydrated && (state.cards > 0 || state.loaded)) {readyQueues.add(state.key);}
  }, { immediate: true, flush: "sync" });
  const loadState = computed(() => readyQueues.has(queueKey.value) ? { loaded: true, progress: 1 } : initialLoadState.value);

  return { hydrated, allOrders, filteredOrders, visibleOrders, facets, dimensions, shipmentMethodLabels, loadState };
}
