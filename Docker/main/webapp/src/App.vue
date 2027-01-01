<template>
  <v-app>
    <auth-gate
      :logo="brandLogo"
      :t="t"
    />
    <setup-wizard :t="t" />
    <local-upload-dialog />
    <changelog-dialog />

    <RouterView />


    <v-snackbar
      v-model="toast.show"
      :color="toast.color"
      timeout="3000"
      :z-index="99999"
      :content-class="toastContentClass"
    >{{ toast.text }}</v-snackbar>
  </v-app>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { storeToRefs } from "pinia";
import AuthGate from "./components/AuthGate.vue";
import SetupWizard from "./components/SetupWizard.vue";
import LocalUploadDialog from "./components/tools/LocalUploadDialog.vue";
import ChangelogDialog from "./components/ChangelogDialog.vue";
import { useLayoutStore } from "./stores/layoutStore";
import { useDashboardStore } from "./stores/dashboardStore";
import { useControlStore } from "./stores/controlStore";
import { useAuditStore } from "./stores/auditStore";
import { useXpStore } from "./stores/xpStore";
import { useSettingsStore } from "./stores/settingsStore";
import { useAppStore } from "./stores/appStore";
import { useToastStore } from "./stores/useToastStore";
import { useChangelogDialogStore } from "./stores/changelogDialogStore";
import { useThemeManager } from "./composables/useThemeManager";
import { useDualScreen } from "./composables/useDualScreen";
import { useOcclusionDock } from "./composables/useOcclusionDock";
import { formatDateMinute, formatDateTime } from "./utils/helpers";
import { pathSettingsMap, settingsPathMap } from "./settingsTabs";
import { cancelTagReapply, getTagReapplyStatus, getTasks, getVisualTaskStatus, stopTask, stopVisualTask } from "./api";
import {
  defaultStorage,
  fetchVersionInfo,
  readSeenVersion,
  shouldAutoOpen,
  versionKeyOf,
  writeSeenVersion,
} from "./utils/appVersion";
import {
  BG_POLL_WAKE_EVENT,
  TASK_ACTIVE_STATUSES,
  createBackgroundPollChannel,
  isTagReapplyActive,
  isVisualTaskActive,
} from "./utils/appBackgroundPoll";
// Served from `public/ico/` so the PWA manifest and the in-app chrome share it.
const brandLogo = "/ico/ZingLibLogo_128.png";

const router = useRouter();
const route = useRoute();
const layoutStore = useLayoutStore();
const dashboardStore = useDashboardStore();
const { privateMode } = storeToRefs(dashboardStore);

const controlStore = useControlStore();
const auditStore = useAuditStore();
const xpStore = useXpStore();
const settingsStore = useSettingsStore();
const appStore = useAppStore();
const toastStore = useToastStore();

// ZING-48: the dual-pane / hinge probe starts at the APP root, not behind the
// auth gate -- the login screen and the setup wizard sit on the same physical
// hinge and need the geometry (and the `duo-occluded` class) before any
// layout mounts. The composable is a singleton: MainLayout's call later only
// re-reads this state.
useDualScreen();
const { dockClass: toastDockClass } = useOcclusionDock({ defaultSide: "left" });
const toastContentClass = computed(() => (
  toastDockClass.value ? `app-toast-snackbar ${toastDockClass.value}` : "app-toast-snackbar"
));

const {
  updateViewportFlags,
  onWindowScroll,
  clearTouchPreviewTimer,
  resetHomeFeed,
  bindHomeInfiniteScroll,
  clearHomeObserver,
} = dashboardStore;

const {
  config,
  settingsTab,
  llmReady,
} = storeToRefs(settingsStore);



const {
  showAuthGate: authGateOpen,
  authReady,
  showSetupWizard,
} = storeToRefs(appStore);

const toast = toastStore;
const changelogDialogStore = useChangelogDialogStore();
let authRequiredListener = null;
let windowScrollListener = null;
let windowResizeListener = null;
let visibilityListener = null;
let backgroundPollWakeListener = null;
let mainScrollEl = null;
let lastVisualErrorSeq = 0;
let appInitialized = false;
// ZING-33: the upgrade check runs at most once per page load (the gate /
// wizard state transitions below re-arm it, the flag stops a re-check after
// a login -> logout -> login round trip from popping twice).
let changelogChecked = false;

