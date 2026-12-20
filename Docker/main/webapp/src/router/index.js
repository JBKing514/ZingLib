import { createRouter, createWebHashHistory } from "vue-router";

const routes = [
  {
    path: "/",
    component: () => import("../layouts/MainLayout.vue"),
    children: [
      { path: "", redirect: "/dashboard" },
      { path: "dashboard", name: "dashboard", component: () => import("../views/DashboardPage.vue") },
      { path: "reader/:arcid", name: "reader", component: () => import("../views/ReaderPage.vue") },
      // ZING-36: the empty-reader wheel-tuning mode -- the SAME ReaderPage in
      // its demo branch (no arcid param: local sample pages, zero backend
      // reads). MainLayout recognises this name and always hides the app
      // chrome, exactly like the real reader does.
      { path: "reader-wheel-setup", name: "reader-wheel-setup", component: () => import("../views/ReaderPage.vue") },
      { path: "control", name: "control", redirect: { name: "tools", query: { tab: "tasks" } } },
      { path: "audit", name: "audit", redirect: { name: "tools", query: { tab: "tasks" } } },
      { path: "xp", name: "xp", component: () => import("../views/XpPage.vue") },
      { path: "tools", name: "tools", component: () => import("../views/ToolsPage.vue") },
      {
        path: "settings",
        component: () => import("../views/SettingsPage.vue"),
        children: [
          { path: "", redirect: { name: "settings-general" } },
          { path: "general", name: "settings-general", component: () => import("../views/settings/GeneralSettingsPage.vue") },
          { path: "data-clean", name: "settings-data-clean", component: () => import("../views/settings/DataCleanSettingsPage.vue") },
          { path: "search", name: "settings-search", component: () => import("../views/settings/SearchSettingsPage.vue") },
          { path: "reader", name: "settings-reader", component: () => import("../views/settings/ReaderSettingsPage.vue") },
          // ZING-9: API Keys + the docs-endpoint visibility switch. Sits after
          // the library tabs, directly before "other": it belongs to the API /
          // integration side of the instance, not to the reading experience.
          { path: "api-keys", name: "settings-api-keys", component: () => import("../views/settings/ApiKeySettingsPage.vue") },
          { path: "other", name: "settings-other", component: () => import("../views/settings/OtherSettingsPage.vue") },
          { path: "local-lib", name: "settings-local-lib", component: () => import("../views/settings/LocalLibSettingsPage.vue") },
        ],
      },
    ],
  },
  {
    path: "/login",
    name: "login",
    component: () => import("../views/AuthPage.vue"),
  },
  {
    path: "/:pathMatch(.*)*",
    redirect: "/dashboard",
  },
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  // ZING-19: the browser's OWN scroll restoration fights the app's anchor
  // logic. On an Android Back (or any hash/query change) it restores the
  // pixel offset saved on the old history entry -- a stale value from before
  // the preview relayout -- and yanks the dashboard's `window.scrollY` away
  // from the position the anchor restore just landed. Returning `false`
  // leaves scrolling entirely to the app (feed anchor / pixel memory), which
  // `main.js` reinforces with `history.scrollRestoration = "manual"`.
  scrollBehavior: () => false,
});
