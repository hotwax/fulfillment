<template>
  <ion-page :key="pageKey">
    <ViewSizeSelector menu-id="view-size-selector-inprogress" content-id="view-size-selector" :total="filteredOrders.length" :view-size="pageSize" />

    <ion-header :translucent="true">
      <ion-menu-button menu="start" slot="start" />
      <ion-toolbar>
        <ion-menu-button slot="start" />
        <ion-title v-if="!inProgressOrders.total">{{ inProgressOrders.total }} {{ translate('orders') }}</ion-title>
        <ion-title v-else>{{ inProgressOrders.query.viewSize }} {{ translate('of') }} {{ inProgressOrders.total }} {{ translate('orders') }}</ion-title>

        <ion-buttons slot="end">
          <ion-button :disabled="!userStore.hasPermission(Actions.APP_RECYCLE_ORDER) || !inProgressOrders.total || isRejecting" fill="clear" color="danger" @click="recycleInProgressOrders()">
            {{ translate("Reject all") }}
          </ion-button>
          <ion-menu-button menu="view-size-selector-inprogress" :disabled="!inProgressOrders.total">
            <ion-icon :icon="optionsOutline" />
          </ion-menu-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content ref="contentRef" :scroll-events="true" @ionScroll="enableScrolling()" id="view-size-selector">
      <ion-searchbar class="searchbar" :placeholder="translate('Search orders')" v-model="queryString" />
      <ion-radio-group v-if="picklists?.length" v-model="selectedPicklistId" @ionChange="resetPage()">
        <ion-row class="filters">
          <ion-item lines="none">
            <ion-radio label-placement="end" value="">
              <ion-label class="ion-text-wrap">
                {{ translate('All') }}
                <p>{{ translate('picklists', { count: picklists.length }) }}</p>
              </ion-label>
            </ion-radio>
          </ion-item>
          <ion-item lines="none" v-for="picklist in picklists" :key="picklist.id">
            <ion-radio label-placement="end" :value="picklist.id">
              <ion-label class="ion-text-wrap">
                {{ picklist.pickersName }}
                <p>{{ picklist.date }}</p>
              </ion-label>
            </ion-radio>
          </ion-item>
        </ion-row>
      </ion-radio-group>

      <div v-if="inProgressOrders.total">
        <div class="results">
          <ion-button expand="block" class="bulk-action desktop-only" fill="outline" size="large" v-if="!isProductStoreSettingEnabled('FULFILL_FORCE_SCAN')" @click="packOrders()">{{ translate("Pack orders") }}</ion-button>
          <ion-card class="order" v-for="(order, index) in getInProgressOrders()" :key="index" :class="isProductStoreSettingEnabled('FULFILL_FORCE_SCAN') ? 'ion-margin-top' : ''">
            <div class="order-header">
              <div class="order-primary-info">
                <ion-label>
                  <strong>{{ order.customerName }}</strong>
                  <p>{{ translate("Ordered") }} {{ getTime(order.orderDate) }}</p>
                </ion-label>
              </div>

              <div class="order-tags">
                <ion-chip @click.stop="orderActionsPopover(order, $event)" outline>
                  <ion-icon :icon="pricetagOutline" />
                  <ion-label>{{ order.orderName }}</ion-label>
                  <ion-icon :icon="caretDownOutline" />
                </ion-chip>
              </div>

              <div class="order-metadata">
                <ion-label>
                  {{ getShipmentMethodDesc(order.shipmentMethodTypeId) }}
                  <p v-if="order.reservedDatetime">{{ translate("Last brokered") }} {{ getTime(order.reservedDatetime) }}</p>
                </ion-label>
              </div>
            </div>

            <div class="box-type desktop-only" v-if="!order.shipmentPackages">
              <ion-skeleton-text animated />
              <ion-skeleton-text animated />
            </div>
            <div class="box-type desktop-only" v-else-if="order.shipmentPackages">
              <ion-button :disabled="order.items.length <= order.shipmentPackages.length || addingBoxForShipmentIds.includes(order.shipmentId)" @click.stop="addShipmentBox(order)" fill="outline" shape="round" size="small"><ion-icon :icon="addOutline" />{{ translate("Add Box") }}</ion-button>
              <ion-row>
                <ion-chip v-for="shipmentPackage in order.shipmentPackages" :key="shipmentPackage.shipmentId" @click.stop="updateShipmentBoxType(shipmentPackage, order, $event)">
                  {{ `Box ${shipmentPackage?.packageName}` }} {{ `| ${boxTypeDesc(getShipmentPackageType(order, shipmentPackage))}` }}
                  <ion-icon :icon="caretDownOutline" />
                </ion-chip>
              </ion-row>
            </div>

            <div v-for="item in order.items" :key="order.shipmentId + item.shipmentItemSeqId" class="order-item">
              <div class="product-info">
                <ion-item lines="none">
                  <ion-thumbnail slot="start" v-image-preview="getProduct(item.productId)" :key="getProduct(item.productId)?.mainImageUrl">
                    <DxpShopifyImg :src="getProduct(item.productId).mainImageUrl" :key="getProduct(item.productId).mainImageUrl" size="small" />
                  </ion-thumbnail>
                  <ion-label>
                    <p class="overline">{{ commonUtil.getProductIdentificationValue(productIdentificationPref.secondaryId, getProduct(item.productId)) }}</p>
                    <div>
                      {{ commonUtil.getProductIdentificationValue(productIdentificationPref.primaryId, getProduct(item.productId)) ? commonUtil.getProductIdentificationValue(productIdentificationPref.primaryId, getProduct(item.productId)) : item.productName }}
                      <ion-badge color="dark" class="kit-badge" v-if="orderUtil.isKit(item)">{{ translate("Kit") }}</ion-badge>
                    </div>
                    <p>{{ commonUtil.getFeatures(getProduct(item.productId).productFeatures) }}</p>
                    <p v-if="isUnavailableElsewhere(order, item)">
                      <ion-badge color="danger">
                        {{ translate("Not available anywhere else") }}
                      </ion-badge>
                    </p>
                  </ion-label>
                </ion-item>
              </div>

              <div class="desktop-only" v-if="!order.shipmentPackages">
                <ion-item lines="none">
                  <ion-skeleton-text animated />
                </ion-item>
              </div>

              <div class="desktop-only ion-text-center" v-else>
                <div>
                  <template v-if="item.rejectReason">
                    <ion-chip outline color="danger">
                      <ion-label> {{ getRejectionReasonDescription(item.rejectReason) }}</ion-label>
                      <ion-icon :icon="closeCircleOutline" @click.stop="removeRejectionReason($event, item, order)" />
                    </ion-chip>
                  </template>
                  <template v-else-if="isEntierOrderRejectionEnabled(order) || rejectionOutcome(order) === 'whole'">
                    <ion-chip outline color="danger">
                      <ion-label> {{ getRejectionReasonDescription(rejectEntireOrderReasonId) ? getRejectionReasonDescription(rejectEntireOrderReasonId) : translate('Reject to avoid order split (no variance)') }}</ion-label>
                    </ion-chip>
                  </template>
                  <template v-else>
                    <ion-chip :disabled="!order.shipmentPackages || order.shipmentPackages.length === 0" outline @click="openShipmentBoxPopover($event, item, item.orderItemSeqId, order)">
                      {{ `Box ${item.selectedBox}` }}
                      <ion-icon :icon="caretDownOutline" />
                    </ion-chip>
                  </template>
                </div>
              </div>

              <div class="product-metadata">
                <ion-button v-if="orderUtil.isKit(item)" fill="clear" size="small" @click.stop="fetchKitComponents(item)">
                  <ion-icon v-if="item.showKitComponents" color="medium" slot="icon-only" :icon="chevronUpOutline" />
                  <ion-icon v-else color="medium" slot="icon-only" :icon="listOutline" />
                </ion-button>
                <ion-button color="medium" fill="clear" size="small" v-if="item.productTypeId === 'GIFT_CARD'" @click="openGiftCardActivationModal(item)">
                  <ion-icon slot="icon-only" :icon="item.isGCActivated ? gift : giftOutline" />
                </ion-button>
                <ion-button color="danger" fill="clear" size="small" @click.stop="openRejectReasonPopover($event, item, order)">
                  <ion-icon slot="icon-only" :icon="trashBinOutline" />
                </ion-button>
                <ion-note v-if="getProductStock(item.productId).qoh >= 0">{{ getProductStock(item.productId).qoh }} {{ translate('pieces in stock') }}</ion-note>
                <ion-button color="medium" fill="clear" v-else-if="!isFetchingStock(item.productId)" size="small" @click.stop="fetchProductStock(item.productId)">
                  <ion-icon slot="icon-only" :icon="cubeOutline" />
                </ion-button>
                <ion-spinner v-else color="medium" name="crescent" />
              </div>
              <div v-if="item.showKitComponents" class="kit-components">
                <template v-if="!getProduct(item.productId)?.productComponents">
                  <ion-item lines="none">
                    <ion-skeleton-text animated style="height: 80%;" />
                  </ion-item>
                  <ion-item lines="none">
                    <ion-skeleton-text animated style="height: 80%;" />
                  </ion-item>
                </template>
                <template v-else>
                  <ion-item v-for="(productComponent, index) in getProduct(item.productId).productComponents" :key="index" lines="none">
                    <ion-thumbnail slot="start" v-image-preview="getProduct(productComponent.productIdTo)" :key="getProduct(productComponent.productIdTo)?.mainImageUrl">
                      <DxpShopifyImg :src="getProduct(productComponent.productIdTo).mainImageUrl" :key="getProduct(productComponent.productIdTo).mainImageUrl" size="small" />
                    </ion-thumbnail>
                    <ion-label>
                      <p class="overline">{{ commonUtil.getProductIdentificationValue(productIdentificationPref.secondaryId, getProduct(productComponent.productIdTo)) }}</p>
                      {{ commonUtil.getProductIdentificationValue(productIdentificationPref.primaryId, getProduct(productComponent.productIdTo)) ? commonUtil.getProductIdentificationValue(productIdentificationPref.primaryId, getProduct(productComponent.productIdTo)) : productComponent.productIdTo }}
                      <p>{{ commonUtil.getFeatures(getProduct(productComponent.productIdTo).productFeatures) }}</p>
                    </ion-label>
                    <ion-checkbox v-if="item.rejectReason || isEntierOrderRejectionEnabled(order)" :checked="item.kitComponents?.includes(productComponent.productIdTo)" @ionChange="rejectKitComponent(order, item, productComponent.productIdTo)" />
                  </ion-item>
                </template>
              </div>
            </div>

            <div class="mobile-only">
              <ion-item>
                <ion-button fill="clear" :disabled="rejectionOutcome(order) === 'checking'" @click.stop="packOrder(order)">
                  <ion-spinner v-if="rejectionOutcome(order) === 'checking'" slot="start" name="crescent" />
                  {{ translate("Pack using default packaging") }}
                </ion-button>
                <ion-button slot="end" fill="clear" color="medium" @click.stop="packagingPopover">
                  <ion-icon slot="icon-only" :icon="ellipsisVerticalOutline" />
                </ion-button>
              </ion-item>
            </div>

            <div class="actions">
              <div>
                <ion-button :color="order.hasAllRejectedItem || rejectionOutcome(order) === 'whole' ? 'danger' : ''" :disabled="rejectionOutcome(order) === 'checking'" @click.stop="packOrder(order)">
                  <ion-spinner v-if="rejectionOutcome(order) === 'checking'" slot="start" name="crescent" />
                  {{ translate(order.hasAllRejectedItem || rejectionOutcome(order) === 'whole' ? "Reject" : order.hasRejectedItem ? "Save and Pack" : "Pack") }}
                </ion-button>
                <ion-note v-if="rejectionNote(order)" class="ion-margin-start" :color="rejectionOutcome(order) === 'whole' ? 'danger' : undefined">
                  {{ rejectionNote(order) }}
                </ion-note>
              </div>

              <div class="desktop-only">
                <ion-button v-if="order.missingLabelImage && isProductStoreSettingEnabled('autoShippingLabel')" fill="outline" @click.stop="showShippingLabelErrorModal(order)">{{ translate("Shipping label error") }}</ion-button>
              </div>
            </div>
          </ion-card>
          <ion-infinite-scroll @ionInfinite="loadMoreInProgressOrders($event)" threshold="100px" v-show="isInProgressOrderScrollable()" ref="infiniteScrollRef">
            <ion-infinite-scroll-content loading-spinner="crescent" :loading-text="translate('Loading')" />
          </ion-infinite-scroll>
        </div>
      </div>
      <div v-if="!isLoaded" class="results">
        <ion-card v-for="index in 3" :key="index" class="order">
          <ion-item lines="none"><ion-skeleton-text animated style="height: 28px;" /></ion-item>
          <ion-item lines="none"><ion-skeleton-text animated style="height: 64px;" /></ion-item>
          <ion-item lines="none"><ion-skeleton-text animated style="height: 64px;" /></ion-item>
        </ion-card>
      </div>
      <template v-else-if="inProgressOrders.total">
        <ion-fab v-if="!isProductStoreSettingEnabled('FULFILL_FORCE_SCAN')" class="mobile-only" vertical="bottom" horizontal="end" slot="fixed">
          <ion-fab-button @click="packOrders()">
            <ion-icon :icon="checkmarkDoneOutline" />
          </ion-fab-button>
        </ion-fab>
      </template>
      <div class="empty-state" v-else>
        <p v-html="getErrorMessage()"></p>
      </div>
    </ion-content>
    <ion-footer v-if="selectedPicklistId && inProgressOrders.total">
      <ion-toolbar>
        <ion-buttons slot="end">
          <ion-button fill="outline" color="primary" @click="editPickers(getPicklist(selectedPicklistId))">
            <ion-icon slot="start" :icon="pencilOutline" />
            {{ translate("Edit Pickers") }}
          </ion-button>
          <ion-button fill="solid" color="primary" @click="printPicklist(getPicklist(selectedPicklistId))">
            <ion-spinner v-if="getPicklist(selectedPicklistId).isGeneratingPicklist" slot="start" name="crescent" />
            <ion-icon v-else slot="start" :icon="printOutline" />
            {{ translate("Print Picklist") }}
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-footer>
  </ion-page>