/**
 * ZING-33: the version-upgrade changelog check.
 *
 * Runs only once the user is ON the main interface (auth ready, gate and
 * setup wizard both closed) -- never over the login screen or the first-run
 * wizard. A first-use browser records the current identity silently instead
 * of popping; only a PRIOR record that differs triggers the dialog, and the
 * dialog itself writes the new identity when the user confirms it.
 */
async function runChangelogUpgradeCheck() {
  if (changelogChecked) return;
  changelogChecked = true;
  const info = await fetchVersionInfo();
  // Network / payload failure: silent skip, nothing blocks the app.
  if (!info) return;
  const storage = defaultStorage();
  const currentKey = versionKeyOf(info);
  const seenKey = readSeenVersion(storage);
  if (!seenKey) {
    writeSeenVersion(storage, currentKey);
    return;
  }
  if (shouldAutoOpen(seenKey, currentKey)) {
    changelogDialogStore.openDialog(info);
  }
}

watch(
  () => [authGateOpen.value, showSetupWizard.value, authReady.value],
  ([gateOpen, wizardOpen, ready]) => {
    if (!ready || gateOpen || wizardOpen) return;
    runChangelogUpgradeCheck();
  },
  { immediate: true },
);

// ZING-18: the three background status endpoints no longer run two
// unconditional 2.5s intervals (~36 requests / 30s on an idle page). Each
// poll group is one adaptive channel: hidden pauses it, an idle round backs
// off 15s -> 30s, an active round (or a manual trigger's wake) keeps the
// responsive 2.5s cadence. Function declarations below hoist, so the channels
// can reference the poll runners before their source position.
const taskPollChannel = createBackgroundPollChannel({ run: runTaskStatusPoll });
const visualPollChannel = createBackgroundPollChannel({ run: runVisualStatusPoll });

async function runTaskStatusPoll() {
  // Both endpoints in one round; either one active keeps the channel hot.
  // `allSettled`: one failing request must not sink the other's answer.
  const results = await Promise.allSettled([pollTaskNotices(), pollTagReapply()]);
  return results.some((x) => x.status === "fulfilled" && x.value === true);
}

function runVisualStatusPoll() {
  return pollVisualTaskStatus();
}

function isPageHidden() {
  return typeof document !== "undefined"
    && (document.hidden === true || document.visibilityState === "hidden");
}

function onBackgroundVisibilityChange() {
  if (isPageHidden()) {
    taskPollChannel.pause();
    visualPollChannel.pause();
  } else {
    // resume() refreshes once immediately and reschedules by the result;
    // it is a no-op unless the channel is actually paused, so repeated
    // visible events cannot stack rounds.
    taskPollChannel.resume();
    visualPollChannel.resume();
  }
}

function onBackgroundPollWake() {
  taskPollChannel.wake();
  visualPollChannel.wake();
}

function stopVisualTaskMonitor() {
  visualPollChannel.stop();
}

function stopTaskNoticeMonitor() {
  taskPollChannel.stop();
}

function t(key, vars = {}) {
  return layoutStore.t(key, vars);
}

function notify(text, color = "success") {
  toastStore.open(text, color);
}

function visualTaskText(status = {}) {
  const table = String(status?.table || "");
  const current = Math.max(0, Number(status?.current || 0));
  const total = Math.max(current, Number(status?.total || 0));
  if (table === "works") return t("notice.visual_task.works_running", { current, total });
  return t("notice.visual_task.idle");
}

function taskNoticeTitle(task) {
  return t("notice.task.title", { task: String(task || "") || "-" });
}

function taskNoticeText(task = {}) {
  const taskName = String(task?.task || "").trim() || "-";
  const shortId = String(task?.task_id || "").slice(0, 8) || "-";
  return t("notice.task.running", { task: taskName, id: shortId });
}

function clearStaleTaskNotices(runningTaskIds = new Set()) {
  for (const n of layoutStore.notices || []) {
    const type = String(n?.type || "");
    if (!type.startsWith("task_running_")) continue;
    const id = type.slice("task_running_".length);
    if (!runningTaskIds.has(id)) {
      layoutStore.dismissNotice(n.id);
    }
  }
}

