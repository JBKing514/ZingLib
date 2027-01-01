import { ref } from "vue";
import { defineStore } from "pinia";

/**
 * ZING-33: open state of the single global changelog dialog.
 *
 * Same shape as `uploadDialogStore`: the dialog is mounted ONCE in App.vue,
 * while two unrelated entry points raise it -- the upgrade auto-detection
 * (which passes the version info it just fetched) and the settings page's
 * "Changelog" button (which passes nothing, so the dialog fetches the stamp
 * itself when it opens). Keeping the state in a store means neither entry
 * point needs to know the other exists.
 */
export const useChangelogDialogStore = defineStore("changelogDialog", () => {
  const open = ref(false);

  // The version info the opener already resolved (auto-detection). Null
  // means "the dialog must fetch it when it opens" (manual open).
  let pendingInfo = null;

  function openDialog(info = null) {
    pendingInfo = info && typeof info === "object" ? info : null;
    open.value = true;
  }

  function closeDialog() {
    open.value = false;
    pendingInfo = null;
  }

  /** Hand the opener's info to the dialog exactly once, then forget it. */
  function consumePendingInfo() {
    const info = pendingInfo;
    pendingInfo = null;
    return info;
  }

  return { open, openDialog, closeDialog, consumePendingInfo };
});