</template>

<script setup lang="ts">
import { IonBadge, IonButton, IonButtons, IonCard, IonCheckbox, IonChip, IonContent, IonFab, IonFabButton, IonFooter, IonHeader, IonItem, IonIcon, IonInfiniteScroll, IonInfiniteScrollContent, IonLabel, IonMenuButton, IonNote, IonPage, IonRow, IonRadio, IonRadioGroup, IonSearchbar, IonSkeletonText, IonSpinner, IonThumbnail, IonTitle, IonToolbar, alertController, popoverController, modalController, onIonViewDidLeave, onIonViewWillEnter } from "@ionic/vue";
import { computed, ref, watch } from "vue";
import { addOutline, caretDownOutline, chevronUpOutline, checkmarkDoneOutline, closeCircleOutline, cubeOutline, ellipsisVerticalOutline, gift, giftOutline, listOutline, pencilOutline, optionsOutline, pricetagOutline, printOutline, trashBinOutline } from "ionicons/icons";
import PackagingPopover from "@/views/PackagingPopover.vue";
import { commonUtil, DxpShopifyImg, emitter, logger, translate } from "@common";
import { orderUtil } from "@/utils/orderUtil";
import ViewSizeSelector from "@/components/ViewSizeSelector.vue";
import { DateTime } from "luxon";

