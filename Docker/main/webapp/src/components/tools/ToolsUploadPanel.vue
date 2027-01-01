<template>
  <!-- Thin entry point. The picker itself is the app-wide LocalUploadDialog,
       mounted once in App.vue; this button only supplies the destination. -->
  <div class="d-flex align-center ga-2 flex-wrap mb-3">
    <v-btn
      color="primary"
      variant="flat"
      size="small"
      prepend-icon="mdi-folder-upload-outline"
      @click="triggerUpload"
    >
      {{ t("tools.upload.pick") }}
    </v-btn>
    <span class="text-caption text-medium-emphasis">{{ t("tools.upload.dest_hint", { path: destLabel }) }}</span>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { useLayoutStore } from "../../stores/layoutStore";
import { useUploadDialogStore } from "../../stores/uploadDialogStore";

const props = defineProps({
  // Library-relative directory the user is currently browsing in the file
  // manager. Uploads land here; "" means the library root.
  targetPath: { type: String, default: "" },
});

const emit = defineEmits(["uploaded"]);

const layoutStore = useLayoutStore();
const dialog = useUploadDialogStore();

const destLabel = computed(() => (props.targetPath ? `/${props.targetPath}` : "/"));

function t(key, vars = {}) {
  return layoutStore.t(key, vars);
}

function triggerUpload() {
  dialog.openDialog(props.targetPath, () => emit("uploaded"));
}
</script>