async function pollTaskNotices() {
  try {
    const data = await getTasks();
    const all = Array.isArray(data?.tasks) ? data.tasks : [];
    // The unified active set (ZING-18): the notices AND the channel's active
    // answer read the same statuses, so "something is running" can never mean
    // two different things.
    const running = all.filter((x) => TASK_ACTIVE_STATUSES.includes(String(x?.status || "")));
    const runningIds = new Set(running.map((x) => String(x?.task_id || "")).filter(Boolean));
    clearStaleTaskNotices(runningIds);
    for (const task of running) {
      const tid = String(task?.task_id || "").trim();
      if (!tid) continue;
      const stopping = ["stopping", "cancelling"].includes(String(task?.status || ""));
      layoutStore.pushNotice(`task_running_${tid}`, taskNoticeTitle(task?.task), taskNoticeText(task), {
        actionLabel: stopping ? "" : t("notice.task.stop_action"),
        onAction: stopping
          ? null
          : async () => {
              try {
                await stopTask(tid);
                notify(t("notice.task.stop_toast"), "warning");
              } catch (e) {
                notify(String(e?.response?.data?.detail || e), "warning");
              }
            },
      });
    }
    return running.length > 0;
  } catch {
    // ignore task polling errors -- an unreachable endpoint is an idle round,
    // never a channel stopper.
    return false;
  }
}

function startTaskNoticeMonitor() {
  taskPollChannel.start();
}

// The tag re-apply job is server-side, so it keeps running after the user
// leaves the settings page. Surfacing it here (rather than only inside that
// page's dialog) is what makes "continue in the background" observable.
const TAG_REAPPLY_NOTICE = "local_tag_reapply";

async function pollTagReapply() {
  try {
    const st = await getTagReapplyStatus();
    if (!isTagReapplyActive(st)) {
      layoutStore.dismissNoticeType(TAG_REAPPLY_NOTICE);
      return false;
    }
    const done = Number(st?.processed || 0);
    const total = Number(st?.total || 0);
    const stopping = String(st?.status || "") === "cancelling";
    layoutStore.pushNotice(
      TAG_REAPPLY_NOTICE,
      t("notice.tag_reapply.title"),
      t("notice.tag_reapply.running", { done, total }),
      {
        actionLabel: stopping ? "" : t("notice.tag_reapply.cancel_action"),
        onAction: stopping
          ? null
          : async () => {
              try {
                await cancelTagReapply();
                notify(t("notice.tag_reapply.cancel_toast"), "warning");
              } catch (e) {
                notify(String(e?.response?.data?.detail || e), "warning");
              }
            },
      }
    );
    return true;
  } catch {
    // ignore status polling errors
    return false;
  }
}

async function pollVisualTaskStatus() {
  try {
    const res = await getVisualTaskStatus();
    const status = res?.status || {};
    const errSeq = Number(status?.last_error_seq || 0);
    if (Number.isFinite(errSeq) && errSeq > lastVisualErrorSeq) {
      lastVisualErrorSeq = errSeq;
      const reason = String(status?.last_error_message || "unknown").trim();
      const table = String(status?.last_error_table || "").trim();
      const item = String(status?.last_error_item || "").trim();
      const tb = String(status?.last_error_traceback || "").trim();
      const lines = [
        table ? `table: ${table}` : "",
        item ? `item: ${item}` : "",
        reason ? `reason: ${reason}` : "",
        tb ? `traceback:\n${tb}` : "",
      ].filter(Boolean);
      const text = lines.join("\n\n").slice(0, 6000);
      layoutStore.pushNotice("visual_task_error", t("notice.visual_task.fail_title"), text);
      notify(t("notice.visual_task.fail_toast", { reason: reason || "unknown" }), "warning");
    }

    if (status?.stopped_by_user) {
      layoutStore.dismissNoticeType("visual_task");
      const hasStoppedNotice = (layoutStore.notices || []).some((x) => x.type === "visual_task_stopped");
      if (!hasStoppedNotice) {
        layoutStore.pushNotice("visual_task_stopped", t("notice.visual_task.title"), t("notice.visual_task.stopped"));
      }
      return false;
    }
    if (isVisualTaskActive(status)) {
      layoutStore.dismissNoticeType("visual_task_stopped");
      layoutStore.pushNotice("visual_task", t("notice.visual_task.title"), visualTaskText(status), {
        actionLabel: t("notice.visual_task.stop_action"),
        onAction: async () => {
          try {
            await stopVisualTask();
            notify(t("notice.visual_task.stop_toast"), "warning");
            layoutStore.dismissNoticeType("visual_task");
            layoutStore.pushNotice("visual_task_stopped", t("notice.visual_task.title"), t("notice.visual_task.stopped"));
          } catch (e) {
            notify(String(e?.response?.data?.detail || e), "warning");
          }
        },
      });
      return true;
    }
    layoutStore.dismissNoticeType("visual_task");
    if (status?.running && status?.phase === "idle") {
      layoutStore.dismissNoticeType("visual_task_stopped");
    }
    // A running-but-idle worker is NOT active (ZING-18): enabling it once
    // must not pin the channel at high frequency forever.
    return false;
  } catch {
    // ignore status polling errors
    return false;
  }
}