import EditPickersModal from "@/components/EditPickersModal.vue";
import ShipmentBoxTypePopover from "@/components/ShipmentBoxTypePopover.vue";
import OrderActionsPopover from "@/components/OrderActionsPopover.vue";
import ShippingLabelErrorModal from "@/components/ShippingLabelErrorModal.vue";
import ReportIssuePopover from "@/components/ReportIssuePopover.vue";
import ShipmentBoxPopover from "@/components/ShipmentBoxPopover.vue";
import ScanOrderItemModal from "@/components/ScanOrderItemModal.vue";
import GenerateTrackingCodeModal from "@/components/GenerateTrackingCodeModal.vue";
import GiftCardActivationModal from "@/components/GiftCardActivationModal.vue";

import { onBeforeRouteLeave } from "vue-router";
import router from "@/router";
import { useOrderStore } from "@/store/order";
import { useCarrierStore } from "@/store/carrier";
import { useLiveShipments } from "@/composables/useLiveShipments";
import { activateSyncDomains, createSyncDomainOwner, deactivateSyncDomains, hideShipmentsLocally, refreshLiveOrders } from "@/db/appDbSync";
import { PICKLISTS_DOMAIN, SHIPMENTS_DOMAIN, livePageDomains } from "@/db/domains";
import { SHIPMENT_STAGE } from "@/db/fulfillmentDb";
import { filterShipments } from "@/utils/shipmentView";
import { useProductStore as useProduct } from "@/store/product";
import { useUserStore } from "@/store/user";
import { useUtilStore } from "@/store/util";
import { useStockStore } from "@/store/stock";
import { useProductStore as useProductStore } from "@/store/productStore";
import Actions from "@/authorization/actions";
import { useOnePackageReroute } from "@/composables/useOnePackageReroute";
// Keyed by the route this page was opened on, read once. It used to follow the current route, which rebuilt the page that was
// being left (cards, thumbnails and all) in the middle of every navigation.
const pageKey = router.currentRoute.value.path;

const userStore = useUserStore();
const orderStore = useOrderStore();
const carrierStore = useCarrierStore();
const onePackageReroute = useOnePackageReroute();
const { isUnavailableElsewhere, rejectionNote, rejectionOutcome } = onePackageReroute;

const defaultShipmentBoxType = ref({} as any);
const queryString = ref("");
const addingBoxForShipmentIds = ref([] as any);
const selectedPicklistId = ref("");
const isScrollingEnabled = ref(false);
const isRejecting = ref(false);
const rejectEntireOrderReasonId = "REJ_AVOID_ORD_SPLIT";

const contentRef = ref();
const infiniteScrollRef = ref();

// The shipments are read from the app database, which the sync keeps current, so the page never fetches its own list.
const currentFacilityId = computed(() => useProductStore().getCurrentFacility?.facilityId as string | undefined);
const currentProductStoreId = computed(() => useProductStore().getCurrentProductStore?.productStoreId as string | undefined);

// The worker polls this page's domains only while it is on screen.
const SYNC_OWNER = createSyncDomainOwner("inProgress");
const isViewActive = ref(false);
const activeSyncDomains = () => livePageDomains("inProgress", { facilityId: currentFacilityId.value, productStoreId: currentProductStoreId.value });
// A facility or product store switch re-scopes the polling, but only while this page holds the worker.
watch(() => JSON.stringify(activeSyncDomains()), () => {
  if(isViewActive.value) {void activateSyncDomains(activeSyncDomains(), SYNC_OWNER);}
});

const live = useLiveShipments({ facilityId: currentFacilityId, stage: SHIPMENT_STAGE.IN_PROGRESS });
const picklists = live.picklists;
const isLoaded = live.loaded;
const pageSize = ref(Number(import.meta.env.VITE_VIEW_SIZE) || 10);
const viewIndex = ref(0);

const filteredOrders = computed(() => filterShipments(live.shipments.value, { query: queryString.value, picklistId: selectedPicklistId.value }));
const visibleOrders = computed(() => filteredOrders.value.slice(0, (viewIndex.value + 1) * pageSize.value));
// Shaped as the page has always read it: the shipments, how many there are, and how many are showing.
const inProgressOrders = computed(() => ({
  list: live.shipments.value,
  total: filteredOrders.value.length,
  query: { viewSize: visibleOrders.value.length, viewIndex: viewIndex.value, queryString: queryString.value }
}));

