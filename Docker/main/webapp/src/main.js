import "@mdi/font/css/materialdesignicons.css";
import { createApp } from "vue";
import { createVuetify } from "vuetify";
import "vuetify/styles";
import App from "./App.vue";
import { router } from "./router";
import { createPinia } from "pinia";
import MetricCard from "./components/MetricCard.vue";
import ServiceChip from "./components/ServiceChip.vue";
import { registerSW } from "virtual:pwa-register";
import { buildInitialThemes } from "./utils/themePalette";

// ZING-19: take over native scroll restoration before the app mounts. The
// router already answers `scrollBehavior: () => false`; this switches the
// browser's OWN history scroll restoration off as well, so an Android Back
// onto a `?pv=` / dashboard entry never restores the stale pixel offset the
// old history entry saved. The feed's anchor / pixel memory is the single
// source of "where the list stays".
if (typeof window !== "undefined" && window.history && "scrollRestoration" in window.history) {
  window.history.scrollRestoration = "manual";
}

// Every theme -- eight presets plus custom, each in light / dark / dark-OLED --
// is built by `utils/themePalette.js` with complete Vuetify 4 semantic colours
// and variables. Registering them here (instead of a partial inline set) is
// what stops Vuetify's `computedThemes` from merging the default light/dark
// themes underneath and leaking `#c8c8c8` surface-variants and the white
// elevation overlay into dark mode.
const vuetify = createVuetify({
  theme: {
    defaultTheme: "modernLight",
    themes: buildInitialThemes(),
  },
});

const app = createApp(App);
const pinia = createPinia();
app.component("MetricCard", MetricCard);
app.component("ServiceChip", ServiceChip);
app.use(pinia).use(router).use(vuetify).mount("#app");

registerSW({
  immediate: true,
});
