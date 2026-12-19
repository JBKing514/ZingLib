<template>
  <v-card class="pa-4 mb-4">
    <div class="d-flex align-center justify-space-between flex-wrap ga-2 mb-2">
      <div class="text-subtitle-1 font-weight-medium">{{ t('settings.api_keys.title') }}</div>
      <div class="d-flex align-center ga-2">
        <v-btn
          v-if="isAdmin"
          size="small"
          :variant="showAll ? 'flat' : 'outlined'"
          :color="showAll ? 'primary' : undefined"
          @click="toggleShowAll"
        >{{ t('settings.api_keys.show_all') }}</v-btn>
        <v-btn size="small" color="primary" prepend-icon="mdi-key-plus" @click="openCreate">{{ t('settings.api_keys.create') }}</v-btn>
      </div>
    </div>
    <div class="text-caption text-medium-emphasis mb-3">{{ t('settings.api_keys.hint') }}</div>

    <v-progress-linear v-if="loading" indeterminate color="primary" class="mb-2" />

    <div v-if="!loading && !rows.length" class="text-body-2 text-medium-emphasis py-4 text-center">
      {{ t('settings.api_keys.empty') }}
    </div>

    <div v-for="row in rows" :key="row.key_id" class="api-key-row">
      <div class="api-key-main">
        <div class="d-flex align-center ga-2 flex-wrap">
          <span class="font-weight-medium">{{ row.name || '-' }}</span>
          <code class="api-key-prefix">{{ row.key_prefix }}…</code>
          <v-chip
            v-for="scope in row.scopes"
            :key="scope"
            size="x-small"
            :color="scopeChipColor(scope)"
            variant="tonal"
          >{{ scope }}</v-chip>
          <v-chip size="x-small" :color="statusChip(row).color" variant="outlined">{{ t(statusChip(row).label) }}</v-chip>
        </div>
        <div class="text-caption text-medium-emphasis mt-1">
          <span v-if="isAdmin && showAll && row.username">{{ row.username }} · </span>
          {{ t('settings.api_keys.col_created') }}: {{ fmt(row.created_at) }}
          <template v-if="row.last_used_at"> · {{ t('settings.api_keys.col_last_used') }}: {{ fmt(row.last_used_at) }}</template>
          <template v-if="row.expires_at"> · {{ t('settings.api_keys.col_expires') }}: {{ fmt(row.expires_at) }}</template>
        </div>
      </div>
      <div class="api-key-actions">
        <v-btn
          v-if="!row.revoked_at"
          size="small"
          variant="outlined"
          color="warning"
          @click="askRevoke(row)"
        >{{ t('settings.api_keys.revoke') }}</v-btn>
        <v-btn
          v-else
          size="small"
          variant="text"
          color="error"
          @click="askPurge(row)"
        >{{ t('settings.api_keys.purge') }}</v-btn>
      </div>
    </div>
  </v-card>

  <!-- Documentation endpoints visibility: a config value, so it rides the
       settings auto-saver like every other switch on this page. The switch
       writes PUT /api/config, which the guard keeps administrator-only, so
       the card shows for administrators only (review round 1: an ordinary
       user toggling it would answer 403). -->
  <v-card v-if="isAdmin" class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-1">{{ t('settings.api_keys.docs.title') }}</div>
    <div class="text-caption text-medium-emphasis mb-2">{{ t('settings.api_keys.docs.hint') }}</div>
    <v-switch
      :model-value="docsAnonymous"
      :label="t('settings.api_keys.docs.switch')"
      :messages="t('settings.api_keys.docs.switch_hint')"
      color="primary"
      inset
      hide-details="auto"
      persistent-hint
      @update:model-value="setDocsAnonymous"
    />
  </v-card>

  <!-- ZING-10: the OPDS access card. The root URL, the credential guide and
       the client instructions are useful to EVERY user, so the card renders
       for all roles; only the enable switch rides the config auto-saver,
       whose `PUT /api/config` write is administrator-gated (review round 1
       pattern from the docs card above). -->
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-1">{{ t('settings.api_keys.opds.title') }}</div>
    <div class="text-caption text-medium-emphasis mb-2">{{ t('settings.api_keys.opds.hint') }}</div>
    <div class="d-flex align-center ga-2 flex-wrap mb-2">
      <code class="opds-root-url">{{ opdsRootUrl }}</code>
      <v-btn
        size="small"
        variant="outlined"
        prepend-icon="mdi-content-copy"
        @click="copyOpdsRoot"
      >{{ t('settings.api_keys.opds.copy') }}</v-btn>
    </div>
    <v-switch
      v-if="isAdmin"
      :model-value="opdsEnabled"
      :label="t('settings.api_keys.opds.switch')"
      :messages="t('settings.api_keys.opds.switch_hint')"
      color="primary"
      inset
      hide-details="auto"
      persistent-hint
      @update:model-value="setOpdsEnabled"
    />
    <div class="text-body-2 mt-2">{{ t('settings.api_keys.opds.guide_key') }}</div>
    <ul class="opds-guide-list text-body-2 text-medium-emphasis">
      <li>{{ t('settings.api_keys.opds.guide_tachiyomi') }}</li>
      <li>{{ t('settings.api_keys.opds.guide_mihon') }}</li>
      <li>{{ t('settings.api_keys.opds.guide_panels') }}</li>
    </ul>
    <div class="text-caption text-medium-emphasis mt-2">{{ t('settings.api_keys.opds.note_progress') }}</div>
  </v-card>

  <!-- Create dialog -->
  <v-dialog v-model="createOpen" max-width="480" persistent>
    <v-card>
      <v-card-title class="text-h6">{{ t('settings.api_keys.dialog.title') }}</v-card-title>
      <v-card-text>
        <v-text-field
          v-model="form.name"
          :label="t('settings.api_keys.dialog.name')"
          :hint="t('settings.api_keys.dialog.name_hint')"
          persistent-hint
          variant="outlined"
          :disabled="creating"
          autocomplete="off"
        />
        <div class="text-body-2 mt-3 mb-1">{{ t('settings.api_keys.dialog.scopes') }}</div>
        <div class="d-flex ga-2 flex-wrap">
          <v-chip
            v-for="scope in scopeOptions"
            :key="scope.value"
            filter
            variant="outlined"
            :color="form.scopes.includes(scope.value) ? 'primary' : undefined"
            :prepend-icon="form.scopes.includes(scope.value) ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline'"
            :class="scope.value === 'admin' && !isAdmin ? 'api-key-scope-disabled' : ''"
            @click="toggleScope(scope.value)"
          >
            {{ scope.title }}
          </v-chip>
        </div>
        <div class="text-caption text-medium-emphasis mt-1">{{ t('settings.api_keys.dialog.scopes_hint') }}</div>
        <v-select
          v-model="form.expiresInDays"
          :items="expiryOptions"
          :label="t('settings.api_keys.dialog.expiry')"
          variant="outlined"
          class="mt-3"
          :disabled="creating"
        />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="creating" @click="createOpen = false">{{ t('settings.api_keys.dialog.cancel') }}</v-btn>
        <v-btn color="primary" :loading="creating" :disabled="!String(form.name || '').trim() || !form.scopes.length" @click="submitCreate">
          {{ t('settings.api_keys.dialog.submit') }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- One-time plaintext: shown once, copy it or lose it. -->
  <v-dialog v-model="plaintextOpen" max-width="520" persistent>
    <v-card>
      <v-card-title class="text-h6">{{ t('settings.api_keys.plaintext.title') }}</v-card-title>
      <v-card-text>
        <v-alert type="warning" variant="tonal" density="comfortable" class="mb-3">
          {{ t('settings.api_keys.plaintext.warning') }}
        </v-alert>
        <div class="plaintext-box" @click="copyPlaintext">
          <code>{{ plaintext }}</code>
          <v-icon size="18">mdi-content-copy</v-icon>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="outlined" prepend-icon="mdi-content-copy" @click="copyPlaintext">{{ t('settings.api_keys.plaintext.copy') }}</v-btn>
        <v-btn color="primary" @click="plaintextOpen = false">{{ t('settings.api_keys.plaintext.dismiss') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- Revoke / purge confirmation -->
  <v-dialog v-model="confirmOpen" max-width="420">
    <v-card>
      <v-card-title class="text-h6">{{ confirmTitle }}</v-card-title>
      <v-card-text class="text-body-2">{{ confirmText }}</v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="confirmOpen = false">{{ t('settings.api_keys.dialog.cancel') }}</v-btn>
        <v-btn :color="confirmPurge ? 'error' : 'warning'" :loading="confirmBusy" @click="submitConfirm">{{ t('settings.api_keys.confirm_yes') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script>
import { computed, onMounted, ref } from "vue";
import { createApiKey, listApiKeys, revokeApiKey } from "../../api";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";

const SCOPE_OPTIONS = [
  { value: "read", title: "read" },
  { value: "opds", title: "opds" },
  { value: "write", title: "write" },
  { value: "admin", title: "admin" },
];

const EXPIRY_OPTIONS = [
  { title: null, value: null },
  { title: 30, value: 30 },
  { title: 90, value: 90 },
  { title: 180, value: 180 },
  { title: 365, value: 365 },
];

export default {
  setup() {
    const settingsStore = useSettingsStore();
    const appStore = useAppStore();

    const t = settingsStore.t;
    const notify = settingsStore.notify;

    const isAdmin = computed(() => String(appStore.authUser?.role || "").toLowerCase() === "admin");
    const rows = ref([]);
    const loading = ref(false);
    const showAll = ref(false);

    const createOpen = ref(false);
    const creating = ref(false);
    const form = ref({ name: "", scopes: ["read"], expiresInDays: null });

    const plaintextOpen = ref(false);
    const plaintext = ref("");

    const confirmOpen = ref(false);
    const confirmBusy = ref(false);
    const confirmPurge = ref(false);
    const confirmRow = ref(null);

    // The store keeps `parseBool` internal, so the switch parses the stored
    // value here: config values arrive as text ("0"/"1"/"true"/...) and the
    // auto-saver writes them back the same way.
    const docsAnonymous = computed(() => {
      const raw = settingsStore.config?.DATA_UI_DOCS_ANONYMOUS;
      if (raw === true || raw === false) return raw;
      return ["true", "yes", "on", "1"].includes(String(raw ?? "").trim().toLowerCase());
    });

    // ZING-10: the OPDS root address is derived from the origin the user is
    // actually on (never a hardcoded host), so the copy button delivers a
    // URL that works from the machine it was copied on.
    const opdsRootUrl = computed(() => `${window.location.origin}/opds`);
    const opdsEnabled = computed(() => {
      const raw = settingsStore.config?.OPDS_ENABLED;
      if (raw === true || raw === false) return raw;
      return ["true", "yes", "on", "1"].includes(String(raw ?? "").trim().toLowerCase());
    });

    const scopeOptions = SCOPE_OPTIONS;

    const expiryOptions = computed(() =>
      EXPIRY_OPTIONS.map((it) => ({
        ...it,
        title: it.value === null ? t("settings.api_keys.dialog.expiry_never") : t("settings.api_keys.dialog.expiry_days", { days: it.value }),
      })),
    );

    const confirmTitle = computed(() =>
      confirmPurge.value ? t("settings.api_keys.purge_title") : t("settings.api_keys.revoke_title"),
    );
    const confirmText = computed(() =>
      confirmPurge.value
        ? t("settings.api_keys.purge_confirm", { name: confirmRow.value?.name || "-" })
        : t("settings.api_keys.revoke_confirm", { name: confirmRow.value?.name || "-" }),
    );

    function fmt(value) {
      if (!value) return "-";
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString();
    }

    function statusChip(row) {
      if (row.revoked_at) return { label: "settings.api_keys.status.revoked", color: "error" };
      if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
        return { label: "settings.api_keys.status.expired", color: "warning" };
      }
      return { label: "settings.api_keys.status.active", color: "success" };
    }

    function scopeChipColor(scope) {
      if (scope === "admin") return "deep-purple";
      if (scope === "write") return "orange";
      if (scope === "opds") return "teal";
      return "primary";
    }

    async function load() {
      loading.value = true;
      try {
        const res = await listApiKeys(showAll.value && isAdmin.value ? { include_all: true } : {});
        rows.value = Array.isArray(res?.items) ? res.items : [];
      } catch (e) {
        notify(String(e?.response?.data?.detail || e?.message || e), "warning");
      } finally {
        loading.value = false;
      }
    }

    function toggleShowAll() {
      showAll.value = !showAll.value;
      load().catch(() => null);
    }

    function openCreate() {
      form.value = { name: "", scopes: ["read"], expiresInDays: null };
      createOpen.value = true;
    }

    function toggleScope(scope) {
      // The backend refuses an `admin` scope from a non-administrator anyway;
      // not offering it is how the form stops asking for a guaranteed 403.
      if (scope === "admin" && !isAdmin.value) return;
      const cur = new Set(form.value.scopes);
      if (cur.has(scope)) cur.delete(scope);
      else cur.add(scope);
      form.value.scopes = SCOPE_OPTIONS.map((it) => it.value).filter((v) => cur.has(v));
    }

    async function submitCreate() {
      creating.value = true;
      try {
        const res = await createApiKey({
          name: String(form.value.name || "").trim(),
          scopes: form.value.scopes,
          expires_in_days: form.value.expiresInDays ?? null,
        });
        createOpen.value = false;
        plaintext.value = String(res?.plaintext_key || "");
        plaintextOpen.value = true;
        await load();
      } catch (e) {
        notify(String(e?.response?.data?.detail || e?.message || e), "warning");
      } finally {
        creating.value = false;
      }
    }

    // Review round 2: the delivered entry is plain HTTP, where
    // `navigator.clipboard` is undefined (not a secure context) -- the async
    // API alone left the copy button dead there. The click-driven fallback
    // writes through a throwaway textarea + `document.execCommand("copy")`
    // inside the click's activation window; when both paths fail the dialog
    // stays open and the plaintext remains selectable by hand.
    function legacyCopy(text) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
      return ok;
    }

    async function copyPlaintext() {
      const text = String(plaintext.value || "");
      if (!text) return;
      if (navigator.clipboard) {
        try {
          await navigator.clipboard.writeText(text);
          notify(t("settings.api_keys.plaintext.copied"), "success");
          return;
        } catch {
          // fall through to the click-driven legacy path
        }
      }
      if (legacyCopy(text)) {
        notify(t("settings.api_keys.plaintext.copied"), "success");
      } else {
        notify(t("settings.api_keys.plaintext.copy_failed"), "warning");
      }
    }

    function askRevoke(row) {
      confirmPurge.value = false;
      confirmRow.value = row;
      confirmOpen.value = true;
    }

    function askPurge(row) {
      confirmPurge.value = true;
      confirmRow.value = row;
      confirmOpen.value = true;
    }

    async function submitConfirm() {
      const row = confirmRow.value;
      if (!row) return;
      confirmBusy.value = true;
      try {
        await revokeApiKey(row.key_id, confirmPurge.value);
        confirmOpen.value = false;
        notify(confirmPurge.value ? t("settings.api_keys.purged_toast") : t("settings.api_keys.revoked_toast"), "success");
        await load();
      } catch (e) {
        notify(String(e?.response?.data?.detail || e?.message || e), "warning");
      } finally {
        confirmBusy.value = false;
      }
    }

    function setDocsAnonymous(on) {
      // The store's deep watcher on `config` turns this into an auto-saved
      // write exactly like the other switches on the settings page.
      settingsStore.config.DATA_UI_DOCS_ANONYMOUS = Boolean(on);
    }

    function setOpdsEnabled(on) {
      // Same auto-saver path as every other config switch on this page.
      settingsStore.config.OPDS_ENABLED = Boolean(on);
    }

    async function copyOpdsRoot() {
      // Same two-tier copy as the plaintext key: clipboard API where the
      // context allows it, click-driven execCommand fallback on plain HTTP.
      const text = String(opdsRootUrl.value || "");
      if (!text) return;
      if (navigator.clipboard) {
        try {
          await navigator.clipboard.writeText(text);
          notify(t("settings.api_keys.opds.copied"), "success");
          return;
        } catch {
          // fall through to the click-driven legacy path
        }
      }
      if (legacyCopy(text)) {
        notify(t("settings.api_keys.opds.copied"), "success");
      } else {
        notify(t("settings.api_keys.opds.copy_failed"), "warning");
      }
    }

    onMounted(() => {
      load().catch(() => null);
    });

    return {
      t,
      isAdmin,
      rows,
      loading,
      showAll,
      createOpen,
      creating,
      form,
      plaintextOpen,
      plaintext,
      confirmOpen,
      confirmBusy,
      confirmPurge,
      confirmTitle,
      confirmText,
      scopeOptions,
      expiryOptions,
      docsAnonymous,
      opdsRootUrl,
      opdsEnabled,
      fmt,
      statusChip,
      scopeChipColor,
      toggleShowAll,
      openCreate,
      toggleScope,
      submitCreate,
      copyPlaintext,
      askRevoke,
      askPurge,
      submitConfirm,
      setDocsAnonymous,
      setOpdsEnabled,
      copyOpdsRoot,
    };
  },
};
</script>

<style scoped>
.opds-root-url {
  font-size: 0.85em;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px dashed rgba(var(--v-border-color), calc(var(--v-border-opacity) + 0.1));
  word-break: break-all;
}
.opds-guide-list {
  margin: 4px 0 0 18px;
  padding: 0;
}
.api-key-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}
.api-key-main {
  flex: 1 1 auto;
  min-width: 0;
}
.api-key-actions {
  flex: 0 0 auto;
}
.api-key-prefix {
  font-size: 0.8em;
  opacity: 0.85;
}
.plaintext-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px dashed rgba(var(--v-border-color), calc(var(--v-border-opacity) + 0.1));
  cursor: pointer;
  word-break: break-all;
}
.api-key-scope-disabled {
  opacity: 0.45;
}
</style>
