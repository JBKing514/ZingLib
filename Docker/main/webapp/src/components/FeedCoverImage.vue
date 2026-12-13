<template>
  <!-- decoding=async keeps the re-decode off the main thread: the cover window
       releases off-screen covers back to the placeholder, so a fast scroll back
       remounts them and the decode used to land as long tasks mid-scroll. -->
  <img
    :src="deferredKeys.has(coverKey) ? FEED_THUMB_PLACEHOLDER : String(item.thumb_url || '')"
    decoding="async"
  />
</template>

<script setup>
import { FEED_THUMB_PLACEHOLDER } from "../utils/feedCoverWindow";

defineProps({
  item: { type: Object, required: true },
  coverKey: { type: String, required: true },
  deferredKeys: { type: Set, required: true },
});
</script>