function startVisualTaskMonitor() {
  visualPollChannel.start();
}

function formatDateTimeByUi(value) {
  return formatDateTime(value, layoutStore.lang, config.value.DATA_UI_TIMEZONE);
}

function formatDateMinuteByUi(value) {
  return formatDateMinute(value, layoutStore.lang, config.value.DATA_UI_TIMEZONE);
}

// A tab target is either a plain path or a location object: the sidebar's home
// entries all live on /dashboard and carry their sub-tab in `?local_tab=`, so a
// bare path comparison would think "history -> library" needs no navigation.
function sameLocation(target) {
  const to = typeof target === "string" ? { path: target } : (target || {});
  if (String(route.path || "") !== String(to.path || "")) return false;
  const want = String(to.query?.[layoutStore.HOME_TAB_QUERY_KEY] || "");
  if (!want) return true;
  return String(route.query?.[layoutStore.HOME_TAB_QUERY_KEY] || "") === want;
}

function goToLocation(target) {
  const to = typeof target === "string" ? { path: target } : (target || {});
  if (sameLocation(to)) return;
  router.push(to).catch(() => null);
}

layoutStore.init({
  navigate: goToLocation,
  logout: async () => {
    appInitialized = false;
    await appStore.logoutNow();
  },
});

dashboardStore.init({
  configRef: config,
  getConfig: () => config.value,
  getLang: () => layoutStore.lang,
  getTab: () => layoutStore.tab,
  getRail: () => layoutStore.rail,
  t,
  notify,
  formatDateMinute: formatDateMinuteByUi,
});


auditStore.init({
  t,
  notify,
  formatDateTime: formatDateTimeByUi,
});

controlStore.init({
  t,
  notify,
  formatDateTime: formatDateTimeByUi,
});

xpStore.init({
  t,
  getLang: () => layoutStore.lang,
});

settingsStore.init({
  t,
  setLang: layoutStore.setLangValue,
});

appStore.init({
  t,
  afterAuthOk: async () => {
    await initializeAppData();
    if (appStore.isRecoveryMode) {
      router.push("/settings/general");
    }
  },
  afterLogout: () => {
    appInitialized = false;
    controlStore.stopControlPolling();
    stopVisualTaskMonitor();
    stopTaskNoticeMonitor();
  },
});

const { initTheme, stopTheme } = useThemeManager(config, privateMode);

async function initializeAppData() {
  if (appInitialized) return;
  appInitialized = true;
  await Promise.all([
    settingsStore.loadConfigData(),
    controlStore.loadDashboard(),
    resetHomeFeed(),
    settingsStore.loadModelStatus(),
  ]);
  startVisualTaskMonitor();
  startTaskNoticeMonitor();
  await nextTick();
  bindHomeInfiniteScroll();
}

watch(
  () => layoutStore.tab,
  (next) => {
    onWindowScroll();
    if (String(route.path || "").startsWith("/login")) return;
    if (route.name === "reader") return;
    const target = layoutStore.pathForTab(next);
    const inSettings = String(route.path || "").startsWith("/settings");
    if (!(next === "settings" && inSettings) && !sameLocation(target)) {
      router.push(target).catch(() => null);
    }
  },
);

// The dashboard owns `homeTab` (the rail, the reader's restore path and the URL
// all change it), so mirror it back into the sidebar's target. Without this,
// coming back to the local library after browsing history would land on history
// again.
watch(
  () => dashboardStore.homeTab,
  (next) => layoutStore.setHomeTab(next),
);

