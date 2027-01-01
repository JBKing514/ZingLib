<template>
  <!-- ZING-48 review round: the per-page safe area -- under a hinge
       band the whole column lives in the left screen with symmetric margins. -->
  <div class="settings-safe">
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('dashboard.health') }}</div>
    <v-row>
      <v-col cols="12" md="12">
        <div class="text-body-2 text-medium-emphasis mb-2">{{ t('settings.source', { chain: configMeta.sources || 'db > json > env' }) }}</div>
        <div class="d-flex align-center ga-2 flex-wrap">
          <v-chip :color="dbConnState.color" variant="tonal">{{ dbConnState.label }}</v-chip>
          <v-btn size="small" variant="outlined" color="primary" :loading="dbHealthLoading" @click="refreshDbHealth">{{ t('common.refresh') }}</v-btn>
        </div>
      </v-col>
      <v-col v-if="limitedModeMessages.length" cols="12" md="12">
        <v-alert type="warning" variant="tonal">{{ t('settings.limited_mode.title') }} {{ limitedModeMessages.join(' / ') }}</v-alert>
      </v-col>
    </v-row>
  </v-card>

  <!-- Shown only while the shipped database credentials are still in effect.
       The backend decides that from the resolved config (`meta.security_defaults`)
       because a banner that is always on is a banner nobody reads; it is an
       error, not a warning, precisely because it is rare and actionable. -->
  <v-alert v-if="securityDefaults.in_use" closable type="error" variant="tonal" class="mb-4">
    <div class="text-subtitle-2 font-weight-medium mb-1">{{ t('settings.security.password_risky_title') }}</div>
    <div>{{ t('settings.security.password_reminder') }}</div>
    <div v-if="securityDefaultFields" class="text-caption mt-1">
      {{ t('settings.security.password_default_fields', { fields: securityDefaultFields }) }}
    </div>
  </v-alert>

  <v-dialog v-model="unlockDialog" max-width="400">
    <v-card class="pa-4">
      <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('settings.unlock.dialog_title') }}</div>
      <v-text-field v-model="unlockPassword" :label="t('settings.unlock.password')" type="password" autocomplete="new-password" variant="outlined" />
      <div class="d-flex justify-end ga-2">
        <v-btn variant="text" @click="cancelUnlock">{{ t('settings.unlock.cancel') }}</v-btn>
        <v-btn color="primary" :loading="unlockLoading" @click="confirmUnlock">{{ t('settings.unlock.confirm') }}</v-btn>
      </div>
    </v-card>
  </v-dialog>

  <!-- Change password: gate first, then the new value. The two pages are not a
       flourish -- asking for the new password before proving the old one lets a
       typo in the *old* field be reported as a mismatch in the *new* one, which
       sends the user looking in the wrong place.

       The gate has a second mode. Someone who can reach this dialog but cannot
       recall the password still has a recovery code, so ticking "forgot" swaps
       the gate field from "current password" to "recovery code": the code is
       burned on use and the password is rewritten without the old one. The
       switch is only offered on the gate page because it changes what the gate
       *is*, not what the new password is. -->
  <v-dialog v-model="passwordDialog" max-width="440" persistent>
    <v-card>
      <v-card-title class="text-h6">{{ t('auth.profile.change_password') }}</v-card-title>
      <v-card-text>
        <template v-if="passwordStep === 'verify'">
          <v-text-field
            v-if="!passwordUseRecovery"
            v-model="passwordOld"
            :label="t('auth.profile.old_password')"
            type="password"
            autocomplete="current-password"
            variant="outlined"
            :disabled="passwordBusy"
          />
          <v-text-field
            v-else
            v-model="passwordOld"
            :label="t('auth.profile.recovery_code')"
            autocomplete="one-time-code"
            variant="outlined"
            :disabled="passwordBusy"
            prepend-inner-icon="mdi-lifebuoy"
            :hint="t('auth.profile.recovery_code_hint')"
            persistent-hint
          />
          <v-checkbox
            v-model="passwordUseRecovery"
            :label="t('auth.profile.forgot_password')"
            density="compact"
            hide-details
            :disabled="passwordBusy"
            class="mt-2"
            @update:model-value="onForgotToggle"
          />
        </template>
        <template v-else>
          <v-alert v-if="passwordUseRecovery" type="warning" variant="tonal" density="comfortable" class="mb-3">
            {{ t('auth.profile.recovery_code_warning') }}
          </v-alert>
          <v-text-field v-model="passwordNew" :label="t('auth.profile.new_password')" type="password" autocomplete="new-password" variant="outlined" :disabled="passwordBusy" />
          <v-text-field v-model="passwordNew2" :label="t('auth.profile.new_password_confirm')" type="password" autocomplete="new-password" variant="outlined" class="mt-2" :disabled="passwordBusy" />
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="passwordBusy" @click="closePasswordDialog">{{ t('settings.unlock.cancel') }}</v-btn>
        <v-btn
          v-if="passwordStep === 'verify'"
          color="primary"
          :loading="passwordBusy"
          :disabled="!passwordOld"
          @click="verifyPasswordStep"
        >{{ t('auth.profile.next') }}</v-btn>
        <v-btn
          v-else
          color="primary"
          :loading="passwordBusy"
          :disabled="!passwordNew || !passwordNew2"
          @click="submitPasswordChange"
        >{{ t('auth.profile.done') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="renameDialog" max-width="440" persistent>
    <v-card>
      <v-card-title class="text-h6">{{ t('auth.profile.update_username') }}</v-card-title>
      <v-card-text>
        <v-text-field v-model="renamePassword" :label="t('auth.profile.confirm_gate')" type="password" autocomplete="current-password" variant="outlined" :disabled="renameBusy" />
        <v-text-field v-model="renameNewName" :label="t('auth.profile.new_username')" variant="outlined" class="mt-2" :disabled="renameBusy" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="renameBusy" @click="closeRenameDialog">{{ t('settings.unlock.cancel') }}</v-btn>
        <v-btn color="primary" :loading="renameBusy" :disabled="!renamePassword || !renameNewName" @click="submitRename">{{ t('auth.profile.done') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="deleteDialog" max-width="460" persistent>
    <v-card>
      <v-card-title class="text-h6">{{ t('auth.profile.delete_account') }}</v-card-title>
      <v-card-text>
        <v-alert type="error" variant="tonal" density="comfortable" class="mb-3">{{ t('auth.profile.delete_warning') }}</v-alert>
        <v-text-field v-model="deletePassword" :label="t('auth.profile.confirm_gate')" type="password" autocomplete="current-password" variant="outlined" :disabled="deleteBusy" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="deleteBusy" @click="closeDeleteDialog">{{ t('settings.unlock.cancel') }}</v-btn>
        <v-btn color="error" :loading="deleteBusy" :disabled="!deletePassword" @click="submitDelete">{{ t('auth.profile.delete_account') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- The unlock switch sits directly on top of the danger zone it governs.
       It has to stay *outside* the .danger-zone wrapper: that wrapper disables
       pointer events while locked, so a switch placed inside would be unable to
       ever unlock itself again. -->
  <v-card class="pa-4 mb-2">
    <div class="d-flex align-center justify-space-between">
      <div class="text-subtitle-1 font-weight-medium">{{ t('settings.unlock.title') }}</div>
      <v-switch v-model="settingsUnlocked" :color="settingsUnlocked ? 'orange' : 'blue'" inset hide-details @update:model-value="onUnlockChange" />
    </div>
  </v-card>

  <div class="danger-zone" :class="{ 'danger-zone-locked': !settingsUnlocked }">
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3 text-warning">{{ t('settings.danger_zone.title') }}</div>
    <v-alert type="info" variant="tonal" density="comfortable" class="mb-3">{{ t('settings.pg.gate_hint') }}</v-alert>
    <v-row>
      <v-col cols="12" md="4"><v-text-field v-model="config.POSTGRES_HOST" :label="t('settings.pg.host')" variant="outlined" density="compact" color="primary" hide-details :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
      <v-col cols="12" md="2"><v-text-field v-model="config.POSTGRES_PORT" :label="t('settings.pg.port')" type="number" variant="outlined" density="compact" color="primary" hide-details :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
      <v-col cols="12" md="3"><v-text-field v-model="config.POSTGRES_DB" :label="t('settings.pg.db')" variant="outlined" density="compact" color="primary" hide-details :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
      <v-col cols="12" md="3"><v-text-field v-model="config.POSTGRES_USER" :label="t('settings.pg.user')" variant="outlined" density="compact" color="primary" hide-details :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
      <v-col cols="12" md="6"><v-text-field v-model="config.POSTGRES_PASSWORD" :label="t('settings.pg.password')" type="password" autocomplete="new-password" :placeholder="t('settings.secret.keep')" :hint="secretHint('POSTGRES_PASSWORD')" persistent-hint variant="outlined" density="compact" color="primary" :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
      <v-col cols="12" md="6"><v-select v-model="config.POSTGRES_SSLMODE" :items="['disable','allow','prefer','require','verify-ca','verify-full']" :label="t('settings.pg.sslmode')" variant="outlined" density="compact" color="primary" hide-details :disabled="!settingsUnlocked" @update:model-value="onDbFieldChanged" /></v-col>
    </v-row>
    <!-- Two buttons, not one. The connection test writes nothing; the save is
         only reachable once that test has passed for *these* values. A single
         "save" that also probes would still let a typo reach the database,
         because the write is what breaks the container, not the probe. -->
    <div class="d-flex align-center ga-2 flex-wrap mt-3">
      <v-btn color="primary" variant="outlined" :loading="dbGateTesting" :disabled="!settingsUnlocked" @click="testDbGate">{{ t('settings.pg.test_connection') }}</v-btn>
      <v-btn color="success" variant="flat" :loading="dbGateSaving" :disabled="!settingsUnlocked || !dbGateVerified" @click="saveDbGate">{{ t('settings.pg.save_verified') }}</v-btn>
      <v-chip :color="dbGateVerified ? 'success' : 'default'" variant="tonal">{{ dbGateVerified ? t('settings.pg.verified') : t('settings.pg.unverified') }}</v-chip>
    </div>
  </v-card>

  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3 text-warning">{{ t('settings.app_config_backup.title') }}</div>
    <div class="text-caption text-medium-emphasis mb-3">{{ t('settings.app_config_backup.hint') }}</div>
    <input ref="appConfigRestoreRef" type="file" accept="application/json,.json" class="d-none" @change="onAppConfigRestoreChange" />
    <div class="d-flex ga-2 flex-wrap">
      <v-btn variant="outlined" color="primary" :disabled="!settingsUnlocked" @click="downloadAppConfigBackupAction">{{ t('settings.app_config_backup.download') }}</v-btn>
      <v-btn variant="outlined" color="warning" :disabled="!settingsUnlocked" @click="appConfigRestoreRef && appConfigRestoreRef.click()">{{ t('settings.app_config_backup.restore') }}</v-btn>
    </div>
  </v-card>
  </div>

  <!-- The account sits below the danger zone, and outside its locked wrapper:
       every action it offers asks for the current password first, so the
       panel-wide unlock switch buys nothing here and, sitting behind it, only
       made "change my password" look like a destructive operation. It keeps its
       own per-flow gate. -->
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('settings.section.account') }}</div>
    <div class="text-body-2 mb-3">
      {{ t('auth.username') }}:
      <span class="font-weight-medium">{{ authUser.username || '-' }}</span>
    </div>
    <div class="d-flex ga-2 flex-wrap">
      <v-btn color="primary" variant="outlined" prepend-icon="mdi-lock-reset" @click="openPasswordDialog">{{ t('auth.profile.change_password') }}</v-btn>
      <v-btn color="primary" variant="outlined" prepend-icon="mdi-account-edit-outline" :disabled="isRecoveryMode" @click="openRenameDialog">{{ t('auth.profile.update_username') }}</v-btn>
      <v-btn color="error" variant="tonal" prepend-icon="mdi-account-remove-outline" @click="openDeleteDialog">{{ t('auth.profile.delete_account') }}</v-btn>
    </div>
  </v-card>

  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('settings.section.interaction') }}</div>
    <!-- ZING-34: the two selects became schematic card rows. The UI template
         row is EQUAL-width cards (folding on narrow screens, never a
         horizontal scroll); the handedness row is two cards whose SVGs draw
         a COMPLETE hand (palm + wrist + thumb + four fingertips) gripping the
         phone grid, mirrored so the thumb rests on the side the value names.
         Both keep binding the same config keys through the existing
         auto-save chain. ZING-37: the UI template row's redundant explainer
         line is gone -- the cards' own sub-labels already say it; the
         handedness row keeps its scope caption below. ZING-47: a fifth card
         (dual pane) joins the row, and under Auto a live caption states what
         the resolution actually is -- the cards' sub-labels cannot say that. -->
    <div class="text-body-2 font-weight-medium mb-2">{{ t('settings.interaction.preview_ui_mode') }}</div>
    <!-- ZING-47 user round 3 / ZING-48 / ZING-51: this row carries its own
         modifier -- with NO non-zero effective hinge the five cards stay in the
         continuous responsive layout; under a band all five options stay on
         the settings side and wrap / shrink by the available width (never
         splitting card three/four across the gap). Every other setting row
         keeps the plain compact row. -->
    <div class="vo-card-row vo-card-row--five vo-card-row--template" role="radiogroup" :aria-label="t('settings.interaction.preview_ui_mode')">
      <VisualOptionCard
        v-for="opt in uiTemplateCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :sublabel="opt.sub"
        :selected="uiTemplateValue === opt.value"
        @select="onUiTemplateSelect(opt.value)"
      />
    </div>
    <!-- ZING-47: under Auto the ONLY selected card is Auto itself, so the row
         needs to say what Auto actually resolves to right now. The label is
         the live resolution from the shared dual-pane probe (viewport, touch,
         device / posture changes move it); a non-Auto pick hides it. -->
    <div
      v-if="uiTemplateValue === 'auto' && autoEffectiveLabel"
      class="vo-auto-effective-hint text-caption text-medium-emphasis mt-2"
      role="status"
    >{{ t('settings.interaction.preview_ui_mode.auto_effective', { mode: autoEffectiveLabel }) }}</div>
    <div class="text-body-2 font-weight-medium mt-4 mb-2">{{ t('settings.interaction.preview_drawer_side') }}</div>
    <div class="vo-card-row" role="radiogroup" :aria-label="t('settings.interaction.preview_drawer_side')">
      <VisualOptionCard
        v-for="opt in handednessCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.label"
        :selected="drawerSideValue === opt.value"
        @select="onDrawerSideSelect(opt.value)"
      />
    </div>
    <!-- ZING-36 AB closing: the preference only moves the phone / tablet
         layouts -- the desktop hover ghost keeps the standard layout. -->
    <div class="text-caption text-medium-emphasis mt-2">{{ t('settings.interaction.preview_drawer_side.hint') }}</div>
  </v-card>

  <!-- ZING-24: gallery grid density. ZING-29: the three selects bind the
       browser-local preference record (dashboardStore.feedGridPrefs) through
       the SAME shared actions the Dashboard's display panel calls, so either
       surface edits one preference and both stay in sync instantly; every
       pick persists to localStorage on its own -- no auto-save, no server
       write. Explicit columns / gap win over a preset; everything on "auto"
       reproduces the pre-ZING-24 viewport-based layout exactly. -->
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-1">{{ t('settings.section.grid_density') }}</div>
    <div class="text-body-2 text-medium-emphasis mb-3">{{ t('settings.feed_grid.hint') }}</div>
    <!-- ZING-34: the preset select became five schematic density cards
         sharing the popover's illustration language (the popover renders the
         SAME cards in its pocket variant); under a band all five stay on the
         settings side too (ZING-51). The columns / gap fine-tune
         selects collapse into a smooth zone that opens ONLY under a custom
         scheme -- and the open state is DERIVED from the linked preference
         record, never from the popover's session flag (which a panel close
         resets), so a restored custom config never shows a collapsed zone. -->
    <div class="vo-card-row vo-card-row--five" role="radiogroup" :aria-label="t('settings.feed_grid.preset')">
      <VisualOptionCard
        v-for="opt in feedGridPresetCards"
        :key="opt.value"
        :art="opt.art"
        :label="opt.title"
        :title="opt.hint"
        :selected="feedGridPresetValue === opt.value"
        @select="onFeedGridPresetChange(opt.value)"
      />
    </div>
    <v-expand-transition>
      <div v-if="feedGridCustomExpanded" class="feed-grid-custom-zone">
        <v-row class="mt-3">
          <v-col cols="12" md="6">
            <v-select
              :model-value="feedGridColumnValue"
              :items="feedGridColumnItems"
              item-title="title"
              item-value="value"
              :label="t('settings.feed_grid.columns')"
              variant="outlined"
              density="compact"
              color="primary"
              hide-details
              @update:model-value="onFeedGridColumnsChange"
            />
          </v-col>
          <v-col cols="12" md="6">
            <v-select
              :model-value="feedGridGapValue"
              :items="feedGridGapItems"
              item-title="title"
              item-value="value"
              :label="t('settings.feed_grid.gap')"
              variant="outlined"
              density="compact"
              color="primary"
              hide-details
              @update:model-value="onFeedGridGapChange"
            />
          </v-col>
        </v-row>
        <div class="text-caption text-medium-emphasis mt-1">{{ t('settings.feed_grid.gap.auto_hint') }}</div>
      </div>
    </v-expand-transition>
  </v-card>

  <!-- ZING-35: the appearance card becomes visual. Theme mode is three
       mini-window preview cards (light / dark / follow-system, the system
       one a single window split light+dark); OLED stays a compact auxiliary
       switch under the row with its unchanged dark-only semantics. The
       preset select becomes a Tachiyomi-style palette card row -- the FIRST
       card is `custom` (palette icon; selected it shows the three current
       swatches) and opens the compact colour dialog, the eight built-in
       presets render their resolved background / surface / primary /
       secondary / accent as a real mini UI that repaints with the live
       light / dark / OLED mode. Both v-selects and the three permanent
       colour fields are gone; every key keeps the same auto-save chain. -->
  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('settings.section.appearance') }}</div>
    <div class="text-body-2 font-weight-medium mb-2">{{ t('settings.ui.theme_mode') }}</div>
    <div class="vo-card-row vo-card-row--theme" role="radiogroup" :aria-label="t('settings.ui.theme_mode')">
      <VisualOptionCard
        v-for="opt in themeModeCards"
        :key="opt.value"
        :art="opt.art"
        :palette="opt.palette"
        :label="opt.title"
        :selected="themeModeValue === opt.value"
        @select="onThemeModeSelect(opt.value)"
      />
    </div>
    <div class="theme-oled-row">
      <v-switch v-model="config.DATA_UI_THEME_OLED" :label="t('settings.ui.theme_oled')" color="primary" inset density="compact" hide-details />
      <span class="text-caption text-medium-emphasis">{{ t('settings.ui.theme_oled_hint') }}</span>
    </div>
    <div class="text-body-2 font-weight-medium mt-4 mb-2">{{ t('settings.ui.theme_preset') }}</div>
    <div class="palette-card-row" role="radiogroup" :aria-label="t('settings.ui.theme_preset')">
      <button
        type="button"
        class="palette-card palette-card--custom"
        :class="{ 'is-selected': themePresetValue === 'custom' }"
        :aria-pressed="themePresetValue === 'custom' ? 'true' : 'false'"
        :title="t('settings.ui.preset.custom')"
        @click="openCustomPaletteDialog"
      >
        <span class="palette-card-preview palette-card-preview--custom">
          <!-- ZING-35 AB round: the swatches live INSIDE the fixed-height
               preview box, so selecting custom never reflows the row (the old
               sibling placement grew the first row 114px -> 132px). The index
               is the key: two identical colours are distinct slots, not a
               duplicate-key warning. -->
          <v-icon size="22" aria-hidden="true">mdi-palette-outline</v-icon>
          <span v-if="themePresetValue === 'custom'" class="palette-card-swatches" aria-hidden="true">
            <span v-for="(sw, idx) in customSwatches" :key="idx" class="palette-card-swatch" :style="{ background: sw }" :title="sw"></span>
          </span>
        </span>
        <span class="palette-card-title">{{ t('settings.ui.preset.custom') }}</span>
        <span v-if="themePresetValue === 'custom'" class="palette-card-check" aria-hidden="true">
          <v-icon size="13">mdi-check</v-icon>
        </span>
      </button>
      <button
        v-for="opt in themePresetCards"
        :key="opt.value"
        type="button"
        class="palette-card"
        :class="{ 'is-selected': themePresetValue === opt.value }"
        :aria-pressed="themePresetValue === opt.value ? 'true' : 'false'"
        :title="opt.title"
        @click="onThemePresetSelect(opt.value)"
      >
        <span class="palette-card-preview" :style="{ background: opt.preview.background }">
          <span class="palette-card-topbar" :style="{ background: opt.preview.primary }"></span>
          <span class="palette-card-surface" :style="{ background: opt.preview.surface }">
            <span class="palette-card-badge" :style="{ background: opt.preview.primary }"></span>
            <span class="palette-card-badge" :style="{ background: opt.preview.secondary }"></span>
          </span>
          <span class="palette-card-bottom">
            <span class="palette-card-dot" :style="{ background: opt.preview.secondary }"></span>
            <span class="palette-card-bar" :style="{ background: opt.preview.primary }"></span>
          </span>
        </span>
        <span class="palette-card-title">{{ opt.title }}</span>
        <span v-if="themePresetValue === opt.value" class="palette-card-check" aria-hidden="true">
          <v-icon size="13">mdi-check</v-icon>
        </span>
      </button>
    </div>
  </v-card>

  <!-- ZING-36 review round: the custom colour dialog edits a DRAFT. Opening
       seeds the draft from the saved trio; the three fields touch only the
       draft; Cancel / Esc / scrim discard it; Reset restores the draft
       defaults; only Apply commits (normalize + preset=custom), which lets
       the theme watcher repaint immediately and the debounced auto-save
       persist -- and only then does the custom card light up with its
       three swatches. -->
  <v-dialog v-model="customPaletteDialog" max-width="440">
    <v-card>
      <v-card-title class="text-h6">{{ t('settings.ui.custom_palette_title') }}</v-card-title>
      <v-card-text>
        <v-text-field
          v-model="customColorDraft.primary"
          :label="t('settings.ui.custom_primary')"
          type="color"
          variant="outlined"
          density="compact"
          color="primary"
          hide-details
        />
        <v-text-field
          v-model="customColorDraft.secondary"
          :label="t('settings.ui.custom_secondary')"
          type="color"
          variant="outlined"
          density="compact"
          color="primary"
          hide-details
          class="mt-2"
        />
        <v-text-field
          v-model="customColorDraft.accent"
          :label="t('settings.ui.custom_accent')"
          type="color"
          variant="outlined"
          density="compact"
          color="primary"
          hide-details
          class="mt-2"
        />
        <div class="text-caption text-medium-emphasis mt-2">{{ t('settings.ui.custom_palette_draft_hint') }}</div>
      </v-card-text>
      <v-card-actions>
        <v-btn variant="text" @click="resetCustomPaletteColors">{{ t('settings.ui.custom_palette_reset') }}</v-btn>
        <v-spacer />
        <v-btn variant="text" @click="customPaletteDialog = false">{{ t('settings.ui.custom_palette_cancel') }}</v-btn>
        <v-btn color="primary" @click="applyCustomPaletteColors">{{ t('settings.ui.custom_palette_apply') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-card class="pa-4 mb-4">
    <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('settings.section.runtime') }}</div>
    <v-row>
      <v-col cols="12" md="4">
        <v-autocomplete
          v-model="config.DATA_UI_TIMEZONE"
          :items="timezoneOptions"
          :label="t('settings.ui.timezone')"
          :placeholder="t('settings.ui.timezone_hint')"
          variant="outlined"
          density="compact"
          color="primary"
          hide-details
          auto-select-first
        />
      </v-col>
      <v-col cols="12" md="12">
        <!-- ZING-33: the version stamp and the changelog re-open button share
             ONE wrapping row: the button sits beside `Version: ...` on desktop
             and drops below it on narrow phones instead of overflowing. The
             button is a plain 8px-radius v-btn (app.css `.v-btn`), never a
             pill, matching the card's other outlined actions. -->
        <div class="runtime-version-line">
          <span class="text-caption text-medium-emphasis">Version: {{ appVersion || '-' }}</span>
          <v-btn
            class="changelog-open-btn"
            size="small"
            variant="outlined"
            color="primary"
            :title="t('settings.runtime.changelog')"
            :aria-label="t('settings.runtime.changelog')"
            @click="openChangelogDialog"
          >
            {{ t('settings.runtime.changelog') }}
          </v-btn>
        </div>
      </v-col>
      <v-col cols="12" md="12" class="d-flex align-center ga-2 flex-wrap">
        <v-chip variant="tonal" color="secondary">{{ t('settings.model.siglip_status', { mb: modelStatus.siglip?.size_mb || 0 }) }}</v-chip>
        <v-chip variant="tonal" :color="modelStatus.runtime_deps?.ready ? 'success' : 'warning'">{{ t('settings.model.runtime_deps', { mb: modelStatus.runtime_deps?.size_mb || 0, ready: modelStatus.runtime_deps?.ready ? 'yes' : 'no' }) }}</v-chip>
        <v-btn variant="outlined" color="primary" @click="downloadSiglipAction">{{ t('settings.model.siglip_download') }}</v-btn>
        <v-btn variant="outlined" color="error" @click="clearSiglipAction">{{ t('settings.model.siglip_clear') }}</v-btn>
        <v-btn variant="outlined" color="warning" @click="clearRuntimeDepsAction">{{ t('settings.model.runtime_deps_clear') }}</v-btn>
        <v-chip v-if="siglipDownload.status" variant="outlined">{{ t('settings.model.siglip_task', { status: siglipDownload.status, stage: siglipDownload.stage || '-' }) }}</v-chip>
      </v-col>
      <v-col cols="12" md="12" v-if="siglipDownload.status && siglipDownload.status !== 'done'">
        <v-progress-linear :model-value="Number(siglipDownload.progress || 0)" color="primary" height="14">
          <template #default>{{ Number(siglipDownload.progress || 0) }}%</template>
        </v-progress-linear>
        <div class="text-caption text-medium-emphasis mt-1" v-if="siglipDownload.error">{{ siglipDownload.error }}</div>
      </v-col>
      <v-col cols="12" md="12" v-if="Array.isArray(siglipDownload.logs) && siglipDownload.logs.length">
        <div class="model-log-view mono">{{ siglipDownload.logs.slice(-8).join('\n') }}</div>
      </v-col>
    </v-row>
  </v-card>
  </div>