// A new search or picklist starts again from the top.
const resetPage = () => { viewIndex.value = 0; };
watch(queryString, resetPage);
// A picklist that has run out of shipments no longer filters.
watch(picklists, (list) => {
  if(selectedPicklistId.value && !list.some((picklist: any) => picklist.id === selectedPicklistId.value)) {selectedPicklistId.value = "";}
});
const rejectReasonOptions = computed(() => useUtilStore().getRejectReasonOptions);
const userPreference = computed(() => useUserStore().getUserPreferenceState);
const isProductStoreSettingEnabled = computed(() => (settingTypeEnumId: string) => useProductStore().isProductStoreSettingEnabled(settingTypeEnumId));
const excludeOrderBrokerDays = computed(() => useProductStore().getSettings.excludeOrderBrokerDays);
const carrierShipmentBoxTypes = computed(() => useUtilStore().getCarrierShipmentBoxTypes);
const productIdentificationPref = computed(() => useProductStore().getProductIdentificationPref);
const currentProductStore = computed(() => useProductStore().getCurrentProductStore);
const currentFacility = computed(() => useProductStore().getCurrentFacility as any);

const getProduct = (productId: string) => useProduct().getProduct(productId);
const boxTypeDesc = (boxTypeId: string) => useUtilStore().getShipmentBoxDesc(boxTypeId);
const getProductStock = (productId: string) => useStockStore().getProductStock(productId);
const isFetchingStock = (productId: string, facilityId = "") => useStockStore().isFetchingStock(productId, facilityId);
const getShipmentMethodDesc = (shipmentMethodId: string) => live.shipmentMethodLabels.value.get(shipmentMethodId) ?? useUtilStore().getShipmentMethodDesc(shipmentMethodId);

const getTime = (time: any) => {
  return DateTime.fromMillis(time).toLocaleString(DateTime.DATETIME_MED);
};

const getRejectionReasonDescription = (rejectionReasonId: string) => {
  const reason = rejectReasonOptions.value?.find((reason: any) => reason.enumId === rejectionReasonId);
  return reason?.description ? reason.description : reason?.enumDescription ? reason.enumDescription : reason?.enumId;
};

const openRejectReasonPopover = async (ev: Event, item: any, order: any) => {
  const reportIssuePopover = await popoverController.create({
    component: ReportIssuePopover,
    event: ev,
    translucent: true,
    showBackdrop: false
  });

  reportIssuePopover.present();

  const result = await reportIssuePopover.onDidDismiss();

  if (result.data) {
    updateRejectReason(result.data, item, order);
  }
};

const fetchKitComponents = async (orderItem: any) => {
  await useProduct().fetchProductComponents({ productId: orderItem.productId });
  const updatedOrder = inProgressOrders.value.list.find((order: any) => order.shipmentId === orderItem.shipmentId || (order.orderId === orderItem.orderId && order.picklistBinId === orderItem.picklistBinId));
  const updatedItem = updatedOrder?.items.find((item: any) => item.orderItemSeqId === orderItem.orderItemSeqId);
  if (!updatedItem) return;
  updatedItem.showKitComponents = orderItem.showKitComponents ? false : true;
  if (!updatedItem.kitComponents) {
    updatedItem.kitComponents = getProduct(updatedItem.productId).productComponents.map((productComponent: any) => productComponent.productIdTo);
  }
};

const removeRejectionReason = async (ev: Event, item: any, order: any) => {
  delete item["rejectReason"];
  delete item["kitComponents"];
  item.rejectReason = "";
  order.items.map((orderItem: any) => {
    if (orderItem.orderItemSeqId === item.orderItemSeqId) {
      delete orderItem["rejectReason"];
      delete orderItem["kitComponents"];
    }
  });
  order.hasRejectedItem = order.items.some((item: any) => item.rejectReason);
  order.hasAllRejectedItem = isEntierOrderRejectionEnabled(order) || order.items.every((item: any) => item.rejectReason);
};

const openShipmentBoxPopover = async (ev: Event, item: any, orderItemSeqId: number, order: any) => {
  const popover = await popoverController.create({
    component: ShipmentBoxPopover,
    componentProps: {
      shipmentPackages: order.shipmentPackages
    },
    showBackdrop: false,
    event: ev
  });

  popover.present();

  const result = await popover.onDidDismiss();

  if (result.data && item.selectedBox !== result.data) {
    updateBox(result.data, item, order);
  }
};

const getErrorMessage = () => {
  if(!currentProductStoreId.value) {return translate("isn't linked to a product store. Link it to one to fulfill its orders.", { facilityName: currentFacility.value?.facilityName });}
  return queryString.value ? (selectedPicklistId.value ? translate("No results found for . Try using different filters.", { searchedQuery: queryString.value }) : translate("No results found for . Try searching Open or Completed tab instead. If you still can't find what you're looking for, try switching stores.", { searchedQuery: queryString.value, lineBreak: "<br />" })) : translate("doesn't have any orders in progress right now.", { facilityName: currentFacility.value?.facilityName });
};

const getInProgressOrders = () => visibleOrders.value;

const packagingPopover = async (ev: Event) => {
  const popover = await popoverController.create({
    component: PackagingPopover,
    event: ev,
    translucent: true,
    showBackdrop: false
  });
  return popover.present();
};

const packOrder = async (order: any) => {
  if (order.hasRejectedItem) {
    const itemsToReject = order.items.filter((item: any) => item.rejectReason);
    reportIssue(order, itemsToReject);
    return;
  }
  initiatePackOrder(order);
};

const initiatePackOrder = async (order: any, updateParameter?: string) => {
  let forceScan = isProductStoreSettingEnabled.value("FULFILL_FORCE_SCAN");
  if (isEntierOrderRejectionEnabled(order)) {
    forceScan = false;
  } else if (forceScan) {
    forceScan = !order.items.every((item: any) => item.rejectReason);
  }

  if (order.hasAllRejectedItem) {
    await rejectEntireOrder(order, updateParameter);
  } else if (forceScan) {
    await scanOrder(order, updateParameter);
  } else {
    confirmPackOrder(order, updateParameter);
  }
};