watch(
  () => route.path,
  (pathname) => {
    if (String(pathname || "").startsWith("/login")) return;
    if (String(pathname || "").startsWith("/reader")) return;
    const nextTab = layoutStore.routeToTab(pathname || "");
    if (layoutStore.tab !== nextTab) layoutStore.tab = nextTab;
    if (nextTab === "settings") {
      const seg = String(pathname || "").split("/")[2] || "general";
      // ZING-25: only a segment the tab bar actually knows mirrors into
      // settingsTab. An unknown segment used to fall back to `general` here,
      // and the tab watcher below turned that fallback into a push -- the
      // two-click API Keys bug. Everything else under /settings is already
      // handled by the router's own redirect/catch-all, so there is nothing
      // left to mirror.
      const knownTab = pathSettingsMap[seg];
      if (knownTab) settingsTab.value = knownTab;
    }
  },
  { immediate: true },
);

watch(settingsTab, (next) => {
  if (layoutStore.tab !== "settings") return;
  const seg = settingsPathMap[next] || "general";
  const target = `/settings/${seg}`;
  if (route.path !== target) router.push(target).catch(() => null);
});

// Private mode is a whole-app tonal shift, so it is applied as one class on the
// root rather than threaded through every component. `immediate` matters: the
// mode can already be on when this mounts (a hot reload, or a route kept alive).
watch(
  () => dashboardStore.privateMode,
  (on) => {
    if (typeof document === "undefined") return;
    const root = document.getElementById("app");
    if (!root) return;
    root.classList.toggle("zgl-private-mode", on === true);
  },
  { immediate: true },
);

onMounted(async () => {
  initTheme();
  try {
    updateViewportFlags();
    onWindowScroll();
    if (typeof window !== "undefined") {
      windowScrollListener = () => onWindowScroll();
      windowResizeListener = () => updateViewportFlags();
      window.addEventListener("scroll", windowScrollListener, { passive: true });
      window.addEventListener("resize", windowResizeListener);
      mainScrollEl = document?.querySelector?.(".v-main") || null;
      if (mainScrollEl) {
        mainScrollEl.addEventListener("scroll", windowScrollListener, { passive: true });
      }
    }
    await appStore.bootstrap();
    if (typeof window !== "undefined") {
      authRequiredListener = () => appStore.onAuthRequiredEvent();
      window.addEventListener("zgl-auth-required", authRequiredListener);
      backgroundPollWakeListener = () => onBackgroundPollWake();
      window.addEventListener(BG_POLL_WAKE_EVENT, backgroundPollWakeListener);
    }
    if (typeof document !== "undefined") {
      // ZING-18: hidden pauses both channels (zero background requests),
      // visible resumes with one immediate refresh. Paired removal below
      // uses the same listener reference and no capture option, so the
      // DOM spec's (type, callback, capture) triple matches on unmount.
      visibilityListener = () => onBackgroundVisibilityChange();
      document.addEventListener("visibilitychange", visibilityListener);
    }
    if (authReady.value && !authGateOpen.value) {
      await initializeAppData();
    }
  } catch (e) {
    notify(String(e), "error");
  }
});

onBeforeUnmount(() => {
  stopTheme();
  controlStore.stopControlPolling();
  stopVisualTaskMonitor();
  stopTaskNoticeMonitor();
  auditStore.stopLogTailPolling();
  xpStore.clearXpTimer();
  clearTouchPreviewTimer();
  clearHomeObserver();
  if (typeof window !== "undefined" && authRequiredListener) {
    window.removeEventListener("zgl-auth-required", authRequiredListener);
    authRequiredListener = null;
  }
  if (typeof window !== "undefined" && backgroundPollWakeListener) {
    window.removeEventListener(BG_POLL_WAKE_EVENT, backgroundPollWakeListener);
    backgroundPollWakeListener = null;
  }
  if (visibilityListener) {
    document.removeEventListener("visibilitychange", visibilityListener);
    visibilityListener = null;
  }
  if (typeof window !== "undefined" && windowScrollListener) {
    window.removeEventListener("scroll", windowScrollListener);
    if (mainScrollEl) {
      mainScrollEl.removeEventListener("scroll", windowScrollListener);
      mainScrollEl = null;
    }
    windowScrollListener = null;
  }
  if (typeof window !== "undefined" && windowResizeListener) {
    window.removeEventListener("resize", windowResizeListener);
    windowResizeListener = null;
  }
});
</script>

<style scoped>
:global(.app-toast-snackbar) {
  z-index: 99999 !important;
}
</style>

<style src="./styles/app.css"></style>