</template>

<script>
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useSettingsStore } from "../../stores/settingsStore";
import { useAppStore } from "../../stores/appStore";
import { useDashboardStore } from "../../stores/dashboardStore";
import { useChangelogDialogStore } from "../../stores/changelogDialogStore";
import { verifyPassword, validateSetupDb } from "../../api";
import {
  CUSTOM_THEME_DEFAULT_COLORS,
  getPresetPreviewColors,
  normalizeHexColor,
  normalizeThemePreset,
  resolveThemeAppearance,
  THEME_MODE_PREVIEWS,
  THEME_PRESETS,
} from "../../utils/themePalette";
import { embeddedVersion, fetchVersionInfo } from "../../utils/appVersion";
import VisualOptionCard from "../../components/VisualOptionCard.vue";
import { DRAWER_SIDE_ART, FEED_GRID_DENSITY_ART, THEME_MODE_ART, UI_TEMPLATE_ART } from "../../utils/visualOptionArt";
import { useDualScreen } from "../../composables/useDualScreen";
import { EFFECTIVE_UI_MODES } from "../../utils/dualPaneLayout";

/**
 * The database coordinates, in the order the panel binds them.
 *
 * Held as a local constant rather than read from the store so the *view* states
 * what it gates; the store's own NO_AUTOSAVE_KEYS is the enforcement, and
 * `test_v102_interactions.mjs` asserts the two lists agree.
 */