const rejectEntireOrder = async (order: any, updateParameter?: string) => {
  emitter.emit("presentLoader");
  try {
    const updatedOrderDetail = await getUpdatedOrderDetail(order, updateParameter);
    const params = {
      shipmentId: order.shipmentId,
      orderId: order.orderId,
      facilityId: order.originFacilityId,
      rejectedOrderItems: updatedOrderDetail.rejectedOrderItems
    };
      const resp = await orderStore.packOrder(params) as any;


    if (commonUtil.hasError(resp)) {
      throw resp.data;
    }

    // Gone from the list now; the sync confirms it in the background.
    hideShipmentsLocally([order.shipmentId]);
    void refreshShipments();
    commonUtil.showToast(translate("Order rejected successfully"));
    return true;
  } catch (err) {
    const serverError = commonUtil.getErrorMessage(err);
    commonUtil.showToast(`${translate("Failed to reject order")}. ${serverError}`);
    logger.error("Failed to reject order", err);
  } finally {
    emitter.emit("dismissLoader");
  }
  return false;
};

const confirmPackOrder = async (order: any, updateParameter?: string, trackingCode?: string) => {
  const confirmPackOrder = await alertController
    .create({
      header: translate("Pack order"),
      message: translate("You are packing an order. Select additional documents that you would like to print.", { space: "<br /><br />" }),
      inputs: [{
        name: "printShippingLabel",
        type: "checkbox",
        label: translate("Shipping labels"),
        value: "printShippingLabel",
        checked: userPreference.value.printShippingLabel
      }, {
        name: "printPackingSlip",
        type: "checkbox",
        label: translate("Packing slip"),
        value: "printPackingSlip",
        checked: userPreference.value.printPackingSlip
      }],
      buttons: [{
        text: translate("Cancel"),
        role: "cancel"
      }, {
        text: translate("Pack"),
        role: "confirm",
        handler: async (data) => {
          const packingResponse = await executePackOrder(order, updateParameter, trackingCode, data);
          if (!packingResponse.isPacked) {
            const updatedOrder = await useOrderStore().updateShipmentPackageDetail(order);
            await generateTrackingCodeForPacking(updatedOrder, updateParameter, data, packingResponse.errors);
          }
        }
      }]
    });
  return confirmPackOrder.present();
};

const executePackOrder = async (order: any, updateParameter?: string, trackingCode?: string, documentOptions?: any) => {
  emitter.emit("presentLoader");
  let toast: any;
  const shipmentIds = [order.shipmentId];
  const manualTrackingCode = trackingCode;
  try {
    const updatedOrderDetail = await getUpdatedOrderDetail(order, updateParameter) as any;
    const params = {
      shipmentId: order.shipmentId,
      orderId: order.orderId,
      facilityId: order.originFacilityId,
      rejectedOrderItems: updatedOrderDetail.rejectedOrderItems,
      shipmentPackageContents: updatedOrderDetail.shipmentPackageContents,
      trackingCode: manualTrackingCode
    };
    await orderStore.packOrder(params);
    // Packed: off the list at once, and the sync confirms it while the documents print.
    hideShipmentsLocally([order.shipmentId]);
    void refreshShipments();

    const updatedOrder = await useOrderStore().updateShipmentPackageDetail(order);

    if (documentOptions.length) {
      toast = await commonUtil.showToast(translate("Order packed successfully. Document generation in process"), { canDismiss: true, manualDismiss: true });
      toast.present();

      const shippingLabelPdfUrls: string[] = Array.from(
        new Set(
          (updatedOrder.shipmentPackages ?? [])
            .filter((shipmentPackage: any) => shipmentPackage.labelImageUrl)
            .map((shipmentPackage: any) => shipmentPackage.labelImageUrl)
        )
      );

      if (documentOptions.includes("printPackingSlip") && documentOptions.includes("printShippingLabel")) {
        if (shippingLabelPdfUrls && shippingLabelPdfUrls.length > 0) {
          await orderStore.printPackingSlip(shipmentIds);
          await orderStore.printShippingLabel(shipmentIds, shippingLabelPdfUrls, updatedOrder.shipmentPackages);
        } else {
          await orderStore.printShippingLabelAndPackingSlip(shipmentIds, updatedOrder.shipmentPackages);
        }
      } else if (documentOptions.includes("printPackingSlip")) {
        await orderStore.printPackingSlip(shipmentIds);
      } else if (documentOptions.includes("printShippingLabel") && !manualTrackingCode && !updatedOrder.missingLabelImage) {
        await orderStore.printShippingLabel(shipmentIds, shippingLabelPdfUrls, updatedOrder.shipmentPackages);
      }


      const internationalInvoiceUrls: string[] = Array.from(
        new Set(
          updatedOrder.shipmentPackages
            ?.filter((shipmentPackage: any) => shipmentPackage.internationalInvoiceUrl)
            .map((shipmentPackage: any) => shipmentPackage.internationalInvoiceUrl) || []
        )
      );

      if (internationalInvoiceUrls.length > 0) {
        await orderStore.printCustomDocuments(internationalInvoiceUrls);
      }


      toast.dismiss();
    } else {
      commonUtil.showToast(translate("Order packed successfully"));
    }
    return { isPacked: true };
  } catch (err: any) {
    if (toast) toast.dismiss();
    const serverError = commonUtil.getErrorMessage(err);
    commonUtil.showToast(`${translate("Failed to pack order")}. ${serverError}`);
    logger.error("Failed to pack order", err);
    return { isPacked: false, errors: err?.response?.data?.errors };
  } finally {
    emitter.emit("dismissLoader");
  }
};

