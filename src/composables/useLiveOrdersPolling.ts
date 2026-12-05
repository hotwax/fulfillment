import { type Ref, watch } from "vue";
import { clearLiveOrdersPage, createLiveOrdersOwner, setLiveOrdersPage } from "@/db/appDbSync";
import type { LiveOrdersPage } from "@/db/domains";

// The page wires both Ionic hooks; a cached page's facility watcher cannot take back the worker.
export function useLiveOrdersPolling(page: LiveOrdersPage, facilityId: Ref<string | undefined>, productStoreId: Ref<string | undefined>) {
  const owner = createLiveOrdersOwner(page);
  let active = false;
  const update = () => setLiveOrdersPage(owner, page, facilityId.value, productStoreId.value);
  watch([facilityId, productStoreId], () => { if(active) {void update();} });

  return {
    activate: () => {
      active = true;

      return update();
    },
    deactivate: () => {
      active = false;

      return clearLiveOrdersPage(owner);
    }
  };
}