const DB_KEYS = [
  "POSTGRES_HOST",
  "POSTGRES_PORT",
  "POSTGRES_DB",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_SSLMODE",
];

export default {
  components: { VisualOptionCard },
  setup() {
    const settingsStore = useSettingsStore();
    const appStore = useAppStore();
    const changelogDialogStore = useChangelogDialogStore();
    const isRecoveryMode = computed(() => appStore.isRecoveryMode);
    // The account card renders the name as read-only text, so it needs the
    // store's user object in scope. Using it in the template without exposing it
    // here is a render-time crash (Vue resolves the identifier as undefined and
    // `undefined.username` aborts the whole card), not a build error -- which is
    // exactly how it shipped once.
    const authUser = computed(() => appStore.authUser);

    const settingsUnlocked = ref(false);
    const unlockDialog = ref(false);
    const unlockPassword = ref("");
    const unlockLoading = ref(false);
    const unlockPending = ref(false);
    const appVersion = ref("");

    // --- ZING-29: the density card edits the SAME browser-local preference
    // record as the Dashboard's display panel (dashboardStore.feedGridPrefs),
    // through the SAME shared actions. Picking a named preset resets columns /
    // gap to auto so the preset really paints; picking an explicit column /
    // gap flips the preset to custom; returning both to auto from custom puts
    // the preset back to auto (the linkage lives in the store's pure helpers).
    // Every pick previews immediately and persists to localStorage on its own
    // -- no save button, no /api/config write -- and the two entries stay in
    // sync without a refresh.
    const dashboardStore = useDashboardStore();
    const feedGridPresetValue = computed(() => dashboardStore.feedGridPrefs.preset);
    const feedGridColumnValue = computed(() => dashboardStore.feedGridPrefs.columns);
    const feedGridGapValue = computed(() => dashboardStore.feedGridPrefs.gap);
    function onFeedGridPresetChange(value) {
      dashboardStore.setFeedGridPreset(value);
    }
    function onFeedGridColumnsChange(value) {
      dashboardStore.setFeedGridColumns(value);
    }
    function onFeedGridGapChange(value) {
      dashboardStore.setFeedGridGap(value);
    }

    // --- ZING-24: gallery grid density items ---------------------------------
    // The column list interpolates the count into the label ("3 列" /
    // "3 columns"), so it is built here instead of as a static template
    // array. Values are the stored config strings ("auto" / "1".."5") -- the
    // resolver in `utils/feedGridDensity.js` normalizes them at resolve time.
    const feedGridColumnItems = computed(() => {
      const items = [{ title: settingsStore.t("settings.feed_grid.columns.auto"), value: "auto" }];
      for (let n = 1; n <= 5; n += 1) {
        items.push({ title: settingsStore.t("settings.feed_grid.columns.n", { n }), value: String(n) });
      }
      return items;
    });
    const feedGridGapItems = computed(() => [
      { title: settingsStore.t("settings.feed_grid.gap.auto"), value: "auto" },
      { title: settingsStore.t("settings.feed_grid.gap.tight"), value: "tight" },
      { title: settingsStore.t("settings.feed_grid.gap.compact"), value: "compact" },
      { title: settingsStore.t("settings.feed_grid.gap.standard"), value: "standard" },
      { title: settingsStore.t("settings.feed_grid.gap.roomy"), value: "roomy" },
    ]);

    // --- ZING-34: visual option cards -----------------------------------------
    // The Interaction and density cards bind the SAME keys / record the selects
    // used (the config auto-save chain for the two preview keys, dashboardStore's
    // shared actions for the density trio), so switching to schematic cards
    // changes the presentation only: one write path per key, and zero new
    // /api/config writes on the density side (localStorage only).
    // ZING-34 review round 1: the stored config strings are normalized before
    // comparing, so a hand-edited or legacy value carrying case or whitespace
    // still highlights its card instead of leaving the row without a selected
    // card (the density row normalizes the same way through feedGridDensity).
    const uiTemplateValue = computed(() =>
      String(settingsStore.config?.REC_PREVIEW_UI_MODE || "").trim().toLowerCase()
    );
    const drawerSideValue = computed(() =>
      String(settingsStore.config?.REC_PREVIEW_DRAWER_SIDE || "").trim().toLowerCase()
    );
    const uiTemplateCards = computed(() =>
      Object.entries(UI_TEMPLATE_ART).map(([value, art]) => ({
        value,
        art,
        title: tt(`settings.interaction.preview_ui_mode.${value}`),
        sub: tt(`settings.interaction.preview_ui_mode.${value}.sub`),
      })),
    );
    // ZING-47: the live Auto resolution -- the SAME reactive state the shell's
    // probe publishes, so the hint can never disagree with the layout that
    // actually paints. Empty before the probe ran: the hint stays hidden.
    const dualScreen = useDualScreen();
    const autoEffectiveMode = computed(() => {
      const mode = String(dualScreen.state.effectiveUiMode || "").trim().toLowerCase();
      return EFFECTIVE_UI_MODES.includes(mode) ? mode : "";
    });
    const autoEffectiveLabel = computed(() =>
      autoEffectiveMode.value ? tt(`settings.interaction.preview_ui_mode.${autoEffectiveMode.value}`) : "",
    );
    const handednessCards = computed(() =>
      ["left", "right"].map((value) => ({
        value,
        art: DRAWER_SIDE_ART[value],
        label: tt(`settings.interaction.preview_drawer_side.${value}`),
      })),
    );
    function onUiTemplateSelect(value) {
      settingsStore.config.REC_PREVIEW_UI_MODE = value;
      // ZING-47 review #4: an explicit pick also releases the legacy
      // `zinglib.duoMode` key -- the old switch is gone from the UI, so
      // without this a stored `off` veto (or `on` force) would outlive it.
      dualScreen.clearLegacyMode();
    }
    function onDrawerSideSelect(value) {
      settingsStore.config.REC_PREVIEW_DRAWER_SIDE = value;
    }
    const feedGridPresetCards = computed(() =>
      Object.entries(FEED_GRID_DENSITY_ART).map(([value, art]) => ({
        value,
        art,
        title: tt(`settings.feed_grid.card.${value}`),
        hint: tt(`settings.feed_grid.preset.${value}`),
      })),
    );
    // The fine-tune zone follows the LINKED custom state of the shared record
    // (preset custom, or either explicit key off auto) -- deliberately NOT the
    // popover's session `feedGridCustomOpen`, which a panel close resets: a
    // restored or settings-page custom config must show its zone expanded.
    const feedGridCustomExpanded = computed(
      () => feedGridPresetValue.value === "custom"
        || feedGridColumnValue.value !== "auto"
        || feedGridGapValue.value !== "auto",
    );

    // --- account flows --------------------------------------------------------
    // Three dialogs, each with its own gate. The fields live here rather than in
    // `appStore.accountForm` on purpose: that ref is a *mirror of the account*
    // (what the panel renders), and a form bound to a mirror is how a
    // half-typed name ends up being the thing that gets written.
    const passwordDialog = ref(false);
    const passwordStep = ref("verify");
    const passwordOld = ref("");
    const passwordNew = ref("");
    const passwordNew2 = ref("");
    const passwordBusy = ref(false);
    // The gate has two credentials; this picks which one the dialog asks for.
    // Kept on the view (like the other dialog fields) so a remount cannot leave
    // a half-typed recovery code behind in a store that outlives the dialog.
    const passwordUseRecovery = ref(false);
    const renameDialog = ref(false);
    const renamePassword = ref("");
    const renameNewName = ref("");
    const renameBusy = ref(false);
    const deleteDialog = ref(false);
    const deletePassword = ref("");
    const deleteBusy = ref(false);

    function openPasswordDialog() {
      passwordStep.value = "verify";
      passwordOld.value = "";
      passwordNew.value = "";
      passwordNew2.value = "";
      passwordUseRecovery.value = false;
      passwordDialog.value = true;
    }

    function closePasswordDialog() {
      passwordDialog.value = false;
      passwordOld.value = "";
      passwordNew.value = "";
      passwordNew2.value = "";
      passwordUseRecovery.value = false;
      passwordStep.value = "verify";
    }

    /**
     * Ticking "forgot password" changes the meaning of the gate field, so a
     * value typed under the old meaning must not be carried over as if the user
     * had typed it for the new one -- that is how a password ends up being
     * submitted where a recovery code was meant, or the reverse.
     */
    function onForgotToggle() {
      passwordOld.value = "";
    }

    async function verifyPasswordStep() {
      if (passwordBusy.value) return;
      passwordBusy.value = true;
      try {
        // Proving a recovery code here would burn it, and the user may still
        // change their mind about the new password -- so on the recovery path
        // the gate is not consumed up front: the code travels with the write
        // and is burned by the server exactly once, in the same call.
        if (passwordUseRecovery.value) {
          passwordStep.value = "new";
          return;
        }
        // The same shared gate the other two flows use, so "wrong password"
        // cannot mean three different things depending on which button opened
        // the dialog.
        const ok = await appStore.verifyCurrentPassword(passwordOld.value);
        if (ok) passwordStep.value = "new";
      } finally {
        passwordBusy.value = false;
      }
    }

    async function submitPasswordChange() {
      if (passwordBusy.value) return;
      passwordBusy.value = true;
      try {
        const ok = await appStore.changeAccountPassword(
          passwordOld.value,
          passwordNew.value,
          passwordNew2.value,
          { useRecoveryCode: passwordUseRecovery.value },
        );
        // On success the account is signed out (the session was issued under the
        // old credential -- and on the recovery path it is revoked outright);
        // closing first keeps the dialog from flashing over the auth gate on the
        // way out.
        if (ok) closePasswordDialog();
      } finally {
        passwordBusy.value = false;
      }
    }

    function openRenameDialog() {
      renamePassword.value = "";
      renameNewName.value = String(accountForm.value.username || "");
      renameDialog.value = true;
    }

    function closeRenameDialog() {
      renameDialog.value = false;
      renamePassword.value = "";
      renameNewName.value = "";
    }

    async function submitRename() {
      if (renameBusy.value) return;
      renameBusy.value = true;
      try {
        const ok = await appStore.renameAccount(renamePassword.value, renameNewName.value);
        if (ok) closeRenameDialog();
      } finally {
        renameBusy.value = false;
      }
    }

    function openDeleteDialog() {
      deletePassword.value = "";
      deleteDialog.value = true;
    }

    function closeDeleteDialog() {
      deleteDialog.value = false;
      deletePassword.value = "";
    }

    async function submitDelete() {
      if (deleteBusy.value) return;
      deleteBusy.value = true;
      try {
        // On success the store has already re-bootstrapped the app into the
        // setup wizard and this component is on its way out, so there is
        // nothing left to restore.
        const ok = await appStore.deleteAccountNow(deletePassword.value);
        if (ok) {
          deleteDialog.value = false;
          deletePassword.value = "";
        }
      } finally {
        deleteBusy.value = false;
      }
    }

    // --- database gate --------------------------------------------------------
    // `verified` is a claim about specific values, not about the panel: it is
    // cleared the moment any of the six fields changes, so "tested then edited
    // the port" cannot save. Storing the tested snapshot (rather than a boolean
    // plus a separate comparison) means the save can send exactly what passed.
    const dbGateVerified = ref(false);
    const dbGateTesting = ref(false);
    const dbGateSaving = ref(false);
    let dbGateSnapshot = null;

    function _dbDraft() {
      return {
        host: String(settingsStore.config.POSTGRES_HOST || "").trim(),
        port: Number(settingsStore.config.POSTGRES_PORT || 5432),
        db: String(settingsStore.config.POSTGRES_DB || "").trim(),
        user: String(settingsStore.config.POSTGRES_USER || "").trim(),
        password: String(settingsStore.config.POSTGRES_PASSWORD || ""),
        sslmode: String(settingsStore.config.POSTGRES_SSLMODE || "prefer"),
      };
    }

    function _sameDraft(a, b) {
      if (!a || !b) return false;
      return a.host === b.host && a.port === b.port && a.db === b.db
        && a.user === b.user && a.password === b.password && a.sslmode === b.sslmode;
    }

    function onDbFieldChanged() {
      // Any edit invalidates the previous pass, even if the user types the same
      // value back: the cheap, predictable rule is worth more here than saving
      // the user a second click.
      if (dbGateVerified.value && !_sameDraft(_dbDraft(), dbGateSnapshot)) {
        dbGateVerified.value = false;
        dbGateSnapshot = null;
      }
    }

    async function testDbGate() {
      if (dbGateTesting.value) return;
      const draft = _dbDraft();
      dbGateTesting.value = true;
      try {
        const r = await validateSetupDb(draft);
        const ok = !!r?.ok;
        dbGateVerified.value = ok;
        dbGateSnapshot = ok ? draft : null;
        settingsStore.notify(
          ok ? String(r?.message || tt("settings.pg.verified")) : String(r?.message || tt("settings.pg.unverified")),
          ok ? "success" : "warning",
        );
      } catch (e) {
        dbGateVerified.value = false;
        dbGateSnapshot = null;
        settingsStore.notify(String(e?.response?.data?.detail || e), "warning");
      } finally {
        dbGateTesting.value = false;
      }
    }

    async function saveDbGate() {
      if (dbGateSaving.value || !dbGateVerified.value) return;
      dbGateSaving.value = true;
      try {
        const ok = await settingsStore.commitConfigKeys(DB_KEYS);
        if (ok) {
          settingsStore.notify(tt("settings.pg.saved"), "success");
          await settingsStore.refreshDbHealth();
          dbGateVerified.value = false;
          dbGateSnapshot = null;
        }
      } finally {
        dbGateSaving.value = false;
      }
    }

    const tt = (key, vars = {}) => settingsStore.t(key, vars);

    const dbConnState = computed(() => {
      const db = settingsStore.dbHealth || {};
      if (db.ok === true) {
        return { label: tt("health.db.available"), color: "success" };
      }
      if (db.ok === false) {
        const msg = String(db.error || "").trim();
        return { label: msg ? `${tt("health.db.unavailable")} (${msg})` : tt("health.db.unavailable"), color: "error" };
      }
      return { label: tt("health.db.unavailable"), color: "warning" };
    });

    // Which shipped default credentials are still in use, decided by the backend
    // from the resolved config (see `/api/config` -> meta.security_defaults).
    const securityDefaults = computed(() => settingsStore.configMeta?.security_defaults || {});
    const securityDefaultFields = computed(() => {
      const fields = Array.isArray(securityDefaults.value.fields) ? securityDefaults.value.fields : [];
      return fields.map((name) => tt(`settings.security.field.${name}`)).join(" / ");
    });

    settingsUnlocked.value = appStore.isRecoveryMode;

    watch(() => appStore.isRecoveryMode, (isRecovery) => {
      if (isRecovery) {
        settingsUnlocked.value = true;
      }
    });

    onMounted(async () => {
      if (settingsStore.dbHealth?.ok === null || settingsStore.dbHealth?.ok === undefined) {
        await settingsStore.refreshDbHealth();
      }
      // ZING-33: the SAME shared version source the upgrade check reads --
      // live stamp with the embedded bundle version as fallback.
      const info = await fetchVersionInfo();
      appVersion.value = info?.version || embeddedVersion();
    });

    // ZING-33: the settings entry re-opens the global changelog dialog; the
    // dialog fetches the live stamp itself (no read-state restriction).
    function openChangelogDialog() {
      changelogDialogStore.openDialog();
    }

    function onUnlockChange(val) {
      if (!val) {
        settingsUnlocked.value = false;
        return;
      }
      if (!isRecoveryMode.value) {
        settingsUnlocked.value = false;
        unlockDialog.value = true;
        unlockPending.value = true;
      }
    }

    // --- custom palette (draft state) -----------------------------------------
    // ZING-36 review round: the dialog edits a DRAFT, not the config. The old
    // direct binding meant "pick colours, hit Done" could leave the theme on
    // the previous palette (no explicit commit step). Now: open seeds the
    // draft from the saved trio; picking/adjusting touches only the draft;
    // Cancel / Esc / scrim discard it; Reset restores the draft defaults;
    // Apply alone normalizes + writes the three keys + switches the preset to
    // `custom`, which lets the theme watcher repaint at once and the debounced
    // auto-save persist -- including a second edit while already on custom.
    const CUSTOM_COLOR_FALLBACKS = {
      DATA_UI_THEME_CUSTOM_PRIMARY: CUSTOM_THEME_DEFAULT_COLORS.primary,
      DATA_UI_THEME_CUSTOM_SECONDARY: CUSTOM_THEME_DEFAULT_COLORS.secondary,
      DATA_UI_THEME_CUSTOM_ACCENT: CUSTOM_THEME_DEFAULT_COLORS.accent,
    };
    function customDraftSeed() {
      return {
        primary: normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_PRIMARY, CUSTOM_THEME_DEFAULT_COLORS.primary),
        secondary: normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_SECONDARY, CUSTOM_THEME_DEFAULT_COLORS.secondary),
        accent: normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_ACCENT, CUSTOM_THEME_DEFAULT_COLORS.accent),
      };
    }
    const customColorDraft = ref(customDraftSeed());
    function openCustomPaletteDialog() {
      customColorDraft.value = customDraftSeed();
      customPaletteDialog.value = true;
    }
    // Reset touches ONLY the draft -- the config, theme and selected preset
    // stay exactly where they are until Apply.
    function resetCustomPaletteColors() {
      customColorDraft.value = {
        primary: CUSTOM_THEME_DEFAULT_COLORS.primary,
        secondary: CUSTOM_THEME_DEFAULT_COLORS.secondary,
        accent: CUSTOM_THEME_DEFAULT_COLORS.accent,
      };
    }
    // The single commit path: normalize once, write the three keys, flip the
    // preset, close. The theme manager watches exactly these keys (plus the
    // preset), so light / dark / OLED repaint immediately, and the store's
    // debounced PUT /api/config persists the trio across reloads.
    function applyCustomPaletteColors() {
      const cfg = settingsStore.config;
      cfg.DATA_UI_THEME_CUSTOM_PRIMARY = normalizeHexColor(customColorDraft.value.primary, CUSTOM_THEME_DEFAULT_COLORS.primary);
      cfg.DATA_UI_THEME_CUSTOM_SECONDARY = normalizeHexColor(customColorDraft.value.secondary, CUSTOM_THEME_DEFAULT_COLORS.secondary);
      cfg.DATA_UI_THEME_CUSTOM_ACCENT = normalizeHexColor(customColorDraft.value.accent, CUSTOM_THEME_DEFAULT_COLORS.accent);
      cfg.DATA_UI_THEME_PRESET = "custom";
      customPaletteDialog.value = false;
    }

    // --- ZING-35: the visual appearance cards ---------------------------------
    // The mode cards and the palette cards bind the SAME config keys the two
    // selects used (same auto-save chain), and the palette previews resolve
    // through the SAME pure rules the theme manager runs -- private mode and
    // the matchMedia listener included -- so what a card paints is exactly
    // what the live theme renders, in light / dark / OLED alike.
    const themeModeValue = computed(() =>
      String(settingsStore.config?.DATA_UI_THEME_MODE || "system").trim().toLowerCase()
    );
    const themeModeCards = computed(() =>
      ["light", "dark", "system"].map((value) => ({
        value,
        art: THEME_MODE_ART[value],
        palette: THEME_MODE_PREVIEWS[value],
        title: tt(`theme.mode.${value}`),
      })),
    );
    function onThemeModeSelect(value) {
      settingsStore.config.DATA_UI_THEME_MODE = value;
    }

    const systemDark = ref(false);
    let systemDarkMedia = null;
    let systemDarkListener = null;
    onMounted(() => {
      if (typeof window !== "undefined" && window.matchMedia) {
        systemDarkMedia = window.matchMedia("(prefers-color-scheme: dark)");
        systemDark.value = systemDarkMedia.matches === true;
        systemDarkListener = () => {
          systemDark.value = systemDarkMedia.matches === true;
        };
        if (typeof systemDarkMedia.addEventListener === "function") {
          systemDarkMedia.addEventListener("change", systemDarkListener);
        } else if (typeof systemDarkMedia.addListener === "function") {
          systemDarkMedia.addListener(systemDarkListener);
        }
      }
    });
    onBeforeUnmount(() => {
      if (systemDarkMedia && systemDarkListener) {
        if (typeof systemDarkMedia.removeEventListener === "function") {
          systemDarkMedia.removeEventListener("change", systemDarkListener);
        } else if (typeof systemDarkMedia.removeListener === "function") {
          systemDarkMedia.removeListener(systemDarkListener);
        }
      }
      systemDarkMedia = null;
      systemDarkListener = null;
    });

    const themePresetValue = computed(() =>
      normalizeThemePreset(settingsStore.config?.DATA_UI_THEME_PRESET)
    );
    const resolvedThemeAppearance = computed(() =>
      resolveThemeAppearance(settingsStore.config || {}, {
        privateMode: dashboardStore.privateMode === true,
        systemDark: systemDark.value,
      })
    );
    const themePresetCards = computed(() =>
      THEME_PRESETS.map((value) => ({
        value,
        title: tt(`settings.ui.preset.${value}`),
        preview: getPresetPreviewColors(value, resolvedThemeAppearance.value.variant),
      }))
    );
    function onThemePresetSelect(value) {
      settingsStore.config.DATA_UI_THEME_PRESET = value;
    }

    // The selected custom card shows its three current colours as swatches.
    const customSwatches = computed(() => [
      normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_PRIMARY, CUSTOM_THEME_DEFAULT_COLORS.primary),
      normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_SECONDARY, CUSTOM_THEME_DEFAULT_COLORS.secondary),
      normalizeHexColor(settingsStore.config?.DATA_UI_THEME_CUSTOM_ACCENT, CUSTOM_THEME_DEFAULT_COLORS.accent),
    ]);

    const customPaletteDialog = ref(false);

    function cancelUnlock() {
      unlockDialog.value = false;
      unlockPassword.value = "";
      if (unlockPending.value) {
        settingsUnlocked.value = false;
        unlockPending.value = false;
      }
    }

    async function confirmUnlock() {
      unlockLoading.value = true;
      try {
        await verifyPassword(appStore.authUser.username, unlockPassword.value);
        settingsUnlocked.value = true;
        unlockDialog.value = false;
        unlockPassword.value = "";
        unlockPending.value = false;
      } catch (e) {
        settingsStore.notify(String(e?.response?.data?.detail || e), "warning");
      } finally {
        unlockLoading.value = false;
      }
    }

    return {
      ...settingsStore,
      // The spread above *unwraps* the store's refs at setup time: `config`
      // would be captured as the initial `{}` and stay there even after
      // `loadConfigData()` replaces it -- so a refresh on /settings/general
      // left every theme/preset/custom-colour control bound to a dead object
      // (edits neither rendered nor auto-saved). storeToRefs re-exports the
      // live refs, and they win because they are spread last.
      ...storeToRefs(settingsStore),
      customColorDraft,
      applyCustomPaletteColors,
      // ZING-35: the visual appearance cards -- same bindings, same actions.
      themeModeValue,
      themeModeCards,
      onThemeModeSelect,
      themePresetValue,
      themePresetCards,
      onThemePresetSelect,
      customSwatches,
      customPaletteDialog,
      openCustomPaletteDialog,
      resetCustomPaletteColors,
      isRecoveryMode,
      authUser,
      settingsUnlocked,
      unlockDialog,
      unlockPassword,
      unlockLoading,
      dbConnState,
      securityDefaults,
      securityDefaultFields,
      appVersion,
      openChangelogDialog,
      passwordDialog, passwordStep, passwordOld, passwordNew, passwordNew2, passwordBusy, passwordUseRecovery,
      renameDialog, renamePassword, renameNewName, renameBusy,
      deleteDialog, deletePassword, deleteBusy,
      openPasswordDialog, closePasswordDialog, verifyPasswordStep, submitPasswordChange, onForgotToggle,
      openRenameDialog, closeRenameDialog, submitRename,
      openDeleteDialog, closeDeleteDialog, submitDelete,
      onUnlockChange,
      cancelUnlock,
      confirmUnlock,
      dbGateVerified, dbGateTesting, dbGateSaving,
      onDbFieldChanged, testDbGate, saveDbGate,
      // ZING-29: the density card's live values -- views onto the shared
      // browser-local record (dashboardStore.feedGridPrefs), so the Dashboard
      // display panel and this card never drift.
      feedGridPresetValue,
      feedGridColumnValue,
      feedGridGapValue,
      feedGridColumnItems,
      feedGridGapItems,
      onFeedGridPresetChange,
      onFeedGridColumnsChange,
      onFeedGridGapChange,
      // ZING-34: the schematic card rows -- same bindings, same actions.
      uiTemplateCards,
      handednessCards,
      uiTemplateValue,
      drawerSideValue,
      onUiTemplateSelect,
      onDrawerSideSelect,
      // ZING-47: the Auto row's live "adapts to" hint.
      autoEffectiveLabel,
      feedGridPresetCards,
      feedGridCustomExpanded,
    };
  },
};
</script>

<style scoped>
.danger-zone {
  border: 2px solid #fbc02d;
  border-radius: 12px;
  padding: 8px;
  margin-bottom: 16px;
  background: rgba(251, 192, 45, 0.08);
}

.danger-zone-locked {
  opacity: 0.6;
  pointer-events: none;
}

/* ZING-33: version stamp + changelog button on one wrapping row. */
.runtime-version-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