const packOrders = async () => {
  const alert = await alertController
    .create({
      header: translate("Pack orders"),
      message: translate("You are packing orders. Select additional documents that you would like to print.", { count: filteredOrders.value.length, space: "<br /><br />" }),
      inputs: [{
        name: "printShippingLabel",
        type: "checkbox",
        label: translate("Shipping labels"),
        value: "printShippingLabel",
        checked: userPreference.value.printShippingLabel
      }, {
        name: "printPackingSlip",
        type: "checkbox",
        label: translate("Packing slip"),
        value: "printPackingSlip",
        checked: userPreference.value.printPackingSlip
      }],
      buttons: [{
        text: translate("Cancel"),
        role: "cancel"
      }, {
        text: translate("Pack"),
        role: "confirm",
        handler: async (data) => {
          emitter.emit("presentLoader");
          const orderList = JSON.parse(JSON.stringify(filteredOrders.value));

          let toast: any;
          const shipments = [] as any;
          for (const order of orderList) {
            const updatedOrderDetail = await getUpdatedOrderDetail(order) as any;
            shipments.push({
              shipmentId: order.shipmentId,
              orderId: order.orderId,
              facilityId: order.originFacilityId,
              rejectedOrderItems: updatedOrderDetail.rejectedOrderItems,
              shipmentPackageContents: updatedOrderDetail.shipmentPackageContents
            });
          }
          const internationalInvoiceUrls: string[] = Array.from(
            new Set(
              orderList
                .flatMap((order: any) => order.shipmentPackages ?? [])
                .filter((shipmentPackage: any) => shipmentPackage.internationalInvoiceUrl)
                .map((shipmentPackage: any) => shipmentPackage.internationalInvoiceUrl)
            )
          );

          const shippingLabelPdfUrls: string[] = Array.from(
            new Set(
              orderList
                .flatMap((order: any) => order.shipmentPackages ?? [])
                .filter((shipmentPackage: any) => shipmentPackage.labelImageUrl)
                .map((shipmentPackage: any) => shipmentPackage.labelImageUrl)
            )
          );

          const shipmentPackages = orderList
            .map((order: any) =>
              [...new Set(order.shipmentPackages
                .map((shipmentPackage: any) => shipmentPackage)
              )]
            ).flat() as Array<string>;

          try {
            const resp = await orderStore.packOrders({
              shipments
            }) as any;


            if (commonUtil.hasError(resp)) {
              throw resp.data;
            }

            const packedShipmentIds = resp.data?.packedShipmentIds ?? [];

            if (!packedShipmentIds.length) {
              throw resp.data;
            }
            hideShipmentsLocally(packedShipmentIds);
            void refreshShipments();

            if (data.length) {
              toast = await commonUtil.showToast(translate("Order packed successfully. Document generation in process"), { canDismiss: true, manualDismiss: true });
              toast.present();
              if (data.includes("printPackingSlip") && data.includes("printShippingLabel")) {
                if (shippingLabelPdfUrls && shippingLabelPdfUrls.length > 0) {
                  await orderStore.printPackingSlip(packedShipmentIds);
                  await orderStore.printShippingLabel(packedShipmentIds, shippingLabelPdfUrls, shipmentPackages);
                } else {
                  await orderStore.printShippingLabelAndPackingSlip(packedShipmentIds, shipmentPackages);
                }
              } else if (data.includes("printPackingSlip")) {
                await orderStore.printPackingSlip(packedShipmentIds);
              } else if (data.includes("printShippingLabel")) {
                await orderStore.printShippingLabel(packedShipmentIds, shippingLabelPdfUrls, shipmentPackages);
              }
              await orderStore.printCustomDocuments(internationalInvoiceUrls);


              toast.dismiss();
            } else {
              commonUtil.showToast(translate("Order packed successfully"));
            }
          } catch (err) {
            if (toast) toast.dismiss();
            emitter.emit("dismissLoader");
            const serverError = commonUtil.getErrorMessage(err);
            commonUtil.showToast(`${translate("Failed to pack orders")}. ${serverError}`);
            logger.error("Failed to pack orders", err);
          } finally {
            emitter.emit("dismissLoader");
          }
        }
      }]
    });
  return alert.present();
};

const reportIssue = async (order: any, itemsToReject: any) => {
  let message;
  const rejectedItem = itemsToReject[0];
  const productName = rejectedItem.productName;

  let ordersCount = 0;

  if (isProductStoreSettingEnabled.value("FF_COLLATERAL_REJ")) {
    ordersCount = inProgressOrders.value.list.map((inProgressOrder: any) => inProgressOrder.items.filter((item: any) => itemsToReject.some((itemToReject: any) => itemToReject.productId === item.productId) && item.shipmentId !== order.shipmentId))?.filter((item: any) => item.length).length;
  }

  if (itemsToReject.length === 1 && ordersCount) {
    message = translate("is identified as unfulfillable. other containing this product will be unassigned from this store and sent to be rebrokered.", { productName, space: "<br /><br />", orders: ordersCount, orderText: ordersCount > 1 ? "orders" : "order" });
  } else if (itemsToReject.length === 1 && !ordersCount) {
    message = translate("is identified as unfulfillable. This order item will be unassigned from this store and sent to be rebrokered.", { productName, space: "<br /><br />" });
  } else if (itemsToReject.length > 1 && ordersCount) {
    message = translate(", and other products are identified as unfulfillable. other containing these products will be unassigned from this store and sent to be rebrokered.", { productName, products: itemsToReject.length - 1, space: "<br /><br />", orders: ordersCount, orderText: ordersCount > 1 ? "orders" : "order" });
  } else {
    message = translate(", and other products are identified as unfulfillable. These order items will be unassigned from this store and sent to be rebrokered.", { productName, products: itemsToReject.length - 1, space: "<br /><br />" });
  }

  // When more than one other location can ship the whole order, reject all of it instead of splitting it.
  await onePackageReroute.resolveStockCheck(order);
  const isWholeOrder = rejectionOutcome(order) === "whole";
  if(isWholeOrder) {
    message = onePackageReroute.wholeOrderMessage(order, itemsToReject, ordersCount);
  }

  const alert = await alertController
    .create({
      header: translate("Report an issue"),
      message,
      buttons: [{
        text: translate("Cancel"),
        role: "cancel"
      }, {
        text: translate("Report"),
        role: "confirm",
        handler: async () => {
          if(isWholeOrder) {
            await rejectWholeOrder(order);

            return;
          }
          await initiatePackOrder(order, "report");
        }
      }]
    });

  return alert.present();
};

const rejectWholeOrder = async (order: any) => {
  const { rejectedOrderItems } = getUpdatedOrderDetail(order, "report");
  if(await onePackageReroute.rejectWholeOrder(order, rejectedOrderItems)) {
    hideShipmentsLocally([order.shipmentId]);
    void refreshShipments();
  }
};

// Asks the worker for a fresh pass over the shipments and picklists, rather than the page fetching them itself.
const refreshShipments = () => refreshLiveOrders([SHIPMENTS_DOMAIN, PICKLISTS_DOMAIN]);

const getUpdatedOrderDetail = (order: any, updateParameter?: string) => {
  const items = JSON.parse(JSON.stringify(order.items));
  const rejectedOrderItems = [] as any;
  const shipmentPackageContents = [] as any;
  items.map((item: any) => {
    const shipmentPackage = order.shipmentPackages.find((shipmentPackage: any) => shipmentPackage.packageName === item.selectedBox);
    if (updateParameter === "report" && item.rejectReason) {
      const rejectedItemInfo = {
        orderId: item.orderId,
        orderItemSeqId: item.orderItemSeqId,
        shipmentId: item.shipmentId,
        shipmentItemSeqId: item.shipmentItemSeqId,
        productId: item.productId,
        facilityId: currentFacility.value?.facilityId,
        updateQOH: isProductStoreSettingEnabled.value("AFFECT_QOH_ON_REJ") || false,
        maySplit: isEntierOrderRejectionEnabled(order) ? "N" : "Y",
        cascadeRejectByProduct: isProductStoreSettingEnabled.value("FF_COLLATERAL_REJ") ? "Y" : "N",
        rejectionReasonId: item.rejectReason,
        kitComponents: item.kitComponents,
        comments: "Store Rejected Inventory"
      } as any;

      if (excludeOrderBrokerDays.value !== undefined) {
        rejectedItemInfo["excludeOrderFacilityDuration"] = excludeOrderBrokerDays.value;
      }
      rejectedOrderItems.push(rejectedItemInfo);
    } else if (item.selectedBox !== item.currentBox) {
      shipmentPackageContents.push({
        shipmentId: item.shipmentId,
        shipmentItemSeqId: item.shipmentItemSeqId,
        shipmentPackageSeqId: shipmentPackage.shipmentPackageSeqId,
        quantity: item.quantity
      });
    }
  });
  return { rejectedOrderItems, shipmentPackageContents };
};

