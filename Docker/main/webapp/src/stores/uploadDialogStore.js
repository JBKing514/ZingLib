import { ref } from "vue";
import { defineStore } from "pinia";

/**
 * One shared upload dialog for the whole app.
 *
 * The file manager, the empty-library CTA and the setup wizard all open the
 * same picker with a library-relative destination. Keeping the open state in a
 * store means the dialog can be mounted once (in App.vue) instead of being
 * duplicated in every entry point, and a successful import can notify whoever
 * opened it without coupling those components together.
 */
export const useUploadDialogStore = defineStore("uploadDialog", () => {
  const open = ref(false);
  const targetPath = ref("");

  let onUploaded = null;

  function openDialog(path = "", callback = null) {
    targetPath.value = String(path || "");
    onUploaded = typeof callback === "function" ? callback : null;
    open.value = true;
  }

  function closeDialog() {
    open.value = false;
    onUploaded = null;
  }

  function notifyUploaded() {
    if (typeof onUploaded === "function") onUploaded();
  }

  return { open, targetPath, openDialog, closeDialog, notifyUploaded };
});