const updateRejectReason = (updatedReason: string, item: any, order: any) => {
  item.rejectReason = updatedReason;
  order.items.map((orderItem: any) => {
    if (orderItem.orderItemSeqId === item.orderItemSeqId) {
      orderItem.rejectReason = updatedReason;
    }
  });
  order.hasRejectedItem = true;
  order.hasAllRejectedItem = isEntierOrderRejectionEnabled(order) || order.items.every((item: any) => item.rejectReason);
  // The card shows what reporting will do before the associate reports.
  void onePackageReroute.startStockCheck(order);
};

const rejectKitComponent = (order: any, item: any, componentProductId: string) => {
  let kitComponents = item.kitComponents ? item.kitComponents : [];
  if (kitComponents.includes(componentProductId)) {
    kitComponents = kitComponents.filter((rejectedComponent: any) => rejectedComponent !== componentProductId);
  } else {
    kitComponents.push(componentProductId);
  }
  item.kitComponents = kitComponents;
  order.items.map((orderItem: any) => {
    if (orderItem.orderItemSeqId === item.orderItemSeqId) {
      orderItem.kitComponents = kitComponents;
    }
  });
};

const isEntierOrderRejectionEnabled = (order: any) => {
  return !isProductStoreSettingEnabled.value("FULFILL_PART_ODR_REJ") && order.hasRejectedItem;
};

const updateBox = (updatedBox: string, item: any, order: any) => {
  item.selectedBox = updatedBox;
  order.items.map((orderItem: any) => {
    if (orderItem.orderItemSeqId === item.orderItemSeqId) {
      orderItem.selectedBox = updatedBox;
    }
  });
};

const getPicklist = (id: string) => {
  return picklists.value.find((picklist: any) => picklist.id === id);
};

const printPicklist = async (picklist: any) => {
  if (!picklist || picklist.isGeneratingPicklist) {
    return;
  }

  picklist.isGeneratingPicklist = true;
  try {
    await orderStore.printPicklist(picklist.id);
  } finally {
    picklist.isGeneratingPicklist = false;
  }
};

const enableScrolling = () => {
  const parentElement = contentRef.value?.$el;
  const scrollEl = parentElement?.shadowRoot?.querySelector("main[part='scroll']");
  if (!scrollEl || !infiniteScrollRef.value?.$el) return;
  const scrollHeight = scrollEl.scrollHeight;
  const infiniteHeight = infiniteScrollRef.value.$el.offsetHeight;
  const scrollTop = scrollEl.scrollTop;
  const threshold = 100;
  const height = scrollEl.offsetHeight;
  const distanceFromInfinite = scrollHeight - infiniteHeight - scrollTop - threshold - height;
  isScrollingEnabled.value = !(distanceFromInfinite < 0);
};

const loadMoreInProgressOrders = async (event: any) => {
  if (!(isScrollingEnabled.value && isInProgressOrderScrollable())) {
    await event.target.complete();
  }
  viewIndex.value++;
  event.target.complete();
};

const isInProgressOrderScrollable = () => {
  return visibleOrders.value.length < filteredOrders.value.length;
};

const fetchDefaultShipmentBox = async () => {
  let defaultBoxTypeId = "YOURPACKNG";
  let defaultBoxType = {};

  try {
    let resp = await carrierStore.fetchDefaultShipmentBox({
      systemResourceId: "shipment",
      systemPropertyId: "shipment.default.boxtype",
      fieldsToSelect: ["systemPropertyValue", "systemResourceId"],
      pageSize: 1
    });

    if (!commonUtil.hasError(resp)) {
      defaultBoxTypeId = resp.data?.[0].systemPropertyValue;
    } else {
      throw resp.data;
    }

    const payload = {
      shipmentBoxTypeId: defaultBoxTypeId,
      pageSize: 1
    };
    resp = await carrierStore.fetchShipmentBoxType(payload);
    if (!commonUtil.hasError(resp)) {
      defaultBoxType = resp.data[0];
    }
  } catch (err) {
    logger.error("Failed to fetch default shipment box type information", err);
  }

  return defaultBoxType;
};

const addShipmentBox = async (order: any) => {
  addingBoxForShipmentIds.value.push(order.shipmentId);

  const { carrierPartyId, shipmentMethodTypeId } = order;

  if (!Object.keys(defaultShipmentBoxType.value).length) {
    defaultShipmentBoxType.value = await fetchDefaultShipmentBox() as any;
  }

  let packageName = "A";
  const packageNames = order?.shipmentPackages
    .filter((shipmentPackage: any) => shipmentPackage.packageName)
    .map((shipmentPackage: any) => shipmentPackage.packageName);
  if (packageNames && packageNames.length) {
    packageNames.sort((a: any, b: any) => b.localeCompare(a));
    packageName = String.fromCharCode(packageNames[0].charCodeAt(0) + 1);
  }

  const params = {
    shipmentId: order.shipmentId,
    shipmentBoxTypeId: defaultShipmentBoxType.value?.shipmentBoxTypeId,
    boxLength: defaultShipmentBoxType.value?.boxLength,
    boxHeight: defaultShipmentBoxType.value?.boxHeight,
    boxWidth: defaultShipmentBoxType.value?.boxWidth,
    weightUomId: defaultShipmentBoxType.value?.weightUomId,
    dimensionUomId: defaultShipmentBoxType.value?.dimensionUomId,
    packageName,
    dateCreated: DateTime.now().toMillis()
  } as any;

  carrierPartyId && (params["carrierPartyId"] = carrierPartyId);
  shipmentMethodTypeId && (params["shipmentMethodTypeId"] = shipmentMethodTypeId);

  try {
    const resp = await orderStore.addShipmentBox(params) as any;


    if (!commonUtil.hasError(resp)) {
      commonUtil.showToast(translate("Box added successfully"));
      await refreshShipments();
    } else {
      throw resp.data;
    }
  } catch (err) {
    const serverError = commonUtil.getErrorMessage(err);
    commonUtil.showToast(`${translate("Failed to add box")}. ${serverError}`);
    logger.error("Failed to add box", err);
  }
  addingBoxForShipmentIds.value.splice(addingBoxForShipmentIds.value.indexOf(order.shipmentId), 1);
};

const getShipmentPackageType = (order: any, shipmentPackage: any) => {
  let packageType = shipmentPackage.shipmentBoxTypeId;
  if (!packageType) {
    const shipmentBoxTypes = getShipmentBoxTypes(order.carrierPartyId);
    packageType = shipmentBoxTypes[0];
  }
  return packageType;
};

const getShipmentBoxTypes = (carrierPartyId: string) => {
  return carrierShipmentBoxTypes.value[carrierPartyId] ? carrierShipmentBoxTypes.value[carrierPartyId] : [];
};

// The result size menu.
const updateOrderQuery = (size?: any) => {
  if(Number(size) > 0) {pageSize.value = Number(size);}
  viewIndex.value = 0;
};

const updateShipmentBoxType = async (shipmentPackage: any, order: any, ev: CustomEvent) => {
  const shipmentBoxTypes = getShipmentBoxTypes(order.carrierPartyId);
  if (!shipmentBoxTypes.length) {
    logger.error("Failed to fetch shipment box types");
    return;
  }

  const popover = await popoverController.create({
    component: ShipmentBoxTypePopover,
    event: ev,
    showBackdrop: false,
    componentProps: { shipmentBoxTypes }
  });

  popover.present();

  const result = await popover.onDidDismiss();

  if (result.data && shipmentPackage.shipmentBoxTypeId !== result.data) {
    try {
      const resp = await orderStore.updateShipmentPackage({ shipmentId: shipmentPackage.shipmentId, shipmentPackageSeqId: shipmentPackage.shipmentPackageSeqId, shipmentBoxTypeId: result.data }) as any;
      if (!commonUtil.hasError(resp)) {
        shipmentPackage.shipmentBoxTypeId = result.data;
      } else {
        throw resp.data;
      }
    } catch (err) {
      commonUtil.showToast(translate("Failed to update box type"));
      logger.error("Failed to update box type", err);
    }
  }
};

const recycleInProgressOrders = async () => {
  const alert = await alertController.create({
    header: translate("Reject all in progress orders"),
    message: translate("Reject in progress orders.", { ordersCount: inProgressOrders.value.total }),
    buttons: [{
      text: translate("Cancel"),
      role: "cancel"
    }, {
      text: translate("Reject"),
      handler: async () => {
        isRejecting.value = true;
        emitter.emit("presentLoader");
        await alert.dismiss();

        let resp;

        try {
          resp = await orderStore.recycleInProgressOrders({
            facilityId: (currentFacility.value as any)?.facilityId,
            productStoreId: (currentProductStore.value as any).productStoreId,
            reasonId: "INACTIVE_STORE"
          }) as any;


          if (!commonUtil.hasError(resp)) {
            commonUtil.showToast(translate("Rejecting has been started. All in progress orders will be rejected shortly."));
          } else {
            throw resp.data;
          }
        } catch (err) {
          const serverError = commonUtil.getErrorMessage(err);
          commonUtil.showToast(`${translate("Failed to reject in progress orders")}. ${serverError}`);
          logger.error("Failed to reject in progress orders", err);
        }
        emitter.emit("dismissLoader");
      }
    }]
  });

  await alert.present();
};

const editPickers = async (selectedPicklist: any) => {
  const editPickersModal = await modalController.create({
    component: EditPickersModal,
    componentProps: {
      selectedPicklist
    }
  });

  editPickersModal.onDidDismiss().then((result) => {
    // The pickers changed on the server, so the picklists are read again.
    if (result.data?.editedPicklist && Object.keys(result.data?.editedPicklist).length) {void refreshShipments();}
  });

  return editPickersModal.present();
};

const fetchProductStock = (productId: string) => {
  useStockStore().fetchStock({ productId });
};

const orderActionsPopover = async (order: any, ev: Event) => {
  const popover = await popoverController.create({
    component: OrderActionsPopover,
    componentProps: {
      order,
      category: "in-progress"
    },
    showBackdrop: false,
    event: ev
  });
  return popover.present();
};

const showShippingLabelErrorModal = async (order: any) => {
  const shippingLabelErrorModal = await modalController.create({
    component: ShippingLabelErrorModal,
    componentProps: {
      shipmentId: order.shipmentId
    }
  });
  return shippingLabelErrorModal.present();
};

const scanOrder = async (order: any, updateParameter?: string) => {
  const modal = await modalController.create({
    component: ScanOrderItemModal,
    componentProps: { order }
  });

  modal.onDidDismiss().then((result: any) => {
    if (result.data?.packOrder) {
      confirmPackOrder(order, updateParameter);
    }
  });

  modal.present();
};

const generateTrackingCodeForPacking = async (order: any, updateParameter?: string, documentOptions = {}, packingError?: string) => {
  const modal = await modalController.create({
    component: GenerateTrackingCodeModal,
    componentProps: { order, executePackOrder, rejectEntireOrder, updateParameter, documentOptions, packingError }
  });
  modal.present();
};

const openGiftCardActivationModal = async (item: any) => {
  const modal = await modalController.create({
    component: GiftCardActivationModal,
    componentProps: { item }
  });

  modal.onDidDismiss().then((result: any) => {
    if (result.data?.isGCActivated) {
      useOrderStore().updateCurrentItemGCActivationDetails({ item, category: "in-progress", isDetailsPage: false });
    }
  });

  modal.present();
};

onIonViewWillEnter(() => {
  isViewActive.value = true;
  void activateSyncDomains(activeSyncDomains(), SYNC_OWNER);
  isScrollingEnabled.value = false;
  viewIndex.value = 0;
  // Not awaited: the shipments are on screen already, and the reasons are only needed when one is picked.
  void useUtilStore().fetchRejectReasonOptions();
  emitter.on("updateOrderQuery", updateOrderQuery);
});


onIonViewDidLeave(() => {
  isViewActive.value = false;
  void deactivateSyncDomains(SYNC_OWNER);
});

onBeforeRouteLeave(() => {
  emitter.off("updateOrderQuery", updateOrderQuery);
});
</script>

<style scoped>
.box-type {
  display: flex;
  gap: var(--spacer-sm);
  border-bottom: var(--border-medium);
  padding: var(--ion-item-like-padding);
  align-items: center;
}

.box-type > ion-skeleton-text {
  width: 10%;
  height: 30px;
}

ion-segment > ion-segment-button > ion-skeleton-text, ion-item > ion-skeleton-text {
  width: 100%;
  height: 30px;
}

.order-item {
  grid-template-columns: repeat(3, 1fr);
}
</style>
