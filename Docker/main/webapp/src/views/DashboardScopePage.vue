<template>
  <div class="dashboard-page-shell" :class="dashboardPageShellClass" @click="onPageShellClick">
          <!-- With the detail open the right panel belongs to the card, so the
               header falls back to the ordinary single-panel arrangement inside
               the left panel: crowded, but nothing is hidden behind the drawer. -->
          <v-card
            class="pa-4 mb-4"
            :class="dualScreenActive && !showMobilePreview ? 'duo-header' : (dualScreenActive ? 'duo-left-band' : '')"
          >
            <div class="mb-3">
              <div class="d-flex align-center flex-wrap ga-2 home-search-row">
              <v-text-field
                v-model="homeSearchQuery"
                class="home-search-input flex-grow-1"
                density="compact"
                hide-details
                :label="t('home.search.placeholder')"
                variant="outlined"
                color="primary"
                rounded="lg"
                @keyup.enter="onHomeSearchSubmit"
              >
                <template #prepend-inner>
                  <v-icon
                    class="mr-2 cursor-pointer"
                    :color="imageSearchDialog ? 'primary' : 'medium-emphasis'"
                    @click="imageSearchDialog = true"
                    title="Image Search"
                  >mdi-camera-outline</v-icon>
                  <v-icon
                    v-if="showNlToggle()"
                    class="cursor-pointer"
                    :color="config.SEARCH_NL_ENABLED ? 'primary' : 'medium-emphasis'"
                    @click="toggleNlSearch"
                    title="AI Semantic Search"
                  >mdi-robot-outline</v-icon>
                </template>

                <template #append-inner>
                  <v-divider vertical class="mx-2" />
                  <v-icon
                    color="primary"
                    class="cursor-pointer"
                    @click="onHomeSearchSubmit"
                  >mdi-magnify</v-icon>
                </template>
              </v-text-field>

                <template v-if="!isMobile">
                  <v-btn v-if="showsLocalSort" class="home-tool-btn home-sort-btn" color="secondary" variant="tonal" icon="mdi-sort" @click="openLocalSortDialog" />
                  <v-btn class="home-tool-btn home-filter-btn" :class="{ 'home-filter-wide': !showsLocalSort }" color="primary" variant="tonal" icon="mdi-filter-variant" @click="homeFiltersOpen = true" />
                </template>
              <div v-if="isMobile" class="mobile-action-row">
                <v-btn
                  v-if="homeTab === 'local_gallery' && !isLocalFolderMode()"
                  class="home-tool-btn mobile-action-btn home-sort-btn"
                  color="secondary"
                  variant="tonal"
                  icon="mdi-sort"
                  :title="t('home.local.sort.open')"
                  @click="openLocalSortDialog"
                />
                <v-btn
                  class="home-tool-btn mobile-action-btn home-filter-btn"
                  color="primary"
                  variant="tonal"
                  icon="mdi-filter-variant"
                  :title="t('home.filter.title')"
                  @click="homeFiltersOpen = true"
                />
              </div>

            </div>
            </div>

            <!-- The library / favorites / history switch lives in the sidebar rail
                 now. The row keeps the ONE merged display-settings entry
                 (ZING-28): a grid-icon + chevron button opening a single panel
                 with the three view-mode selection cards on top and the density
                 segments below -- the old three-button toggle and the separate
                 density menu merged into one surface. The entry stays visible
                 in list view too; the panel hides the grid options there.

                 ZING-32: ONE toolbar row, space-between. The folder / privacy
                 switches sit on the left; the view-settings entry and the new
                 upload action on the right. Tabs without the switches
                 (favorites / history) render no left slot and the action slot
                 keeps its right alignment through margin-left:auto, so no
                 blank row is left behind. The row is also a size container:
                 the container query in the styles drops the upload label when
                 the row ITSELF is narrow (phone portrait, duo half-panel) and
                 keeps only the icon, with the localized title / aria-label on
                 the button throughout. -->
            <div class="home-toolbar-row">
              <!-- Folder mode and private mode share this slot: both change
                   how the feed is presented/persisted, and neither needs an
                   explanatory sentence ("按目录结构浏览本地库" was removed --
                   the switch's own label already says it). -->
              <div v-if="homeTab === 'local_gallery'" class="home-switch-slot">
                <v-switch
                  :model-value="isLocalFolderMode()"
                  density="compact"
                  inset
                  hide-details
                  color="primary"
                  :label="t('home.local.folder_mode')"
                  @update:model-value="localGalleryMode = $event ? 'folder' : 'flat'"
                />
                <v-switch
                  :model-value="privateMode"
                  density="compact"
                  inset
                  hide-details
                  color="deep-purple"
                  :label="t('home.local.private_mode')"
                  :title="t('home.local.private_mode_hint')"
                  @update:model-value="setPrivateMode($event)"
                />
              </div>
              <div class="home-action-slot">
                <v-menu
                  v-model="displaySettingsOpen"
                  :content-class="displayMenuContentClass"
                  :close-on-content-click="false"
                >
                  <template #activator="{ props: displayMenuProps }">
                    <v-btn
                      v-bind="displayMenuProps"
                      ref="displaySettingsEntry"
                    class="home-tool-btn home-display-btn flex-shrink-0"
                    :class="{ 'home-display-btn-open': displaySettingsOpen }"
                    color="primary"
                    variant="tonal"
                      :title="t('home.display_settings')"
                      :aria-label="t('home.display_settings')"
                    >
                      <span class="home-display-btn-face">
                        <v-icon size="18" aria-hidden="true">mdi-view-grid</v-icon>
                        <v-icon class="home-display-btn-chevron" size="14" aria-hidden="true">mdi-menu-down</v-icon>
                      </span>
                    </v-btn>
                  </template>
                  <v-card class="feed-display-menu" @keydown.esc="closeDisplaySettings">
                    <v-card-text class="pa-4">
                      <div class="feed-display-title text-subtitle-2 font-weight-bold">{{ t('home.display_settings') }}</div>

                      <div class="feed-display-label text-caption font-weight-medium">{{ t('home.view_mode') }}</div>
                      <div class="feed-display-view-cards" role="group" :aria-label="t('home.view_mode')">
                        <button
                          v-for="card in feedViewModeCards"
                          :key="card.value"
                          type="button"
                          class="feed-display-view-card"
                          :class="{ 'is-selected': homeViewMode === card.value }"
                          :aria-pressed="homeViewMode === card.value"
                          @click="setFeedViewMode(card.value)"
                        >
                          <svg v-if="card.value === 'wide'" class="feed-display-view-thumb" viewBox="0 0 48 34" aria-hidden="true" focusable="false">
                            <g fill="currentColor">
                              <rect x="2" y="2" width="20" height="10" rx="2" opacity="0.5"></rect>
                              <rect x="4" y="14" width="12" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="26" y="2" width="20" height="10" rx="2" opacity="0.5"></rect>
                              <rect x="28" y="14" width="12" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="2" y="19" width="20" height="10" rx="2" opacity="0.5"></rect>
                              <rect x="4" y="31" width="12" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="26" y="19" width="20" height="10" rx="2" opacity="0.5"></rect>
                              <rect x="28" y="31" width="12" height="2.4" rx="1.2" opacity="0.85"></rect>
                            </g>
                          </svg>
                          <svg v-else-if="card.value === 'compact'" class="feed-display-view-thumb" viewBox="0 0 48 34" aria-hidden="true" focusable="false">
                            <g fill="currentColor">
                              <rect x="2" y="2" width="20" height="13" rx="2" opacity="0.5"></rect>
                              <rect x="4" y="11.4" width="16" height="2" rx="1" opacity="0.9"></rect>
                              <rect x="26" y="2" width="20" height="13" rx="2" opacity="0.5"></rect>
                              <rect x="28" y="11.4" width="16" height="2" rx="1" opacity="0.9"></rect>
                              <rect x="2" y="19" width="20" height="13" rx="2" opacity="0.5"></rect>
                              <rect x="4" y="28.4" width="16" height="2" rx="1" opacity="0.9"></rect>
                              <rect x="26" y="19" width="20" height="13" rx="2" opacity="0.5"></rect>
                              <rect x="28" y="28.4" width="16" height="2" rx="1" opacity="0.9"></rect>
                            </g>
                          </svg>
                          <svg v-else class="feed-display-view-thumb" viewBox="0 0 48 34" aria-hidden="true" focusable="false">
                            <g fill="currentColor">
                              <rect x="2" y="3" width="9" height="9" rx="2" opacity="0.5"></rect>
                              <rect x="15" y="3.5" width="29" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="15" y="8" width="18" height="2.4" rx="1.2" opacity="0.5"></rect>
                              <rect x="2" y="14" width="9" height="9" rx="2" opacity="0.5"></rect>
                              <rect x="15" y="14.5" width="29" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="15" y="19" width="18" height="2.4" rx="1.2" opacity="0.5"></rect>
                              <rect x="2" y="25" width="9" height="9" rx="2" opacity="0.5"></rect>
                              <rect x="15" y="25.5" width="29" height="2.4" rx="1.2" opacity="0.85"></rect>
                              <rect x="15" y="30" width="18" height="2.4" rx="1.2" opacity="0.5"></rect>
                            </g>
                          </svg>
                          <span class="feed-display-view-label">{{ card.title }}</span>
                        </button>
                      </div>

                      <template v-if="homeViewMode !== 'list'">
                        <v-divider class="feed-display-divider" />
                        <div class="feed-display-label text-caption font-weight-medium">{{ t('home.grid_density') }}</div>
                        <!-- ZING-34: the five preset segments became the SAME
                             schematic cards the settings density card renders,
                             in the pocket variant: five narrow cards that fit
                             the ~300-340px popover at 390x844 without a single
                             pixel of horizontal overflow, still writing the
                             shared record through `setFeedGridPreset`. -->
                        <div class="vo-card-row vo-card-row--pocket" role="radiogroup" :aria-label="t('home.grid_density.preset')">
                          <VisualOptionCard
                            v-for="opt in feedDensityPresetItems"
                            :key="opt.value"
                            variant="pocket"
                            :art="opt.art"
                            :label="opt.title"
                            :selected="feedGridPresetValue === opt.value"
                            @select="setFeedGridPreset(opt.value)"
                          />
                        </div>
                        <div v-if="feedGridCustomOpen" class="feed-display-custom">
                          <div class="feed-display-label text-caption font-weight-medium">{{ t('home.grid_density.columns') }}</div>
                          <div class="feed-display-seg-row feed-display-seg-row-six" role="group" :aria-label="t('home.grid_density.columns')">
                            <button
                              v-for="opt in feedDensityColumnItems"
                              :key="opt.value"
                              type="button"
                              class="feed-display-seg"
                              :class="{ 'is-selected': feedGridColumnValue === opt.value }"
                              :aria-pressed="feedGridColumnValue === opt.value"
                              @click="setFeedGridColumns(opt.value)"
                            >{{ opt.title }}</button>
                          </div>
                          <div class="feed-display-label text-caption font-weight-medium">{{ t('home.grid_density.gap') }}</div>
                          <div class="feed-display-seg-row" role="group" :aria-label="t('home.grid_density.gap')">
                            <button
                              v-for="opt in feedDensityGapItems"
                              :key="opt.value"
                              type="button"
                              class="feed-display-seg"
                              :class="{ 'is-selected': feedGridGapValue === opt.value }"
                              :aria-pressed="feedGridGapValue === opt.value"
                              @click="setFeedGridGap(opt.value)"
                            >{{ opt.title }}</button>
                          </div>
                        </div>
                        <div class="feed-display-readout text-caption text-medium-emphasis">{{ feedDensityEffectiveLabel }}</div>
                      </template>
                    </v-card-text>
                  </v-card>
                </v-menu>
                <!-- ZING-32: the toolbar's primary action -- the SAME
                     app-wide picker the toolbox file manager and the
                     empty-library CTA open, never a second upload
                     implementation. -->
                <v-btn
                  class="home-tool-btn home-upload-btn flex-shrink-0"
                  color="primary"
                  variant="flat"
                  :title="t('home.toolbar.upload')"
                  :aria-label="t('home.toolbar.upload')"
                  @click="openHomeUploadDialog"
                >
                  <!-- ZING-32 AB round 1: the glyph lives in the DEFAULT slot
                       inside a centring face. A residual `prepend-icon` keeps
                       Vuetify's asymmetric `.v-btn__prepend` margins and the
                       slot beside it, pushing the icon ~6px left of centre
                       once the narrow-screen label drops. -->
                  <span class="home-upload-btn-face">
                    <v-icon aria-hidden="true">mdi-upload</v-icon>
                    <span class="home-upload-label">{{ t('home.toolbar.upload') }}</span>
                  </span>
                </v-btn>
              </div>
            </div>
          </v-card>

          <v-alert v-if="activeHomeState.error" type="warning" class="mb-3">
            <div>{{ activeHomeState.error }}</div>
          </v-alert>

          <v-card v-if="isPlaceholderHomeTab()" class="pa-4 mb-3" variant="flat">
            <div class="text-subtitle-1 font-weight-bold mb-2">{{ placeholderHomeTitle() }}</div>
            <div class="text-body-2 text-medium-emphasis">{{ t('home.placeholder.pending') }}</div>
          </v-card>

          <v-card v-if="isLocalScope() && homeTab === 'local_gallery' && isLocalFolderMode()" class="pa-3 mb-3" variant="flat">
            <div class="d-flex align-center ga-2 flex-wrap">
              <v-btn size="small" variant="tonal" color="secondary" prepend-icon="mdi-arrow-up" :disabled="!localFolderPath" @click="goParentLocalFolder">Up</v-btn>
              <div class="d-flex align-center ga-1 flex-wrap text-caption text-medium-emphasis">
                <template v-for="(bc, i) in localFolderBreadcrumbs" :key="`bc-${bc.path}`">
                  <v-btn size="x-small" variant="text" @click="openLocalFolder(bc.path)">{{ bc.name }}</v-btn>
                  <span v-if="i < localFolderBreadcrumbs.length - 1">/</span>
                </template>
              </div>
            </div>
          </v-card>

          <div
            v-if="!isPlaceholderHomeTab()"
            ref="homeItemsZone"
            class="home-items-zone"
          >
          <!-- ZING-16: the two presentation modes get separate render
               branches. Paged mode keeps the full-list render untouched;
               infinite mode renders ONLY the rows inside the virtual
               window's row range, with top/bottom padding carrying the
               unmounted rows' share of the document height. -->
          <template v-if="feedPaged">
          <v-list
            v-if="homeViewMode === 'list'"
            class="mb-2"
            lines="two"
          >
            <v-list-item v-for="item in filteredHomeItems" :key="item.id" :ref="(el) => registerFeedCard(el, item)" @click="openHomeItem(item)">
              <template #title>
                <span v-if="item.source !== 'folder'" class="cover-link-title">{{ getGalleryTitle(item) }}</span>
                <span v-else class="cover-link-title">{{ getGalleryTitle(item) }}</span>
              </template>
              <template #subtitle>
                <!-- ZING-15: the read-only rating is a pure display badge now;
                     the row keeps its historic layout classes so the scoped
                     `.list-rating-row` rules keep applying to the badge root. -->
                <CardRatingBadge
                  v-if="itemRatingValue(item) !== null"
                  class="d-flex align-center ga-1 list-rating-row"
                  :value="itemRatingValue(item)"
                />
                <div class="text-caption text-medium-emphasis text-truncate d-flex align-center ga-2 list-meta-row">
                  <!-- List rows have no cover to overlay, so the capsule joins
                       the metadata line -- at its leftmost, before "Local". -->
                  <CardProgressBadge
                    v-if="itemProgressPercent(item) !== null"
                    class="progress-badge-inline"
                    :percent="itemProgressPercent(item)"
                    :title="t('home.progress.title', { percent: itemProgressPercent(item) })"
                  />
                  <!-- ZING-23: the category capsule the grid card overlays on
                       its cover joins the metadata line here too -- the same
                       non-empty visibility rule and the same colour functions
                       as FeedCard's cover badge, rendered as ONE lightweight
                       inline span (no absolute positioning, no row-height
                       change). The subtitle text drops its category segment
                       (the badge spells it out), so time and page count keep
                       the truncation budget on narrow screens. The reads stay
                       in this render effect, so an in-place category edit
                       still repaints the badge when the row is patched. -->
                   <span
                     v-if="categoryLabel(item)"
                     class="cat-badge cat-badge-inline"
                     :style="categoryBadgeStyle(item)"
                    :title="categoryLabel(item)"
                  >{{ categoryLabel(item) }}</span>
                  <!-- ZING-30: the row subtitle drops the redundant "Local"
                       source word and the category text (the inline badge
                       spells the category out); time and the configured page
                       count remain. -->
                  <span class="text-truncate">{{ itemSubtitle(item, { omitCategory: true, omitSource: true }) }}</span>
                </div>
              </template>
              <template #prepend>
                <div class="list-cover" @contextmenu.prevent>
                  <template v-if="item.source === 'folder'">
                    <v-icon size="20" color="amber">mdi-folder-outline</v-icon>
                  </template>
                  <template v-else>
                    <FeedCoverImage v-if="item.thumb_url" :item="item" :cover-key="previewItemKey(item)" :deferred-keys="feedDeferredKeys" alt="cover" class="cover-img list-cover-img" loading="lazy" draggable="false" @dragstart.prevent @load="onFeedImageLoaded(item, $event)" @error="onFeedImageError(item, $event)" />
                    <v-icon v-else size="18">mdi-image-outline</v-icon>
                  </template>
                </div>
              </template>
              <template #append>
                <v-btn
                  v-if="item.source === 'works' && item.arcid"
                  icon="mdi-play"
                  size="small"
                  variant="tonal"
                  @click.stop="startReader(item)"
                />
              </template>
            </v-list-item>
          </v-list>

          <!-- ZING-24: the gallery grid is an explicit CSS Grid now --
               `grid-template-columns: repeat(N, minmax(0, 1fr))` with the
               resolved gap -- so 1-5 columns divide the row EXACTLY (the old
               `<v-col>` 12-span ladder could not split 5) and the card / cover
               widths follow the track with no overflow. The duo classes and
               the inline `duoFeedGridStyle` geometry take the container over
               untouched when the dual screen is active; the cell styles keep
               pinning duo cards to their tracks. -->
          <div
            v-else
            class="feed-grid"
            :class="{ 'feed-grid-dense': feedGridDense, 'feed-grid-ultra': feedGridUltraNarrow, 'duo-feed-grid': dualScreenActive, 'duo-feed-left': dualScreenActive && showMobilePreview }"
            :style="feedGridStyle()"
          >
              <!-- ZING-14 constrained render isolation: appending a feed page
                    re-runs this render function for the whole list, and without
                    a memo every existing card's subtree is patched again -- the
                    O(N^2) tail of the ZING-12 scroll storm. The memo carries
                    exactly the grid cell's own props and loop locals: the row
                    itself (a favourited / rated / hydrated patch replaces it),
                    its index and the view/duo/preview layout state feeding
                    `feedCellStyle`. ZING-15 narrowed the preview dependency:
                    `showMobilePreview` only feeds the cell style under duo
                    (`dualScreenActive && showMobilePreview`), so toggling the
                    preview pane on a plain phone/desktop no longer invalidates
                    every column. ZING-24 review #1: `feedGridDensity.duoPerPanel`
                    joins the deps because the DUO cell style pins `gridColumn`
                    / `gridRow` to the per-panel track mapping -- a live density
                    switch (2 columns <-> 5 columns on `?duo=1`) changes that
                    mapping while every other dep stays equal, and a memo hit
                    would freeze the stale pins on the old tracks. Off the duo
                    the value is the constant 2, so the dep never invalidates
                    and the non-duo whole-table render stays untouched.
                    Everything a card DISPLAYS beyond that --
                    `lang`, `config.*` (timezone, JPN titles, page-count
                    toggle), `categoryMap`, the per-key `pageCountCache` entry
                    and the preview store's `pages`/`totals` keys -- lives in
                    the FeedCard's OWN template, which runs inside its own
                    render effect and tracks those reads per key/field; a
                    stable `config` proxy container or a global progress
                    counter as deps would freeze or over-invalidate it (the
                    ZING-14 review regressions). -->
              <div
                v-for="(item, itemIndex) in filteredHomeItems"
                :key="item.id"
                class="feed-grid-cell"
                :style="feedCellStyle(itemIndex)"
                v-memo="[item, itemIndex, homeViewMode, dualScreenActive, dualScreenActive && showMobilePreview, feedGridDensity.duoPerPanel]"
              >
                <!-- ZING-15: the card itself is a child component with its own
                    minimal memo -- only its own props and loop locals. When a
                    column re-renders for geometry (duo preview toggle), an
                    unchanged FeedCard is not patched; when its row is patched,
                    it re-renders. Its display reads stay in the card's own
                    render effect, so per-key progress / lang / config updates
                    still reach exactly the cards that read them. -->
                <FeedCard
                  v-memo="[item, itemIndex, homeViewMode, previewItemKey(item)]"
                  :item="item"
                  :item-index="itemIndex"
                  :view-mode="homeViewMode"
                  :preview-key="previewItemKey(item)"
                  :deferred-keys="feedDeferredKeys"
                  @register-card="registerFeedCard"
                  @card-click="onCardClick"
                  @card-touch-start="onCardTouchStart"
                  @card-touch-move="onCardTouchMove"
                  @card-touch-end="onCardTouchEnd"
                  @card-touch-cancel="onCardTouchCancel"
                  @card-mouse-enter="onCardMouseEnter"
                  @card-mouse-move="onCardMouseMove"
                  @card-mouse-leave="onCardMouseLeave"
                  @cover-loaded="onFeedImageLoaded"
                  @cover-error="onFeedImageError"
                />
              </div>
          </div>
          </template>

          <!-- ZING-16: the virtual window. The wrapper div's padding IS the
               document-height arithmetic: the off-window rows above and
               below are pure spacers, so scrollHeight, the sentinel
               position and the row math all describe the FULL list while
               only the window's rows (~<=64 cards) exist in the DOM. The
               v-list / feed-grid markup below mirrors the paged branch
               exactly -- same row template, same FeedCard props and
               listeners -- so a card renders identically in either mode. -->
          <template v-else>
          <div
            ref="feedVirtualWindow"
            class="feed-virtual-window"
            :style="{ paddingTop: feedVirtualPaddingTopPx, paddingBottom: feedVirtualPaddingBottomPx }"
          >
            <v-list
              v-if="homeViewMode === 'list'"
              class="mb-2"
              lines="two"
            >
              <v-list-item v-for="({ item, itemIndex }) in feedVirtualCards" :key="item.id" :ref="(el) => registerFeedCard(el, item, itemIndex)" @click="openHomeItem(item)">
                <template #title>
                  <span v-if="item.source !== 'folder'" class="cover-link-title">{{ getGalleryTitle(item) }}</span>
                  <span v-else class="cover-link-title">{{ getGalleryTitle(item) }}</span>
                </template>
                <template #subtitle>
                  <CardRatingBadge
                    v-if="itemRatingValue(item) !== null"
                    class="d-flex align-center ga-1 list-rating-row"
                    :value="itemRatingValue(item)"
                  />
                  <div class="text-caption text-medium-emphasis text-truncate d-flex align-center ga-2 list-meta-row">
                    <CardProgressBadge
                      v-if="itemProgressPercent(item) !== null"
                      class="progress-badge-inline"
                      :percent="itemProgressPercent(item)"
                      :title="t('home.progress.title', { percent: itemProgressPercent(item) })"
                    />
                    <!-- ZING-23: the category capsule the grid card overlays on
                         its cover joins the metadata line here too -- the same
                         non-empty visibility rule and the same colour functions
                         as FeedCard's cover badge, rendered as ONE lightweight
                         inline span (no absolute positioning, no row-height
                         change). The subtitle text drops its category segment
                         (the badge spells it out), so time and page count keep
                         the truncation budget on narrow screens. The reads stay
                         in this render effect, so an in-place category edit
                         still repaints the badge when the row is patched.
                         This block mirrors the paged branch's subtitle
                         exactly -- keep the two in sync. -->
                    <span
                      v-if="categoryLabel(item)"
                      class="cat-badge cat-badge-inline"
                      :style="categoryBadgeStyle(item)"
                      :title="categoryLabel(item)"
                    >{{ categoryLabel(item) }}</span>
                    <span class="text-truncate">{{ itemSubtitle(item, { omitCategory: true, omitSource: true }) }}</span>
                  </div>
                </template>
                <template #prepend>
                  <div class="list-cover" @contextmenu.prevent>
                    <template v-if="item.source === 'folder'">
                      <v-icon size="20" color="amber">mdi-folder-outline</v-icon>
                    </template>
                    <template v-else>
                      <FeedCoverImage v-if="item.thumb_url" :item="item" :cover-key="previewItemKey(item)" :deferred-keys="feedDeferredKeys" alt="cover" class="cover-img list-cover-img" loading="lazy" draggable="false" @dragstart.prevent @load="onFeedImageLoaded(item, $event)" @error="onFeedImageError(item, $event)" />
                      <v-icon v-else size="18">mdi-image-outline</v-icon>
                    </template>
                  </div>
                </template>
                <template #append>
                  <v-btn
                    v-if="item.source === 'works' && item.arcid"
                    icon="mdi-play"
                    size="small"
                    variant="tonal"
                    @click.stop="startReader(item)"
                  />
                </template>
              </v-list-item>
            </v-list>

            <!-- ZING-16: the duo geometry is unchanged -- the same five
                 tracks, hinge slot and gaps. The cell style takes the
                 window-relative `localIndex`: `visibleStartIndex` is always
                 a row start (`visibleStartRow * columns`), so the column
                 mapping survives and `gridRow` stays a small relative row
                 number instead of a huge implicit row. -->
            <!-- ZING-24: the same CSS Grid container as the paged branch --
                 identical classes, identical inline geometry, identical cell
                 memo -- so a card renders identically in either mode and the
                 window's row math reads the same column count the grid
                 paints. -->
            <div
              v-else
              class="feed-grid"
              :class="{ 'feed-grid-dense': feedGridDense, 'feed-grid-ultra': feedGridUltraNarrow, 'duo-feed-grid': dualScreenActive, 'duo-feed-left': dualScreenActive && showMobilePreview }"
              :style="feedGridStyle()"
            >
              <div
                v-for="({ item, itemIndex }, localIndex) in feedVirtualCards"
                :key="item.id"
                class="feed-grid-cell"
                :style="feedCellStyle(itemIndex, localIndex)"
                v-memo="[item, itemIndex, localIndex, homeViewMode, dualScreenActive, dualScreenActive && showMobilePreview, feedGridDensity.duoPerPanel]"
              >
                <FeedCard
                  v-memo="[item, itemIndex, homeViewMode, previewItemKey(item)]"
                  :item="item"
                  :item-index="itemIndex"
                  :view-mode="homeViewMode"
                  :preview-key="previewItemKey(item)"
                  :deferred-keys="feedDeferredKeys"
                  @register-card="registerFeedCard"
                  @card-click="onCardClick"
                  @card-touch-start="onCardTouchStart"
                  @card-touch-move="onCardTouchMove"
                  @card-touch-end="onCardTouchEnd"
                  @card-touch-cancel="onCardTouchCancel"
                  @card-mouse-enter="onCardMouseEnter"
                  @card-mouse-move="onCardMouseMove"
                  @card-mouse-leave="onCardMouseLeave"
                  @cover-loaded="onFeedImageLoaded"
                  @cover-error="onFeedImageError"
                />
              </div>
            </div>
          </div>
          </template>

          <div ref="homeSentinel" class="home-sentinel" />
          <!-- The bottom affordance is the one place the two presentation modes
               must not overlap: an appending feed offers "load more", a paged
               feed offers a page bar. Exactly one of them is ever rendered. -->
          <div v-if="!feedPaged" class="d-flex justify-center py-2" :class="{ 'duo-left-band': dualScreenActive }">
            <v-btn
              v-if="!activeHomeState.loading"
              color="primary"
              variant="tonal"
              @click="onManualLoadMoreClick"
            >{{ t('common.load_more') }}</v-btn>
          </div>
          <FeedPager
            v-else
            :class="{ 'duo-left-band': dualScreenActive }"
            :visible="!isPlaceholderHomeTab()"
            :page="feedPage"
            :page-size="feedPageSize"
            :can-prev="feedCanPrev"
            :can-next="feedCanNext"
            :max-page="feedMaxJump"
            :loading="activeHomeState.loading"
            :t="t"
            @prev="onPagerPrev"
            @next="onPagerNext"
            @jump="onPagerJump"
          />
          <!-- Pull-to-page never replaces the page bar: it is an extra gesture on
               top of it, and it is only offered while there is a next page. -->
          <FeedPullToPage
            v-if="feedPaged && feedPullToPage && feedCanNext"
            :class="{ 'duo-left-band': dualScreenActive }"
            :next-page="feedPage + 1"
            :busy="activeHomeState.loading"
            :t="t"
            @advance="onPagerNext"
          />
          <div v-if="activeHomeState.loading" class="text-center py-3"><v-progress-circular indeterminate color="primary" size="24" /></div>
          <div v-else-if="!filteredHomeItems.length" class="text-center text-medium-emphasis py-8">
            <template v-if="libraryEmptyWithoutFilters">
              <div class="text-body-1 mb-1">{{ t('home.empty_library') }}</div>
              <div class="text-caption mb-3">{{ t('home.empty_library_hint') }}</div>
              <v-btn color="primary" variant="tonal" prepend-icon="mdi-upload" @click="goToUploader">
                {{ t('home.empty_library_action') }}
              </v-btn>
            </template>
            <template v-else>{{ t('home.empty') }}</template>
          </div>
          </div>

          <div
            v-if="longPressPickerOpen"
            class="longpress-picker-backdrop"
            @click="closeLongPressPicker(true)"
          />

          <div
            v-if="longPressPickerOpen && longPressPickerItems.length"
            ref="longPressPickerHost"
            class="longpress-picker-host"
            :style="longPressPickerStyle"
            @touchstart.stop
            @touchmove.stop.prevent="onCardTouchMove($event)"
            @touchend.stop.prevent="onCardTouchEnd($event)"
            @touchcancel.stop.prevent="onCardTouchCancel"
            @contextmenu.prevent
          >
            <v-card class="longpress-picker-card" :style="longPressCardStyle" variant="flat">
              <div class="longpress-picker-track">
                <div
                  v-for="(lpItem, lpIndex) in longPressPickerItems"
                  :key="`lp-${previewItemKey(lpItem) || lpItem.id || lpIndex}`"
                  class="longpress-picker-item"
                  :class="{ active: lpIndex === longPressPickerIndex, inactive: lpIndex !== longPressPickerIndex }"
                >
                  <div class="longpress-picker-thumb-wrap">
                    <img v-if="lpItem.thumb_url" :src="lpItem.thumb_url" alt="cover" class="longpress-picker-thumb" draggable="false" @dragstart.prevent @contextmenu.prevent />
                    <div v-else class="longpress-picker-thumb-fallback"><v-icon size="18">mdi-image-outline</v-icon></div>
                    <div v-if="lpIndex !== longPressPickerIndex" class="longpress-picker-mask" />
                  </div>
                  <div class="longpress-picker-title">{{ getGalleryTitle(lpItem) }}</div>
                </div>
              </div>
            </v-card>
          </div>

          <div
            v-if="effectivePreviewUiMode === 'desktop' && showDesktopHoverPreview && desktopHoverPreviewItem"
            :key="desktopHoverPreviewKey"
            class="desktop-hover-ghost"
            :style="{ left: `${desktopHoverPreviewX}px`, top: `${desktopHoverPreviewY}px` }"
            @mouseenter="clearDesktopHoverTimer"
            @mouseleave="onGhostPreviewLeave"
            @contextmenu.prevent
          >
            <v-card elevation="12" class="rounded-lg overflow-hidden border bg-surface" width="480">
              <PreviewCard
                :item="desktopHoverPreviewItem"
                :is-mobile="false"
                presentation-mode="desktop-popover"
                :popover-max-height-px="desktopHoverPreviewMaxHeightPx"
                :hide-start-button="false"
                :t="t"
                :get-gallery-title="getGalleryTitle"
                :item-hover-tags="itemHoverTags"
                :is-tag-filter-active="isTagFilterActive"
                :is-favorited="isFavorited(desktopHoverPreviewItem)"
                :item-rating-value="itemRatingValue"
                :allow-delete-local="isLocalScope()"
                :action-handedness="effectiveHandedness"
                :action-layout-context="previewActionLayoutContext"
                @start-reader="startReader"
                @start-reader-at-page="startReaderAtPage"
                @favorite-toggle="requestFavoriteToggle"
                @delete-local="requestLocalDelete"
                @toggle-tag="toggleTagFilter"
              @apply-tag-filter="onPreviewApplyTagFilter"
                @set-rating="setItemRating"
                @hydrated="onPreviewHydrated"
                @image-error="onImageError"
                @meta-updated="onPreviewMetaUpdated"
                @edit-mode-changed="onGhostEditModeChange"
              />
            </v-card>
          </div>

          <transition :name="mobilePreviewTransitionName">
            <div
              v-if="showMobilePreview && resolvedMobilePreviewItem"
              class="mobile-preview-fullscreen"
              :class="[mobilePreviewPaneClass, { 'duo-detail-right': dualScreenActive }]"
              @touchstart.stop="onMobilePreviewTouchStart"
              @touchmove.stop="onMobilePreviewTouchMove"
              @touchend.stop="onMobilePreviewTouchEnd"
              @touchcancel.stop="onMobilePreviewTouchCancel"
            >
              <!-- ZING-21: left-handed users get the [←][⌂] control group
                   mirrored to the right edge; right-handed keeps the historic
                   arrangement. ZING-37 moved the phone sheet's ACTION row onto
                   the tablet edge-docking rule -- this toolbar mirror is
                   deliberately unchanged. -->
              <div class="mobile-preview-toolbar" :class="{ 'mobile-preview-toolbar-mirror': effectiveHandedness === 'left' }">
                <div class="d-flex ga-2 align-center">
                  <v-btn size="small" icon="mdi-arrow-left" color="primary" variant="tonal" @click="closeMobilePreview" />
                  <v-btn size="small" icon="mdi-home-variant-outline" color="secondary" variant="tonal" @click="closeAllOverlayPanels" />
                </div>
                <div class="text-caption text-medium-emphasis">{{ t('home.search.quick_title') }}</div>
              </div>
              <div class="mobile-preview-body">
                <PreviewCard
                  :item="resolvedMobilePreviewItem"
                  :is-mobile="true"
                  presentation-mode="mobile-panel"
                  :defer-thumb-load-ms="previewThumbDeferMs"
                  :hide-start-button="false"
                  :t="t"
                  :get-gallery-title="getGalleryTitle"
                  :item-hover-tags="itemHoverTags"
                  :is-tag-filter-active="isTagFilterActive"
                  :is-favorited="isFavorited(resolvedMobilePreviewItem)"
                  :item-rating-value="itemRatingValue"
                  :allow-delete-local="isLocalScope()"
                  :action-handedness="effectiveHandedness"
                  :action-layout-context="previewActionLayoutContext"
                  @start-reader="startReader"
                  @start-reader-at-page="startReaderAtPage"
                  @favorite-toggle="requestFavoriteToggle"
                  @delete-local="requestLocalDelete"
                  @toggle-tag="toggleTagFilter"
                  @apply-tag-filter="onPreviewApplyTagFilter"
                  @set-rating="setItemRating"
                  @hydrated="onPreviewHydrated"
                  @image-error="onImageError"
                  @meta-updated="onPreviewMetaUpdated"
                />
              </div>
            </div>
          </transition>

          <v-dialog v-model="deleteDialogOpen" :content-class="paneClass('home-delete-content')" max-width="560" :z-index="3200">
            <v-card class="pa-4" variant="flat">
              <div class="text-subtitle-1 font-weight-medium mb-2">{{ t('home.local.delete.title') }}</div>
              <div class="text-body-2 mb-2">{{ t('home.local.delete.hint') }}</div>
              <v-switch v-model="deleteDialogDeleteFiles" color="error" inset hide-details :label="t('home.local.delete.files')" class="mb-2" />
              <v-switch v-model="deleteDialogDeleteDb" color="warning" inset hide-details :label="t('home.local.delete.db')" class="mb-2" />
              <v-switch v-model="deleteDialogDeleteReadEvents" color="error" inset hide-details :label="t('home.local.delete.events')" class="mb-2" />
              <v-alert
                v-if="deleteDialogDeleteReadEvents"
                type="error"
                variant="tonal"
                density="compact"
                class="mb-2"
              >{{ t('home.local.delete.events_warn') }}</v-alert>
              <v-checkbox
                v-if="deleteDialogDeleteReadEvents"
                v-model="deleteDialogDangerConfirmed"
                density="compact"
                hide-details
                :label="t('home.local.delete.events_confirm')"
              />
              <div class="d-flex justify-end ga-2 mt-3">
                <v-btn variant="text" @click="deleteDialogOpen = false">{{ t('home.image_upload.cancel') }}</v-btn>
                <v-btn color="error" variant="flat" :disabled="deleteDialogDeleteReadEvents && !deleteDialogDangerConfirmed" @click="applyLocalDelete">{{ t('common.delete') }}</v-btn>
              </div>
            </v-card>
          </v-dialog>

          <v-dialog v-model="imageSearchDialog" :content-class="paneClass('home-image-search-content')" max-width="560">
            <v-card class="pa-4" variant="flat">
              <div class="text-subtitle-1 font-weight-medium mb-2">{{ t('home.image_upload.title') }}</div>
              <div
                class="upload-dropzone"
                :class="{ active: imageDropActive }"
                @dragover.prevent="imageDropActive = true"
                @dragleave.prevent="imageDropActive = false"
                @drop.prevent="onImageDrop"
                @click="triggerImagePicker"
              >
                <div class="text-body-2">{{ selectedImageFile ? selectedImageFile.name : t('home.image_upload.hint') }}</div>
                <div class="text-caption text-medium-emphasis">{{ t('home.image_upload.subhint') }}</div>
              </div>
              <input ref="imageFileInputRef" type="file" accept="image/*" class="d-none" @change="onImagePickChange" />
              <v-text-field
                v-model="imageSearchQuery"
                class="mt-3"
                density="compact"
                variant="outlined"
                :label="t('home.search.extra_text')"
                :hint="t('home.search.extra_text_hint')"
                persistent-hint
                @keyup.enter="runImageUploadSearch"
              />
              <div class="d-flex ga-2 mt-3 justify-end">
                <v-btn variant="text" @click="imageSearchDialog = false">{{ t('home.image_upload.cancel') }}</v-btn>
                <v-btn color="primary" :disabled="!selectedImageFile" @click="runImageUploadSearch">{{ t('home.image_upload.search') }}</v-btn>
              </div>
            </v-card>
          </v-dialog>

          <v-dialog v-model="homeFiltersOpen" class="home-filter-overlay" :content-class="paneClass('home-filter-content')" max-width="680" :z-index="3200">
            <v-card class="pa-4 home-filter-sheet" variant="flat">
              <div class="text-subtitle-1 font-weight-medium mb-2">{{ t('home.filter.title') }}</div>
              <div class="text-caption text-medium-emphasis mb-3">{{ t('home.filter.hint') }}</div>

              <div class="d-flex align-center justify-space-between mb-2">
                <div class="text-body-2">{{ t('home.filter.categories') }}</div>
                <div class="d-flex ga-2">
                  <v-btn size="small" variant="text" color="primary" @click="selectAllHomeFilterCategories">{{ t('home.filter.select_all') }}</v-btn>
                  <v-btn size="small" variant="text" color="medium-emphasis" @click="clearAllHomeFilterCategories">{{ t('home.filter.select_none') }}</v-btn>
                </div>
              </div>

              <div class="mb-4 home-filter-categories">
                <v-btn
                  v-for="cat in pinnedHomeFilterCategoryDefs"
                  :key="`f-${cat.key}`"
                  class="category-btn text-caption font-weight-bold"
                  height="32"
                  rounded="lg"
                  variant="flat"
                  :style="homeFilterCategoryStyle(cat.key, cat.color)"
                  @click="toggleHomeFilterCategory(cat.key)"
                >
                  <span class="text-truncate">{{ categoryLabelFor(cat) }}</span>
                </v-btn>
              </div>

              <v-autocomplete
                v-model="homeFilters.tags"
                v-model:search="filterTagInput"
                :items="filterTagSuggestions"
                :menu-props="{ contentClass: tagMenuContentClass, location: tagMenuLocation }"
                multiple
                chips
                closable-chips
                clearable
                variant="outlined"
                density="compact"
                color="primary"
                :label="t('home.filter.tags')"
                :hint="t('home.filter.tags_hint')"
                persistent-hint
                class="mb-2"
              />

              <div class="mt-1 mb-2">
                <div class="d-flex align-center justify-space-between mb-1">
                  <div class="text-body-2">{{ t('home.filter.min_rating') }}</div>
                  <div class="text-caption text-medium-emphasis">{{ Number(homeFilters.minRating || 0).toFixed(1) }}★</div>
                </div>
                <v-slider
                  v-model="homeFilters.minRating"
                  :min="0"
                  :max="5"
                  :step="0.5"
                  color="amber"
                  thumb-label
                  density="compact"
                  hide-details
                />
              </div>


              <div class="d-flex justify-space-between mt-2">
                <v-btn size="small" :color="config.SEARCH_TAG_SMART_ENABLED ? 'primary' : undefined" :variant="config.SEARCH_TAG_SMART_ENABLED ? 'tonal' : 'outlined'" @click="config.SEARCH_TAG_SMART_ENABLED = !config.SEARCH_TAG_SMART_ENABLED">
                  {{ t('home.filter.smart') }}
                </v-btn>
              </div>

              <div class="d-flex justify-space-between align-center mt-3">
                <v-btn variant="text" @click="clearHomeFilters">{{ t('home.filter.clear') }}</v-btn>
                <div class="d-flex ga-2">
                  <v-btn variant="text" @click="cancelHomeFilters">{{ t('home.filter.cancel') }}</v-btn>
                  <v-btn color="primary" variant="flat" @click="applyHomeFilters">{{ t('home.filter.apply') }}</v-btn>
                </div>
              </div>
            </v-card>
          </v-dialog>

          <v-dialog v-model="quickSearchOpen" :content-class="paneClass('home-quick-search-content')" max-width="560">
            <v-card class="pa-4" variant="flat">
              <div class="text-subtitle-1 font-weight-medium mb-2">{{ t('home.search.quick_title') }}</div>
              <v-text-field
                v-model="homeSearchQuery"
                density="compact"
                hide-details
                :label="t('home.search.placeholder')"
                variant="outlined"
                @keyup.enter="runQuickSearch"
              />
              <div class="d-flex ga-2 mt-3 justify-end">
                <v-btn variant="text" @click="quickSearchOpen = false">{{ t('home.image_upload.cancel') }}</v-btn>
                <v-btn color="primary" variant="tonal" @click="runQuickSearch">{{ t('home.search.go') }}</v-btn>
                <v-btn color="secondary" variant="tonal" @click="quickImageSearch">{{ t('home.image_upload.title') }}</v-btn>
                <v-btn color="primary" variant="text" @click="openQuickFilters">{{ t('home.filter.title') }}</v-btn>
              </div>
            </v-card>
          </v-dialog>

          <TagExploreOverlay
            v-model="tagExploreOpen"
            :seed-tag="tagExploreSeedTag"
            :is-mobile="isMobile"
            :preview-ui-mode="effectivePreviewUiMode"
            :preview-drawer-side="effectiveHandedness"
            :occluded-side="occludedPaneSide"
            :desktop-anchor-x="desktopHoverPreviewX"
            :desktop-anchor-y="desktopHoverPreviewY"
            :category-defs="localCategoryDefs"
            :config="config"
            :allow-delete-local="isLocalScope()"
            :t="t"
            :get-gallery-title="getGalleryTitle"
            :item-subtitle="itemSubtitle"
            :item-hover-tags="itemHoverTags"
            :is-favorited="isFavorited"
            :item-rating-value="itemRatingValue"
            :category-label="categoryLabel"
            :category-badge-style="categoryBadgeStyle"
            @close-all="closeAllOverlayPanels"
            @start-reader="startReader"
            @start-reader-at-page="startReaderAtPage"
            @favorite-toggle="requestFavoriteToggle"
            @delete-local="requestLocalDelete"
            @set-rating="setItemRating"
            @hydrated="onPreviewHydrated"
            @image-error="onImageError"
            @meta-updated="onPreviewMetaUpdated"
          />

          <v-dialog v-model="localSortOpen" class="home-sort-overlay" :content-class="paneClass('home-sort-content')" max-width="520" :z-index="3200">
            <v-card class="pa-4" variant="flat">
              <div class="text-subtitle-1 font-weight-medium mb-3">{{ t('home.local.sort.title') }}</div>
              <v-radio-group v-model="localSortBy" color="primary" hide-details>
                <v-radio :label="t('home.local.sort.xp')" value="xp" />
                <v-radio :label="t('home.local.sort.alphabetical')" value="title" />
                <v-radio :label="t('home.local.sort.date_added')" value="date_added" />
              </v-radio-group>
              <v-switch
                v-model="localSortAsc"
                color="primary"
                inset
                hide-details
                class="mt-2"
                :label="localSortAsc ? t('home.local.sort.asc') : t('home.local.sort.desc')"
              />
              <div class="d-flex justify-end ga-2 mt-4">
                <v-btn variant="text" @click="localSortOpen = false">{{ t('home.image_upload.cancel') }}</v-btn>
                <v-btn color="primary" @click="applyLocalSort">{{ t('home.filter.apply') }}</v-btn>
              </div>
            </v-card>
          </v-dialog>
  </div>
</template>

<script>
import { markRaw, reactive } from "vue";
import { useDashboardStore } from "../stores/dashboardStore";
import { useLayoutStore } from "../stores/layoutStore";
import { useReaderQueueStore } from "../stores/readerQueueStore";
import { useToastStore } from "../stores/useToastStore";
import { useUploadDialogStore } from "../stores/uploadDialogStore";
import { useDualScreen } from "../composables/useDualScreen";
import PreviewCard from "../components/dashboard/PreviewCard.vue";
import TagExploreOverlay from "../components/dashboard/TagExploreOverlay.vue";
import FeedPager from "../components/dashboard/FeedPager.vue";
import FeedPullToPage from "../components/dashboard/FeedPullToPage.vue";
import CardProgressBadge from "../components/dashboard/CardProgressBadge.vue";
import CardRatingBadge from "../components/dashboard/CardRatingBadge.vue";
import FeedCard from "../components/dashboard/FeedCard.vue";
import { resolveEffectiveHandedness } from "../utils/previewHandedness";
import { handednessSide, screenForRect } from "../utils/dualPaneLayout";
import {
  FEED_SCROLL_SAME,
  FEED_SCROLL_STALE,
  classifyFeedScrollRestore,
  clearFeedScroll,
  forgetFeedScroll,
  readFeedScroll,
  writeFeedScroll,
} from "../utils/feedScrollMemory";
import {
  deleteLocalGallery,
} from "../api";
import { getCategoryLabel } from "../utils/categoryPresets";
import { mergeMetaEditIntoItem } from "../utils/metaEditMerge";
import { galleryPickerLayout } from "../utils/galleryPickerLayout";
import { duoFeedCellStyle, duoFeedGridStyle as buildDuoFeedGridStyle } from "../utils/duoFeedGrid";
import {
  FEED_GRID_AUTO_GAP_PX,
  FEED_GRID_GAP_KEYS,
  FEED_GRID_PRESETS,
  normalizeFeedGridColumns,
  normalizeFeedGridGap,
  normalizeFeedGridPreset,
  resolveFeedGridDensity,
} from "../utils/feedGridDensity";
import {
  FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS,
  FEED_VIRTUAL_MAX_RENDERED_ITEMS,
  feedVirtualAnchorTarget,
  feedVirtualBrowseAnchor,
  feedVirtualGrid,
  feedVirtualViewportRowRange,
  sliceFeedVirtualItems,
} from "../utils/feedVirtualGrid";

import { createFeedCoverWindow, FEED_THUMB_PLACEHOLDER } from "../utils/feedCoverWindow";
import FeedCoverImage from "../components/FeedCoverImage.vue";
import VisualOptionCard from "../components/VisualOptionCard.vue";
import { FEED_GRID_DENSITY_ART } from "../utils/visualOptionArt";

// ZING-16: measured row geometry per layout signature (the engine's
// `rowHeightCache`). Module scope, like feedScrollMemory: the cache has to
// survive <KeepAlive> deactivation and a remount, so a deep-scroll restore
// lands on real row heights immediately instead of re-measuring first.
// Key = feedVirtualLayoutKey; value = { rowHeight, rowGap }.
// REACTIVE: the engine reads the cache inside `feedVirtualGridSnapshot`, so
// a write must invalidate that computed -- a plain Map would leave the
// padding/total-height geometry stale until an unrelated dependency changed.
const FEED_VIRTUAL_ROW_HEIGHT_CACHE = reactive(new Map());

// ZING-17 (review #1): the content origin each layout signature was last
// measured at. The open/close landings PREDICT the new signature's origin
// from it before the DOM patch (the duo header band / the drawer padding
// move the list top mid-transition), so the first scrollTo lands exact and
// the post-paint refine verifies instead of paying a second window remount.
// Bookkeeping only -- never rendered, so a plain Map is fine here (the
// reactive cache above feeds the window computeds; this one feeds landings).
const FEED_VIRTUAL_OFFSET_BY_KEY = new Map();

// First-frame estimates until the first real measurement lands (the cache
// above overrides them per layout key). Grid rows are cover aspect plus the
// text block below it; list rows are the dense two-line row. The row GAP is
// NOT estimated here anymore (ZING-24): `_feedVirtualRowEstimate` reads it
// from the resolved grid density, so the first frame already seeds the
// configured gap instead of the hardcoded 24/12.
// These only seed the very first paint before any row exists.
// ZING-23 AB arbitration (B2): the list row's cold-start estimate matches the
// measured gallery row height (title + rating row + the 20px metadata row the
// `list-meta-row` rule locks), so the first frame is not seeded with a stride
// 16px short of the real rows.
const FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES = { wide: 280, compact: 244, list: 88 };

// What a tap on the page is allowed to mean instead of "put the tablet preview
// away". Galleries stay galleries, controls stay controls, and a panel that
// captures its own clicks keeps them; everything else in the shell is the blank
// space between them.
const SHELL_CLICK_KEEPS_PREVIEW = [
  ".home-card",
  ".v-btn",
  ".v-btn-toggle",
  ".v-chip",
  ".v-list-item",
  ".v-field",
  ".v-selection-control",
  ".v-slider",
  ".v-rating",
  ".v-pagination",
  ".v-overlay-container",
  ".mobile-preview-fullscreen",
  ".longpress-picker-host",
  ".longpress-picker-backdrop",
  ".tag-explore-host",
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  '[role="button"]',
].join(", ");

// How long the long-press picker stays up before its own opening touch is
// allowed to mean "select this one". The picker is summoned after a 430ms hold,
// so the touch that opened it has not ended yet; without this window that same
// touchend commits the selection and the picker is gone the moment it appears.
const LONG_PRESS_OPEN_GRACE_MS = 260;

// The user-input events that cancel the anchor settle correction (ZING-16):
// once the user owns the window, the 300ms correction must never roll the
// position back. They register with `capture: true` and MUST be removed with
// the matching flag -- a bare removeEventListener would not match them.
const FEED_ANCHOR_USER_INPUT_EVENTS = ["touchstart", "wheel", "pointerdown", "keydown"];

// ZING-17: how far the live scroll may sit from a preview anchor's landing
// offset and still count as "opened and closed right away". Beyond it the
// user browsed with the pane open, and the close must return to the CURRENT
// card -- browser scroll rounding must not misread that as a browse.
const FEED_PREVIEW_BROWSE_TOLERANCE_PX = 8;
// ZING-19: the bounded window a `router.back()` preview close gets to land
// before a `replace` rewrite takes over -- long enough for the popstate +
// router navigation to settle on a real device, short enough that a failed
// back never leaves the pane visible.
const PREVIEW_BACK_FALLBACK_MS = 120;

// A long press is meant to stay put. The browser owns vertical panning from the
// first movement, so any real vertical travel before the 430ms timer fires means
// the hand is scrolling, not holding: cancel the hold instead of opening a picker
// into a gesture the browser has already claimed. Horizontal scrub is allowed a
// little more slack, because untouched jitter on a held finger is usually lateral.
const LONG_PRESS_MOVE_SLOP = 12;
const LONG_PRESS_VERTICAL_SLOP = 8;

// Background feed refresh cadence. The 30s tick only ever *checks* staleness;
// the refresh itself is gated by `_canAutoRefreshFeedNow()`, because a stale
// feed behind a deep scroll position, an open preview pane or an in-flight
// anchor restore must not be yanked back to page one.
const AUTO_REFRESH_INTERVAL_MS = 30000;
const AUTO_REFRESH_TTL_MS = 5 * 60 * 1000;
// How far from the top still counts as "at the top" for the whole-table
// refresh: browsers round scroll offsets, so exact zero is too strict.
const AUTO_REFRESH_TOP_SLOP = 16;

// Shared singleton: the shell already owns the probe, this page only reads the
// result and offers the switch. Calling the composable again is free.
const dualScreen = useDualScreen();

/**
 * ZING-27: the desktop hover ghost's placement AND its card's height budget
 * from ONE computation -- the same source, so they can never disagree again
 * (the historic 82vh placement vs 85vh card cap left the card's bottom edge
 * ~20px below the viewport at 1440x900).
 *
 * The ghost docks beside the hovered card (right edge preferred, left edge
 * fallback), clamped into the viewport's safe margin. The card's max-height
 * is then everything left between the ghost's top and the viewport bottom
 * minus the ghost's outer-card border (1px per side), capped at the
 * placement height. max-height only LIMITS: short content keeps its natural
 * height and shows no scrollbar, long content scrolls inside the card --
 * the card is the only scroller and its bottom edge stays in the viewport
 * at 950 / 960 / 961 / 1440px and at any window size.
 */
function resolveDesktopHoverPosition(rect, viewport) {
  const vw = Math.max(0, Number(viewport?.width || 0));
  const vh = Math.max(0, Number(viewport?.height || 0));
  const PANEL_W = 480; // the ghost's outer card width (its template width prop)
  const GAP = 6;
  const MARGIN = 8; // viewport safe margin on every side
  const GHOST_CHROME = 2; // the outer card's 1px border, top and bottom
  const rightX = Number(rect?.right || 0) + GAP;
  const leftX = Number(rect?.left || 0) - PANEL_W - GAP;
  let x = rightX;
  if (x + PANEL_W > vw - MARGIN) x = Math.max(MARGIN, leftX);
  let y = Number(rect?.top || 0);
  const panelH = Math.round(vh * 0.82); // the ghost's available height
  if (y + panelH > vh - MARGIN) y = Math.max(MARGIN, vh - panelH - MARGIN);
  x = Math.round(Math.max(MARGIN, x));
  y = Math.round(Math.max(MARGIN, y));
  // Same source: the card budget is the placement height -- or the real space
  // left below the ghost when that is smaller -- minus the outer card border.
  const spaceBelow = vh - MARGIN - y;
  const maxHeightPx = Math.max(0, Math.min(panelH, spaceBelow) - GHOST_CHROME);
  return { x, y, maxHeightPx, panelH };
}

export default {
  name: "DashboardScopePage",
  props: {
    scope: { type: String, default: "local" },
  },
  components: { PreviewCard, TagExploreOverlay, FeedPager, FeedPullToPage, CardProgressBadge, CardRatingBadge, FeedCard, FeedCoverImage, VisualOptionCard },
  data() {
    return {
      feedDeferredKeys: new Set(),
      _autoRefreshTimer: null,
      _syncingRouteTab: false,
      deleteDialogOpen: false,
      deleteDialogItem: null,
      deleteDialogDeleteFiles: false,
      deleteDialogDeleteDb: false,
      deleteDialogDeleteReadEvents: false,
      deleteDialogDangerConfirmed: false,
      showDesktopHoverPreview: false,
      desktopHoverPreviewItem: null,
      desktopHoverPreviewX: 0,
      desktopHoverPreviewY: 0,
      desktopHoverPreviewKey: 0,
      // ZING-27: the card's height budget, bound from the SAME position
      // computation that placed the ghost (resolveDesktopHoverPosition).
      desktopHoverPreviewMaxHeightPx: 0,
      // ZING-22: while the ghost's card is in its edit variant, the pointer
      // legitimately leaves the ghost (the form's select menus teleport to the
      // body) -- the ghost must not close out from under the form.
      desktopGhostEditActive: false,
      _hoverLeaveTimer: null,
      _hoverOpenTimer: null,
      _hoverPendingItem: null,
      _hoverPendingPos: null,
      _hoverOpenDelayMs: 500,
      _hoverInsidePreview: false,
      _hoverTargetRect: null,
      tempMobileItem: null,
      isTouchInteraction: false,
      viewportWidth: 0,
      // ZING-16: row-based virtual grid state for the infinite feed. The
      // template reads only the derived scalar computeds below, so a scroll
      // pixel that lands inside the same row window patches nothing.
      feedVirtualScrollY: 0,
      // ZING-24 review #1/#2: the feed zone's OWN content width in px, kept
      // current by a ResizeObserver on `homeItemsZone` (and by
      // `_measureFeedVirtualLayout` as the no-observer fallback). The
      // sidebar rail, the tablet drawer and the duo split all move it WITHOUT
      // a window resize, and both the dense threshold and the adaptive cover
      // height read it -- the window innerWidth misses the ~260px rail and
      // overestimated every card width.
      feedContentWidthPx: 0,
      // The zone's ResizeObserver handle. Bookkeeping only -- never rendered.
      _feedZoneRo: null,
      feedVirtualViewportHeight: 0,
      feedVirtualListOffsetTop: 0,
      // Stamp of the last row-window the geometry measurement ran for, so
      // `updated()` does not re-measure on every unrelated re-render.
      feedVirtualMeasuredStamp: "",
      // ZING-19: the same stamp guard for the virtual-window cover release --
      // one `markNear` pass per row window, never per re-render.
      _feedVirtualCoverReleaseStamp: "",
      // rAF handles: scroll coalescing and the resize-debounced remeasure.
      // Bookkeeping only -- never rendered.
      _feedVirtualScrollRaf: 0,
      _feedVirtualMeasureRaf: 0,
      // The double-rAF handle of the pending post-paint row measurement.
      _feedVirtualRowMeasureRaf: 0,
      _leftPreviewPrevRail: null,
      _mobilePreviewSwipeTracking: false,
      _mobilePreviewSwipeStartX: 0,
      _mobilePreviewSwipeStartY: 0,
      _mobilePreviewSwipeLastX: 0,
      _mobilePreviewSwipeLastY: 0,
      tagExploreOpen: false,
      tagExploreSeedTag: "",
      longPressPickerOpen: false,
      longPressPickerItems: [],
      longPressPickerIndex: 0,
      longPressPickerLayout: null,
      _longPressTimer: null,
      _longPressActive: false,
      _longPressStartX: 0,
      _longPressStartY: 0,
      _longPressMoveX: 0,
      _longPressMoveY: 0,
      _longPressBaseIndex: 0,
      _longPressSuppressClickUntil: 0,
      // When the picker went up, so the end event from its opening touch can be
      // told apart from a real selection.
      _longPressOpenedAt: 0,
      _longPressAnchorY: 0,
      // The class suppresses selection/callouts without changing touch-action, so a
      // normal vertical scroll remains native from the first movement. Marking the
      // DOM element directly keeps this out of the render graph: a touchstart must
      // not re-render the whole feed just to put one card into its pressed state.
      _pressedCardEl: null,
      // Set once per gesture when vertical travel (or too much travel) means the
      // browser owns the pan. It is reset at touchstart, not at close, so a single
      // gesture cannot re-enter the abort path on every move event.
      _longPressCancelled: false,
      // The offsets themselves live in feedScrollMemory (module scope, so they
      // outlive a remount); these two only guard the restore in flight.
      _feedRestoreUntil: 0,
      _feedRestoreTarget: 0,
      // Set by any user input inside a restore window: the settle correction
      // must never roll back a position the user has taken over.
      _feedAnchorSettleCancelled: false,
      // Handles of the anchor retry window (clamp timer, settle timer, the
      // user-input cancel handler): `_clearFeedAnchorRetry` owns their
      // teardown, so overlapping schedules and KeepAlive exits leak nothing.
      _feedAnchorClampTimer: 0,
      _feedAnchorSettleTimer: 0,
      _feedAnchorSettleHandler: null,
      // Set when the presentation is switched from another route: the feed that is
      // waiting for us was rebuilt, so it wants the top rather than an old offset.
      _feedPendingTop: false,
      // ZING-17 (review round 3): when a preview landing completed and on
      // which tick kind -- the CDP measurement adds its rAF2 ticks from here
      // instead of stacking an extra rAF. Bookkeeping only.
      _feedPreviewLandMark: null,
      // Row ids captured alongside each remembered offset, so a restore can tell
      // "the same list" from "a different list that happens to be the same length".
      // Deliberately non-reactive-prefixed: it is bookkeeping, never rendered.
      _feedRowIdsByKey: null,
      // The pre-detour place: the scroll offset AND the target card, captured
      // before a Preview Card / reader opens and consumed when the feed is
      // looked at again. Bookkeeping only -- never rendered.
      _feedAnchor: null,
      // rowKey -> card element, so a restore can measure the target card's
      // live viewport position after the layout settles. The Map is markRaw'd
      // when created: DOM nodes stay raw, out of the render graph.
      _feedAnchorEls: null,
      // False while <KeepAlive> has the page deactivated: watchers must not
      // consume anchors or scroll a page nobody is looking at.
      _pageActive: true,
      // Guards a close against a slower earlier close's `.finally()` re-arming the
      // rail or resurrecting the pane.
      _previewCloseSeq: 0,
      // ZING-19: true while THIS page owns the single pushed preview history
      // entry (the first `openDetailCard` push). Panel-internal card switches
      // `replace` it, so one Android/browser Back pops straight past the pane
      // instead of replaying every preview card. Deep links, reloads and the
      // reader-origin reopen enter by `replace` and keep it false, so their
      // close rewrites the query instead of popping an entry that was never
      // pushed. Bookkeeping only -- never rendered.
      _previewHistoryPushed: false,
      // ZING-17: preview landing bookkeeping. Every open/close landing takes a
      // token; a stale rAF/nextTick checks it before writing, so a close, a
      // card switch or a deactivated page retires the previous landing. While
      // a landing owns the window, the scroll-sync rAF must not re-point the
      // virtual window at the relayout's rows. Bookkeeping only.
      _feedPreviewLandToken: 0,
      _feedPreviewLandingActive: false,
      _longPressBodyPrevOverflow: "",
      _longPressBodyLocked: false,
      // ZING-28: display-settings panel open state -- the ONLY piece of the
      // panel that stays page-local. The custom-area open state, the custom
      // pick memory and every density / view choice live in the shared
      // browser-local record on `dashboardStore` (ZING-29), so the settings
      // page's density card edits the same state and both entries stay in
      // sync without a refresh.
      displaySettingsOpen: false,
      // ZING-48: the screen the display menu's trigger lives on, captured when
      // the menu opens. The app.css `--left` / `--right` rules pin the panel to
      // that screen (Vuetify's inline anchor cannot respect the band alone).
      displayMenuSide: "",
    };
  },
  computed: {
    // Shown once the device is known to be a Duo, or once the user has made a
    // choice -- on a plain phone the switch would be noise that does nothing.
    // Sorting only exists for the local library in flat mode; on favourites and
    // history the button is absent and the filter has to take the whole row,
    // otherwise the grid keeps an empty cell where sort would have been.
    showsLocalSort() {
      return this.homeTab === "local_gallery" && !this.isLocalFolderMode();
    },
    dualScreenActive() {
      return Boolean(dualScreen.state.active);
    },
    // One offset per feed, not one per component: local library, favorites and
    // history each keep their own place. Folder mode is part of the identity
    // because entering a folder is a different feed with different rows.
    feedScrollKey() {
      return this._feedScrollKeyFor(this.homeTab);
    },
    effectivePreviewUiMode() {
      // ZING-47: ONE resolution -- the shell's dual-pane probe publishes the
      // effective template (phone / tablet / desktop / duo) from the stored
      // preference, the layout viewport, touch and the device / posture
      // detection, so the settings Auto hint and this page can never disagree.
      // The width+touch ladder below is only the first-frame fallback (before
      // the probe ran) -- the same ladder the resolver itself uses.
      const resolved = String(dualScreen.state.effectiveUiMode || "").trim().toLowerCase();
      if (["phone", "tablet", "desktop", "duo"].includes(resolved)) return resolved;
      const w = Number(this.viewportWidth || (typeof window !== "undefined" ? window.innerWidth : 0) || 0);
      if (w > 0 && w < 700) {
        return "phone";
      }
      if (this.isTouchInteraction) {
        return w >= 768 ? "tablet" : "phone";
      }
      return "desktop";
    },
    useRoutePreview() {
      return this.effectivePreviewUiMode !== "desktop" || String(this.$route?.query?.detail || "") === "1";
    },
    isTabletDrawerPreview() {
      return this.effectivePreviewUiMode === "tablet" && Number(this.viewportWidth || 0) >= 768;
    },
    // ZING-47: every side-docked preview pane -- the tablet drawer AND the
    // dual-pane preview panel (auto Duo / foldable, or a manual dual-pane
    // choice on any device). Pane classes, shell padding and the transition
    // key off THIS, so a manual dual pane on a desktop docks like the tablet
    // drawer instead of falling back to the phone sheet.
    isSidePanePreview() {
      return this.isTabletDrawerPreview || this.dualScreenActive;
    },
    previewDrawerSide() {
      const side = String(this.config?.REC_PREVIEW_DRAWER_SIDE || "right").trim().toLowerCase();
      return side === "left" ? "left" : "right";
    },
    // ZING-36 AB closing: ONE layout-level handedness resolution. The desktop
    // hover ghost always renders the standard (right) layout -- mirroring a
    // fixed full-width surface by the phone/tablet preference read wrong --
    // while the phone sheet and the tablet drawer keep following the user's
    // preference. `auto` is already resolved by `effectivePreviewUiMode`
    // (width + touch), so resizing re-resolves the mode and this follows; no
    // second window-size rule exists, and the saved preference is never
    // rewritten (the settings card still shows the user's raw pick).
    effectiveHandedness() {
      return resolveEffectiveHandedness(this.effectivePreviewUiMode, this.previewDrawerSide);
    },
    // --- ZING-48: the occlusion safe area -----------------------------------
    // The band state and its real screen widths, read from the shared probe.
    // `occluded` is INDEPENDENT of the dual pane: a manual tablet pick on a
    // Duo still crosses the hinge, and the gallery sheets / menus below must
    // avoid it exactly when the settings do.
    occluded() {
      return Boolean(dualScreen.state.occluded);
    },
    occlusionGeometry() {
      return {
        gap: dualScreen.state.occlusionGap,
        leftWidth: dualScreen.state.occlusionLeftWidth,
        rightWidth: dualScreen.state.occlusionRightWidth,
        viewport: dualScreen.state.viewport,
      };
    },
    // ZING-48 review round: under a band the sheet side comes from the user's
    // RAW handedness preference. `effectiveHandedness` forces "right" for the
    // desktop template (the hover ghost keeps the standard layout), which
    // parked a left-handed user's filter / sort / tag menus on the right
    // screen whenever the desktop template was picked -- the preference, not
    // the resolved template, owns the occluded screen side.
    occludedPaneSide() {
      return handednessSide(this.config?.REC_PREVIEW_DRAWER_SIDE);
    },
    // Teleported sheet / dialog content classes: the base class carries the
    // app.css occlusion rule, the `--left` / `--right` modifier picks the
    // screen. Without a band the modifier is absent and Vuetify centers.
    // ZING-48: top toolbar and floating entries open the SAME overlay, so
    // both entries land on the same side.
    displayMenuContentClass() {
      // ZING-48: the display menu follows its TRIGGER's screen (captured on
      // open), not the hand -- the audit measured the menu clipping at the
      // seam from a right-edge button on a left-handed window.
      return this.occluded && this.displayMenuSide
        ? `feed-display-menu-content feed-display-menu--${this.displayMenuSide}`
        : "feed-display-menu-content";
    },
    // The tag-candidate menu inside the filter sheet: anchored to the field
    // (which already lives inside the sheet's screen) and capped to that
    // screen's width, so the nested teleport never presses onto the seam.
    tagMenuContentClass() {
      return this.occluded ? `home-filter-tag-menu home-filter-tag-menu--${this.occludedPaneSide}` : "home-filter-tag-menu";
    },
    tagMenuLocation() {
      if (!this.occluded) return undefined;
      return this.occludedPaneSide === "right" ? "bottom end" : "bottom start";
    },
    // ZING-21: the layout context PreviewCard's action row mirrors against.
    // The phone sheet, the tablet drawer and the duo right panel are
    // edge-docked panes (ZING-37: the phone sheet's action row follows the
    // tablet's handedness rule); only the desktop hover ghost keeps the
    // full-width standard row. Same order as the pane classes: duo wins over
    // the drawer, the drawer over the phone sheet.
    previewActionLayoutContext() {
      if (this.dualScreenActive) return "duo";
      if (this.isTabletDrawerPreview) return "tablet-drawer";
      if (this.effectivePreviewUiMode === "desktop") return "desktop";
      return "phone";
    },
    mobilePreviewPaneClass() {
      return {
        "tablet-preview-drawer": this.isSidePanePreview,
        "drawer-left": this.isSidePanePreview && this.effectiveHandedness === "left",
        "drawer-right": this.isSidePanePreview && this.effectiveHandedness !== "left",
      };
    },
    mobilePreviewTransitionName() {
      return this.isSidePanePreview ? "preview-slide-side" : "preview-slide-up";
    },
    // ZING-17: every real preview pane (phone sheet, tablet drawer, duo right
    // panel) defers the thumbnail strip past the transition's first frame --
    // cover, title, action buttons and tags paint first, the strip follows a
    // frame later. The desktop hover ghost keeps the immediate path (it never
    // passes the prop, so the component default of 0 stands).
    previewThumbDeferMs() {
      return this.isSidePanePreview ? 240 : 200;
    },
    dashboardPageShellClass() {
      return {
        "tablet-preview-open-right": this.isSidePanePreview && this.showMobilePreview && this.effectiveHandedness !== "left",
        "tablet-preview-open-left": this.isSidePanePreview && this.showMobilePreview && this.effectiveHandedness === "left",
      };
    },
    longPressPickerStyle() {
      const panel = this.longPressPickerLayout?.panel;
      const y = Number(this._longPressAnchorY || 0);
      if (!Number.isFinite(y) || y <= 0) return {};
      const vh = Number(this.viewportWidth || (typeof window !== "undefined" ? window.innerWidth : 0) || 0) > 0
        ? (typeof window !== "undefined" ? window.innerHeight : 0)
        : 0;
      const cardH = 210;
      const top = Math.max(16, Math.min(Math.max(16, vh - cardH - 16), Math.round(y - cardH * 0.55)));
      return {
        top: `${top}px`,
        ...(panel ? { left: `${panel.left}px`, right: "auto", width: `${panel.width}px`, paddingInline: "12px", boxSizing: "border-box" } : {}),
      };
    },
    longPressCardStyle() {
      const n = Math.max(1, Number((this.longPressPickerItems || []).length || 1));
      const item = 102;
      const gap = 5;
      const sidePad = 16;
      const target = n * item + (n - 1) * gap + sidePad;
      return this.longPressPickerLayout?.panel
        ? { width: `min(100%, ${Math.round(target)}px)`, maxWidth: "100%" }
        : { width: `min(92vw, ${Math.round(target)}px)` };
    },
    showMobilePreview() {
      return this.useRoutePreview && !!String(this.$route?.query?.pv || "").trim();
    },
    resolvedMobilePreviewItem() {
      const pv = String(this.$route?.query?.pv || "").trim();
      if (!pv) return null;
      const tempKey = this.previewItemKey(this.tempMobileItem);
      if (tempKey && tempKey === pv && this.tempMobileItem) {
        return this.tempMobileItem;
      }
      const hit = this.findPreviewItemByKey(pv)
        || this.findPreviewItemByKey(pv, Array.isArray(this.activeHomeState?.items) ? this.activeHomeState.items : []);
      return hit || this.tempMobileItem || null;
    },
    // --- ZING-24: gallery grid density ---------------------------------------
    // The single resolution point: stored choice strings in, the EFFECTIVE
    // painted geometry out. Every consumer -- the grid containers, the virtual
    // window's row math (`feedVirtualColumns`), the row-gap estimate, the
    // layout signature and the long-press picker -- reads this one result, so
    // the painted grid and the window math can never disagree.
    // ZING-29: the choices come from the browser-local preference record
    // (`dashboardStore.feedGridPrefs`, shared with the settings card) instead
    // of the server config -- only the USER'S choices are stored; the painted
    // geometry below still resolves against the live viewport / duo / preview
    // state, so a resize or a Duo fold never rewrites storage.
    feedGridDensity() {
      return resolveFeedGridDensity({
        preset: this.feedGridPrefs?.preset,
        columns: this.feedGridPrefs?.columns,
        gap: this.feedGridPrefs?.gap,
        viewMode: this.homeViewMode,
        breakpointColumns: this.homeGridBreakpointColumns(),
        duoActive: this.dualScreenActive,
        duoPreview: this.showMobilePreview,
      });
    },
    // High column counts on narrow screens tighten the card's text metrics
    // (`.feed-grid-dense` below): the estimated card width follows the SAME
    // content width the layout signature buckets on (drawer / duo preview
    // narrow it), minus the container insets and the column gaps. Under 200px
    // a card gets the dense rules; auto-mode breakpoints stay above the line
    // (the compact view's lg tier at 1545px lands ~225px), so the upgrade is
    // visually inert unless the user asks for density.
    feedGridDense() {
      const d = this.feedGridDensity;
      if (!d || !(Number(d.columns) > 0)) return false;
      // ZING-24 review AB #3: pure auto NEVER densifies -- the breakpoint
      // ladder keeps the pre-upgrade look at every viewport (the compact lg
      // tier measured ~158px cards at 1440 with the rail expanded, which the
      // threshold used to flip into dense and overpaint the 220px cover).
      if (d.auto) return false;
      const cardW = this._feedCardWidthEstimate();
      return cardW > 0 && cardW < 200;
    },
    // ZING-24 review AB #1: the ultra-narrow tier (cards under 100px -- phone
    // 4-5 columns) shows ONE star plus the compact numeric score, so the
    // rating badge lands inside the card instead of overflowing its right
    // edge. Pure auto keeps the full badge (its cards are never that narrow).
    feedGridUltraNarrow() {
      const d = this.feedGridDensity;
      if (!d || !(Number(d.columns) > 0)) return false;
      if (d.auto) return false;
      const cardW = this._feedCardWidthEstimate();
      return cardW > 0 && cardW < 100;
    },
    // ZING-24 review #2: the cover box height in px, or null when the CSS
    // baseline owns it (fixed 190/220px in pure auto mode, the aspect-driven
    // dense rule, list rows and the duo -- its cards are inherently small and
    // the reviewer's regression evidence was single-screen). Explicit / preset
    // density scales the cover with the card width at a 4:3 landscape ratio
    // between sane bounds: the library's covers and screenshot assets fill the
    // box edge to edge (`object-fit: contain`, never cropped), portrait art
    // keeps the same side-margin treatment the auto mode already uses at every
    // breakpoint. A 1- or 2-column gallery gets a proportional cover instead
    // of the old 190px letterbox; auto-mode breakpoints keep the exact old
    // look.
    feedCoverHeightPx() {
      const mode = String(this.homeViewMode || "wide");
      if (mode === "list") return null;
      const d = this.feedGridDensity;
      if (!d || !(Number(d.columns) > 0)) return null;
      if (this.feedGridDense) return null;
      if (this.dualScreenActive) return null;
      // Pure auto = the breakpoint ladder decides the columns AND the gap:
      // the historic fixed boxes own the cover there, at every breakpoint.
      if (d.auto) return null;
      const cardW = this._feedCardWidthEstimate();
      if (!(cardW > 0)) return null;
      return Math.round(Math.min(1400, Math.max(150, cardW * 0.75)));
    },
    // The panel's chip state: normalized so a corrupt stored value still
    // highlights its nearest legal option instead of none. ZING-29: the
    // record is the browser-local preference (the settings card reads the
    // same one), not the server config.
    feedGridPresetValue() {
      return normalizeFeedGridPreset(this.feedGridPrefs?.preset);
    },
    feedGridColumnValue() {
      const v = normalizeFeedGridColumns(this.feedGridPrefs?.columns);
      return v === "auto" ? "auto" : String(v);
    },
    feedGridGapValue() {
      return normalizeFeedGridGap(this.feedGridPrefs?.gap);
    },
    feedDensityPresetItems() {
      return FEED_GRID_PRESETS.map((value) => ({
        value,
        title: this.t(`home.grid_density.preset.${value}`),
        art: FEED_GRID_DENSITY_ART[value],
      }));
    },
    // ZING-28: the three view-mode selection cards of the merged display
    // settings panel (the old toolbar's three-button toggle). The panel is
    // a single surface; the cards write the same store ref the toggle did.
    feedViewModeCards() {
      return [
        { value: "wide", title: this.t("home.view.wide") },
        { value: "compact", title: this.t("home.view.compact") },
        { value: "list", title: this.t("home.view.list") },
      ];
    },
    // The panel's compact option labels -- five / six EQUAL-width segments
    // must never wrap, so these are shorter than the settings page's
    // descriptive ones ("{n} columns" -> "{n}"); the settings card keeps them.
    feedDensityColumnItems() {
      const items = [{ value: "auto", title: this.t("home.grid_density.columns.auto") }];
      for (let n = 1; n <= 5; n += 1) {
        items.push({ value: String(n), title: this.t("home.grid_density.columns.n", { n }) });
      }
      return items;
    },
    feedDensityGapItems() {
      return FEED_GRID_GAP_KEYS.map((value) => ({
        value,
        title: this.t(`home.grid_density.gap_option.${value}`),
      }));
    },
    // What the current combination actually paints -- the menu's one-line
    // truth, so an explicit override over a preset is visible instead of
    // silent.
    feedDensityEffectiveLabel() {
      const d = this.feedGridDensity;
      if (!d) return "";
      return this.t("home.grid_density.effective", { cols: d.columns, gap: d.gapPx });
    },
    // --- ZING-16: row-based virtual grid (infinite mode only) ---------------
    // The virtualization only ever applies to the infinite feed; paged mode
    // keeps its full-list render and never enters the window math.
    feedVirtualActive() {
      return !this.feedPaged;
    },
    feedVirtualColumns() {
      return this.homeViewMode === "list" ? 1 : this.homeGridColumns();
    },
    // ZING-51: the effective hinge width the duo grid actually paints. The
    // physical band is 0 when an explicit `duo_hinge=0` / gap-0 foldable seam is
    // active, and it is read raw (never defaulted back to 27) by the grid and
    // the row-height cache.
    duoEffectiveHingePx() {
      if (!this.dualScreenActive) return 0;
      return Math.max(0, Number(dualScreen.state.gap || 0));
    },
    // The row-height cache key: anything that changes the row geometry must
    // produce a new key -- view mode, column count, duo/preview state, the
    // tablet drawer's side and a coarse CONTENT-width bucket (card heights
    // follow the container width, and the drawer / duo preview squeeze that
    // width -- ZING-17).
    feedVirtualLayoutKey() {
      const mode = String(this.homeViewMode || "wide");
      const cols = Number(this.feedVirtualColumns || 1);
      // ZING-24: the resolved gap is row geometry too -- a density switch must
      // not reuse another gap's measured row stride.
      const gap = Math.max(0, Number(this.feedGridDensity?.gapPx ?? 0));
      const duo = this.dualScreenActive ? "duo" : "single";
      // ZING-17: the tablet drawer re-lays the feed out too (the shell gives
      // up the pane width, cards narrow), so its rows must not share the base
      // key's height cache. The phone's fixed overlay does NOT reflow: it
      // keeps the base key and the open/close landings nothing.
      // ZING-47 review #2: the side dimension of the row-height key follows
      // EVERY side-docked pane (tablet drawer AND the dual-pane panel) -- the
      // old Duo resolved as `tablet` and got the L/R bucket for free.
      const drawerPreview = this.isSidePanePreview && this.showMobilePreview;
      const preview = (this.dualScreenActive || drawerPreview) && this.showMobilePreview ? "-pv" : "";
      const side = drawerPreview ? (this.effectiveHandedness === "left" ? "L" : "R") : "";
      const widthBucket = Math.round(Math.max(0, this._feedVirtualContentWidth()) / 64);
      // ZING-24 review AB #4: three more SYNCHRONOUS row-height dimensions --
      // (a) the cover-height mode (fixed auto box vs width-adaptive cover:
      //     same columns + gap, rows 125px apart), (b) the dense flag (its
      //     text/badge/cover rules move the row height), (c) the sidebar rail
      //     state (collapsing it widens the zone by ~224px without moving the
      //     viewport bucket). All three are plain ref/computed reads, so the
      //     ZING-17 sync boundary holds: no ResizeObserver pixel enters the
      //     key and the preview close's same-tick layoutKey comparison stays
      //     exact.
      const coverMode = this.feedGridDensity?.auto ? "c0" : "c1";
      const dense = this.feedGridDense ? "d1" : "d0";
      const rail = this._feedSidebarRailOn() ? "r1" : "r0";
      // ZING-51: the hinge width is a synchronous row-height dimension too --
      // the centre gutter changes the card tracks (hence card heights) and a
      // same-window 0 -> 27 -> 54 -> 0 switch must not reuse an old stride.
      // Only the active duo carries it so ordinary single-panel keys stay
      // byte-identical.
      const hinge = this.dualScreenActive ? Math.round(this.duoEffectiveHingePx || 0) : null;
      const hingeKey = hinge === null ? "" : `|h${hinge}`;
      return `${mode}|${cols}|g${gap}|${duo}${preview}${side}|w${widthBucket}|${coverMode}|${dense}|${rail}${hingeKey}`;
    },
    // One engine call per dependency change. The scalar accessors below are
    // what the template binds: when a scroll lands inside the same row
    // window the outputs are identical and nothing patches.
    feedVirtualGridSnapshot() {
      return this._feedVirtualGridAt(this.feedVirtualScrollY);
    },
    feedVirtualStartRow() {
      return this.feedVirtualGridSnapshot.visibleStartRow;
    },
    feedVirtualEndRow() {
      return this.feedVirtualGridSnapshot.visibleEndRow;
    },
    feedVirtualStartIndex() {
      return this.feedVirtualGridSnapshot.visibleStartIndex;
    },
    feedVirtualEndIndex() {
      return this.feedVirtualGridSnapshot.visibleEndIndex;
    },
    feedVirtualPaddingTopPx() {
      return `${this.feedVirtualGridSnapshot.topSpacerPx}px`;
    },
    feedVirtualPaddingBottomPx() {
      return `${this.feedVirtualGridSnapshot.bottomSpacerPx}px`;
    },
    feedVirtualTotalHeightPx() {
      return this.feedVirtualGridSnapshot.totalHeightPx;
    },
    // The mounted window: `{ item, itemIndex }` with the GLOBAL list index,
    // so the long-press picker, the anchor registry and FeedCard see the
    // real position -- never a slice-local one.
    feedVirtualCards() {
      if (!this.feedVirtualActive) return [];
      return sliceFeedVirtualItems(
        this.filteredHomeItems,
        {
          visibleStartIndex: this.feedVirtualStartIndex,
          visibleEndIndex: this.feedVirtualEndIndex,
        },
      );
    },
  },
  setup() {
    return useDashboardStore();
  },
  mounted() {
    this.config.REC_SHOW_PAGE_COUNT = true;
    this.refreshTouchInteraction();
    // ZING-47: the quick-action dock is MEASURED from the gallery zone and
    // follows its ResizeObserver -- bind the observer here (it also publishes
    // the first dock, because the dual pane may already be active on the
    // first frame, before any watcher runs).
    this._observeFeedZone();
    // Real-browser probe handle: the production build strips Vue's element
    // metadata (`__vueParentComponent` is dev-only), so a CDP probe has no
    // DOM route onto the feed bookkeeping. One assignment, no behaviour.
    if (typeof window !== "undefined") {
      window.__zingDashboardPage = this;
    }
    if (typeof this.updateViewportFlags === "function") {
      this.updateViewportFlags();
    }
    // ZING-16: the virtual window needs a viewport height and the current
    // offset before the first restore can land on a full-height document.
    this._measureFeedVirtualLayout();
    this._syncFeedVirtualScroll(this._currentScrollY());
    this.applyRouteScopedTab();
    this.ensureScopeTab();
    const originReopenedPreview = this.applyReaderOriginRestore();
    this.syncMobilePreviewFromRoute();
    this.ensureLeftTabletPreviewRailMode();
    this.$nextTick(() => {
      if (typeof this.bindHomeInfiniteScroll === "function") {
        this.bindHomeInfiniteScroll();
      }
      // An anchor (a fresh mount carrying a reader origin) takes the page back
      // to the exact card; the pixel memory is the fallback. A preview the
      // origin is re-opening keeps its anchor for the pane-close watcher.
      if (!this._restoreFeedAnchor(this.homeTab, { consume: !originReopenedPreview && !this.showMobilePreview })) {
        this._restoreFeedScroll(this.homeTab);
      }
    });
    this._startAutoRefreshTimer();
    window.addEventListener("scroll", this.onFeedScroll, { passive: true });
    // ZING-16: the virtual window's own scroll sync -- independent of the
    // memory gating above, because a scroll inside the restore window must
    // still move the virtual window even while the memory is frozen.
    window.addEventListener("scroll", this.onFeedVirtualScroll, { passive: true });
    window.addEventListener("scroll", this.closeDesktopHoverPreview, { passive: true });
    window.addEventListener("resize", this.closeDesktopHoverPreview, { passive: true });
    window.addEventListener("resize", this.onViewportResize, { passive: true });
    window.addEventListener("touchstart", this.markTouchInteraction, { passive: true });
    window.addEventListener("pointerdown", this.onPointerDownCapture, { passive: true });
  },
  activated() {
    this._pageActive = true;
    // ZING-47 user round 3: the stack re-docks on KeepAlive re-entry -- the
    // sidebar geometry may have moved while the page was off screen.
    this._syncQuickFabDock();
    // ZING-16: re-measure and re-sync the virtual window from the live
    // offset BEFORE the anchor/pixel restore runs, so the padding already
    // describes the full list when the scrollTo lands -- a deep return is
    // never clamped to the top by a short document. The module-scope row
    // height cache survived the trip, so the heights are real immediately.
    this._measureFeedVirtualLayout();
    this._syncFeedVirtualScroll(this._currentScrollY());
    this._feedCoverWindow?.resume();
    // The feed was off screen while the reader or another route held the page:
    // restart the background refresh -- the tick itself decides what is safe
    // to refresh (never while an overlay, an anchor or a deep scroll owns the
    // feed's place), so this is not a whole-table reload on every return.
    this._startAutoRefreshTimer();
    // Coming back from the toolbox or the settings page. `<KeepAlive>` kept the
    // feed rows, but the app shares one window scroller, so the detour to a
    // shorter page clamped the offset to zero -- put the user back. A trip
    // through the reader lands here too: fold its origin payload (tab, view
    // mode and the pre-detour anchor) in before any restore runs, but never
    // re-open the preview -- the reader's Home button lands on a clean
    // dashboard, and a browser Back onto a `?pv=` route keeps it by itself.
    this.applyReaderOriginRestore({ reopenPreview: false });
    if (this._feedPendingTop) {
      // The presentation was switched while we were away, so the store rebuilt the
      // row set: an offset from the old rows points into content that is gone.
      this._feedPendingTop = false;
      this._scrollFeedToTop();
    } else if (!this._restoreFeedAnchor(this.homeTab, { consume: !this.showMobilePreview })) {
      // The anchor puts the captured card back at its original viewport
      // position; the pixel memory is the fallback for feeds without one.
      // A preview still open keeps the anchor: the close watcher restores
      // behind it and consumes it then.
      this._restoreFeedScroll(this.homeTab);
    }
    // The mode switch also disconnects the scroll observer. Without rebinding here
    // an infinite feed would never append again, and a paged one would stay empty
    // whenever the background rebuild lost the race.
    this.$nextTick(() => {
      if (typeof this.bindHomeInfiniteScroll === "function") this.bindHomeInfiniteScroll();
    });
  },
  deactivated() {
    this._pageActive = false;
    this._feedCoverWindow?.pause();
    // The feed is off screen (the reader owns the page): a background refresh
    // here would reset the appended pages behind someone not looking at them.
    // activate() restarts the timer.
    this._stopAutoRefreshTimer();
    // Leaving. This is the only reliable "last chance" write: the destination
    // page mounts before the browser reflows, so by the time a route guard could
    // read scrollY it is already the new page's.
    this._saveFeedScroll();
    // ZING-16: a pending anchor retry window belongs to the feed's place --
    // clear it so the off-screen page keeps no timers or capture listeners.
    this._clearFeedAnchorRetry();
    // ZING-17: retire any in-flight preview landing too -- its rAF/nextTick
    // callbacks check the token and stand down on the way back in.
    this._feedPreviewLandToken += 1;
    this._feedPreviewLandingActive = false;
    // <KeepAlive> keeps this view mounted, so a route change would leave the
    // picker's flag raised in the store -- and the shell's sidebar gesture
    // suppressed on the page we moved to. The picker cannot survive the trip
    // anyway: its anchored row is gone.
    this.closeLongPressPicker(true);
  },
  beforeUnmount() {
    this.closeLongPressPicker(true);
    this._feedCoverWindow?.dispose();
    this._feedCoverWindow = null;
    if (this._feedZoneRo) {
      this._feedZoneRo.disconnect();
      this._feedZoneRo = null;
    }
    // ZING-16: zero-leak teardown of any pending anchor retry window.
    this._clearFeedAnchorRetry();
    // ZING-17: same for an in-flight preview landing.
    this._feedPreviewLandToken += 1;
    this._feedPreviewLandingActive = false;
    if (typeof window !== "undefined" && window.__zingDashboardPage === this) {
      delete window.__zingDashboardPage;
    }
    this._saveFeedScroll();
    this._stopAutoRefreshTimer();
    window.removeEventListener("scroll", this.onFeedScroll);
    window.removeEventListener("scroll", this.onFeedVirtualScroll);
    if (this._feedVirtualScrollRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(this._feedVirtualScrollRaf);
      this._feedVirtualScrollRaf = 0;
    }
    if (this._feedVirtualMeasureRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(this._feedVirtualMeasureRaf);
      this._feedVirtualMeasureRaf = 0;
    }
    if (this._feedVirtualRowMeasureRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(this._feedVirtualRowMeasureRaf);
      this._feedVirtualRowMeasureRaf = 0;
    }
    window.removeEventListener("scroll", this.closeDesktopHoverPreview);
    window.removeEventListener("resize", this.closeDesktopHoverPreview);
    window.removeEventListener("resize", this.onViewportResize);
    window.removeEventListener("touchstart", this.markTouchInteraction);
    window.removeEventListener("pointerdown", this.onPointerDownCapture);
    this.closeDesktopHoverPreview();
    this.restoreLeftTabletPreviewRailMode(true);
  },
  updated() {
    // ZING-16: after the virtual window paints, fold the real row geometry
    // into the cache -- guarded by a stamp so only a new row window or a new
    // layout signature triggers a measurement, and the measurement itself
    // writes at most once per signature.
    this._maybeMeasureFeedVirtualRows();
    // ZING-19: a moved virtual window remounts cards -- the rows now inside
    // the viewport release their covers on the same tick (markNear), so a
    // scroll-back or fast swipe never waits for the async observer report.
    // Stamp-guarded: one pass per row window.
    this._maybeReleaseVirtualViewportCovers();
  },
  watch: {

    // ZING-28 review blocker 2 (follow-up): the custom area's open state is
    // panel-session UI state -- closing the panel (Esc, backdrop, entry
    // toggle) collapses it again so every open starts "collapsed by default",
    // and a settings-page or restored-config change can never leave the area
    // expanded while the linked preset is no longer custom.
    displaySettingsOpen(open) {
      if (!open) this.feedGridCustomOpen = false;
      // ZING-48: capture the trigger's screen BEFORE the menu's first paint.
      if (open) this.syncDisplayMenuPlacement();
      else this.displayMenuSide = "";
    },
    // ZING-48: re-derive the trigger's screen when the band moves under an
    // open menu -- the class is reactive, so the CSS re-pins at once.
    occlusionGeometry(next, prev) {
      if (!this.displaySettingsOpen) return;
      if (next.gap === prev.gap && next.leftWidth === prev.leftWidth && next.rightWidth === prev.rightWidth) return;
      this.syncDisplayMenuPlacement();
    },

    // Mirror the picker's lifetime into the store so the shell's sidebar gesture
    // can stand down while the picker owns the pointer. Watching the open flag
    // (rather than setting the store in each of the four close paths) keeps the
    // two in step even if a new exit is added later.
    longPressPickerOpen(open) {
      this.longPressPickerActive = !!open;
    },
    homeTab(next, prev) {
      // Hand the tab we are leaving its place back before anything re-renders.
      this._saveFeedScroll(prev);
      this.ensureScopeTab();
      this.syncRouteScopedTab();
      const state = this.activeHomeState || {};
      if (!Array.isArray(state.items) || !state.items.length) {
        if (typeof this.resetHomeFeed === "function") {
          this.resetHomeFeed().catch(() => null);
        }
      } else if (this.isRealtimeRefreshTab(next) && this.isFeedStale(next, AUTO_REFRESH_TTL_MS)
        && this._feedTabSwitchCanRefresh(next)) {
        // Stale, but the target feed must also be free to be reset: a deep
        // saved offset, an open overlay or an in-flight anchor outrank it.
        this.refreshCurrentHomeFeed({ force: false }).catch(() => null);
      }
      this.$nextTick(() => {
        if (typeof this.bindHomeInfiniteScroll === "function") {
          this.bindHomeInfiniteScroll();
        }
        // Each feed carries its own offset, so switching back lands where the
        // user left -- the same guarantee as returning from another route. An
        // anchor for the target feed wins over the pixel memory.
        if (!this._restoreFeedAnchor(next, { consume: !this.showMobilePreview })) {
          this._restoreFeedScroll(next);
        }
      });
    },
    feedPaged() {
      // Switching presentation replaces the whole row set: an appended pile is
      // not a page, and a page is not something scrolling may append onto. The
      // remembered offsets point into content that no longer exists, so drop
      // them and start the new mode at the top.
      clearFeedScroll();
      this._feedRowIdsByKey = null;
      this._feedRestoreUntil = 0;
      this._feedRestoreTarget = 0;
      // The anchor points into rows the mode switch just replaced, too.
      this._feedAnchor = null;
      // ZING-16: the virtual window starts fresh with the replaced rows.
      this._syncFeedVirtualScroll(0);
      if (String(this.$route?.name || "") === "dashboard") {
        this._scrollFeedToTop();
      } else {
        // The switch happens over in the settings tab. Scrolling *that* page to the
        // top would be rude; remember to do it on the way back instead.
        this._feedPendingTop = true;
      }
    },
    filterTagInput() {
      if (typeof this.loadTagSuggestions === "function") {
        this.loadTagSuggestions().catch(() => null);
      }
    },
    localGalleryMode(next) {
      if (!this.isLocalScope() || String(this.homeTab || "") !== "local_gallery") return;
      if (String(next || "flat") === "flat") {
        this.localFolderPath = "";
      }
      // Entering or leaving a folder is a different feed: an anchor from the
      // other one must not overwrite the new list.
      const anchor = this._feedAnchor;
      if (anchor && anchor.feedKey !== this._feedScrollKeyFor(this.homeTab)) this._feedAnchor = null;
      // The folder breadcrumb band moves the list's content origin -- the
      // virtual geometry re-measures once the new band has laid out.
      this.$nextTick(() => {
        this._measureFeedVirtualLayout();
      });
      this.resetHomeFeed().catch(() => null);
    },
    "$route.query": {
      deep: true,
      handler() {
        if (this._syncingRouteTab) return;
        this.applyRouteScopedTab();
        this.syncMobilePreviewFromRoute();
      },
    },
    showMobilePreview(next) {
      // ZING-47 user round 3: opening / closing a side pane can uncover or
      // cover the stack -- re-dock it either way.
      this._syncQuickFabDock();
      if (next) {
        this.ensureLeftTabletPreviewRailMode();
        // ZING-17: land the clicked card at its viewport place inside the NEW
        // preview layout -- synchronous row math before the DOM patch, one
        // post-paint rAF correction, bounded cover release. No retry window,
        // no capture listeners. The phone overlay's no-reflow path lands
        // nothing (the helper marks the capture and returns).
        this._landPreviewOpenAnchor();
      } else {
        this.restoreLeftTabletPreviewRailMode(true);
        // The pane is gone and the feed re-lays-out (drawer padding and the
        // duo's columns come back). Re-anchor the captured card at its
        // original viewport position -- that is the whole point of the anchor.
        // A route change that merely leaves the dashboard (to the reader, the
        // settings) must NOT consume it: the page is still coming back.
        if (this._pageActive && String(this.$route?.name || "") === "dashboard") {
          this._restoreFeedAnchor(this.homeTab, { consume: true });
        }
      }
    },
    // ZING-36: the rail sync follows the RESOLVED handedness -- under desktop
    // a preference change must not move the (tablet-only) rail state.
    effectiveHandedness() {
      this.ensureLeftTabletPreviewRailMode();
      this.restoreLeftTabletPreviewRailMode();
      this._syncQuickFabDock();
    },
    // ZING-47: the dual-pane state moving (auto recognition, a manual choice,
    // a fold / resize) re-docks or releases the quick-action stack.
    dualScreenActive() {
      this._syncQuickFabDock();
    },
    // ZING-47 user round 3: the zone node appearing or re-appearing (v-if
    // branches, KeepAlive re-entry) re-binds the boundary observer.
    "$refs.homeItemsZone"() {
      this._observeFeedZone();
    },
    effectivePreviewUiMode() {
      this.closeDesktopHoverPreview();
      this.syncMobilePreviewFromRoute();
      this.ensureLeftTabletPreviewRailMode();
      this.restoreLeftTabletPreviewRailMode();
    },
    feedVirtualLayoutKey() {
      // ZING-16: a new layout signature (view-mode switch, column change,
      // duo toggle, preview toggle, resize bucket) may not share the row
      // height cache -- re-measure once the freshly laid-out window painted.
      this.$nextTick(() => {
        this._measureFeedVirtualLayout();
      });
    },
    // The header band above the feed (error alert, folder mode) moves the
    // list's content origin -- re-measure when it changes.
    "activeHomeState.error"() {
      this.$nextTick(() => {
        this._measureFeedVirtualLayout();
      });
    },
  },
  methods: {
    // ZING-47: the floating quick-action stack docks to the CORNER of the
    // gallery panel it belongs to, following the handedness mirror: right
    // hands keep the left edge, left hands the mirrored right edge. The shell
    // (MainLayout) renders the stack from dashboardStore, so this page --
    // which owns the handedness and the dual-pane state -- publishes the dock
    // there; the store's own rail/drawer offsets stay for non-duo layouts.
    //
    // ZING-24 review #1/#2: observe the feed zone's own width -- the sidebar
    // rail, the tablet drawer and the duo split move it without a window
    // resize, and the dense threshold + adaptive cover height read it. The
    // callback writes only when the rounded width actually moved (the
    // element-observer rule from the lessons learned: observe the element,
    // never poll, and guard for Node/SSR).
    //
    // ZING-47 user round 3: the SAME observer re-docks the stack -- the
    // gallery boundary moves with the sidebar (temporary overlay, rail,
    // permanent drawer) and only the painted geometry knows which, so the
    // dock is measured from the zone rect instead of the 960px-breakpoint /
    // rail-preference guess that parked the stack 292px off the gallery.
    _observeFeedZone() {
      const zoneEl = this.$refs?.homeItemsZone;
      if (typeof ResizeObserver === "function" && zoneEl) {
        if (!this._feedZoneRo) {
          this._feedZoneRo = new ResizeObserver((entries) => {
            const entry = entries && entries[0];
            const w = Math.round(Number(entry?.contentRect?.width || 0));
            if (w > 0 && w !== this.feedContentWidthPx) this.feedContentWidthPx = w;
            this._syncQuickFabDock();
          });
        }
        this._feedZoneRo.disconnect();
        this._feedZoneRo.observe(zoneEl);
      }
      this._syncQuickFabDock();
    },
    _syncQuickFabDock() {
      if (!this.dualScreenActive) {
        // Single-panel layouts hug the gallery's REAL edge (container inset
        // included). The handedness mirror applies only where a side pane can
        // cover the stack -- the tablet drawer docked left; desktop and the
        // phone sheet keep the standard left dock.
        const zone = this.$refs?.homeItemsZone;
        const rect = zone && typeof zone.getBoundingClientRect === "function"
          ? zone.getBoundingClientRect()
          : null;
        if (!rect || !(rect.width > 0)) {
          this.quickFabDock = null;
          return;
        }
        const mirrored = this.isTabletDrawerPreview && this.effectiveHandedness === "left" && this.showMobilePreview;
        const viewportW = (typeof document !== "undefined" && document.documentElement?.clientWidth) || 0;
        const inset = Math.max(8, Math.round(mirrored ? viewportW - rect.right - 2 : rect.left - 2));
        this.quickFabDock = mirrored
          ? { side: "right", offsetPx: inset }
          : { side: "left", offsetPx: inset };
        return;
      }
      this.quickFabDock = {
        side: this.effectiveHandedness === "left" ? "right" : "left",
        offsetPx: 24,
      };
    },
    // Detach distant cover sources so the browser can reclaim image resources.
    // Restoring the same URL allows cache reuse; actual residency is browser-managed.
    registerFeedCard(el, item, globalIndex = -1) {
      const node = el && el.$el ? el.$el : el;
      if (!this._feedCoverWindow && node) {
        this._feedCoverWindow = createFeedCoverWindow({
          // Feed rows are markRaw; track only source visibility, not all metadata.
          onDeferredChange: (key, deferred) => {
            if (deferred) this.feedDeferredKeys.add(key);
            else this.feedDeferredKeys.delete(key);
          },
        });
      }
      // ZING-19: a card whose GLOBAL row falls inside the virtual window's
      // visible row range is mounted to be seen right now -- admit its real
      // `thumb_url` immediately instead of the placeholder-then-swap flash
      // the observer-gated path produces. Pure row math against the
      // already-synced virtual scroll (no DOM/layout reads); overscan rows
      // and paged mode keep the observer-gated first-frame behaviour.
      let immediate = false;
      if (node && !this.feedPaged && Number(globalIndex) >= 0) {
        const range = this._feedViewportRowRange();
        if (range) {
          const cols = Math.max(1, Number(this.feedVirtualColumns || 1));
          const rowIdx = Math.floor(Number(globalIndex) / cols);
          immediate = rowIdx >= range.startRow && rowIdx < range.endRow;
        }
      }
      this._feedCoverWindow?.register(this.previewItemKey(item), node, item, { immediate });
      // The anchor restore measures the target card's live position: keep the
      // latest element per row key so a relayout can be anchored back to it.
      this._rememberFeedAnchorEl(item, node);
    },
    onFeedImageLoaded(item, event) {
      if (item?._thumbDeferred || event?.target?.getAttribute("src") === FEED_THUMB_PLACEHOLDER) return;
      if (item?._is_retrying || Number(item?._retries) > 0) this.onImageLoaded(item);
    },
    onFeedImageError(item, event) {
      if (item?._thumbDeferred || event?.target?.getAttribute("src") === FEED_THUMB_PLACEHOLDER) return;
      this.onImageError(item);
    },
    /* Dual-screen feed geometry lives in utils/duoFeedGrid.js, not here: an
       explicit CSS Grid with fixed tracks, a hinge slot and one explicit gap.

       Vuetify 4 gave `.v-row` a 24px column-gap and dropped the old
       negative-margin gutter, so the previous "4 x (100% - hinge) / 4 plus one
       hinge margin" flex arithmetic overflowed every row by three gaps -- the
       fourth card wrapped and every later row staggered left, with cards 1/4
       straddling the physical hinge. The inline grid styles below beat
       `.v-row`'s flex/gap regardless of Vuetify's defaults; the per-cell
       styles pin each card to its column and row so nothing can auto-place
       into the hinge track. Non-dual rows return null and keep Vuetify's
       responsive columns untouched. */
    duoFeedGridStyle() {
      if (!this.dualScreenActive) return null;
      const st = dualScreen.state;
      const d = this.feedGridDensity;
      return buildDuoFeedGridStyle({
        leftWidth: st.leftWidth,
        rightWidth: st.rightWidth,
        hinge: st.gap,
        // ZING-24: the resolved gap rides the duo geometry -- an explicit or
        // preset tier paints on the duo too; auto keeps the module's fixed
        // 12px (the resolver folds it in). `duoPerPanel` / `previewColumns`
        // are the same density-resolved counts the cell styles pin, so the
        // tracks, the cards and the virtual window's row math stay in sync.
        gap: d?.gapPx,
        perPanel: d?.duoPerPanel,
        previewColumns: d?.columns,
        // Detail open: the right panel belongs to the card, so the feed is two
        // across inside the left one (the row narrows via `.duo-feed-left`).
        preview: this.showMobilePreview,
      });
    },
    // ZING-24: the single-screen container geometry. The duo keeps its own
    // five-track inline geometry (`duoFeedGridStyle()` above); everything else
    // is an exact N-way split with the resolved gap -- the 12-span `v-col`
    // ladder is gone, so 5 columns really divide the row.
    // ZING-24 review AB #3: the ONE card-width estimate the dense / ultra /
    // cover rules share. The observed zone width already sits INSIDE the
    // container's horizontal padding, so it carries no inset of its own --
    // subtracting 48px from it twice mis-sized every cover (and mis-judged the
    // dense threshold by a card-gap worth of pixels). Only the viewport-width
    // fallback (the first frame, before the ResizeObserver lands) represents
    // the shell rather than the content box, and only that path pays the 48px
    // container inset.
    _feedCardWidthEstimate() {
      const d = this.feedGridDensity;
      if (!d || !(Number(d.columns) > 0)) return 0;
      let cw = Number(this.feedContentWidthPx || 0);
      let pad = 0;
      if (!(cw > 0)) {
        cw = Number(this._feedVirtualContentWidth() || 0);
        pad = 48;
      }
      if (!(cw > 0)) return 0;
      const cols = Math.max(1, Number(d.columns) || 1);
      const gap = Math.max(0, Number(d.gapPx || 0));
      return (cw - pad - Math.max(0, cols - 1) * gap) / cols;
    },
    feedGridStyle() {
      if (this.dualScreenActive) return this.duoFeedGridStyle();
      const d = this.feedGridDensity;
      const cols = Math.max(1, Number(d?.columns || 1));
      const gapPx = Math.max(0, Number(d?.gapPx || 0));
      const style = {
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        columnGap: `${gapPx}px`,
        rowGap: `${gapPx}px`,
      };
      // ZING-24 review #2: the adaptive cover height rides the container as a
      // CSS variable; `.cover-ph` reads it with the historic 190/220px
      // fallbacks, so auto mode and the duo keep the exact old geometry.
      const coverH = Number(this.feedCoverHeightPx || 0);
      if (coverH > 0) style["--feed-cover-h"] = `${coverH}px`;
      return style;
    },
    // ZING-16: `localIndex` is the window-relative position used by the
    // virtual branch -- `visibleStartIndex` is always a row start, so the
    // duo column mapping (`localIndex % 4`) matches the global one and the
    // explicit `gridRow` stays a small relative row number. The paged
    // branch calls with one argument, which keeps the old global behaviour.
    feedCellStyle(index, localIndex = index) {
      return duoFeedCellStyle(localIndex, {
        dualScreen: this.dualScreenActive,
        preview: this.showMobilePreview,
        perPanel: this.feedGridDensity?.duoPerPanel,
      });
    },
    // --- ZING-16: row-based virtual grid wiring ------------------------------
    // First-frame geometry estimates; the measured cache (module scope) wins
    // per layout key once the first real rows have painted.
    _feedVirtualRowEstimate() {
      const mode = String(this.homeViewMode || "wide");
      const rowHeight = FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES[mode] || FEED_VIRTUAL_ROW_HEIGHT_ESTIMATES.wide;
      // ZING-24: the row gap follows the RESOLVED density -- the configured
      // gap seeds the first frame (the measured cache still refines it from
      // the painted DOM per layout key, and the layout key now carries the
      // gap, so a density switch never reuses another gap's stride).
      const rowGap = mode === "list"
        ? 0
        : Math.max(0, Number(this.feedGridDensity?.gapPx ?? FEED_GRID_AUTO_GAP_PX));
      return { rowHeight, rowGap };
    },
    // ZING-17: the feed's CONTENT width -- the width bucket in the layout
    // signature must follow it, not the viewport: the tablet drawer eats the
    // pane width (`--tablet-preview-pane-width` is 440px at >=768px) and the
    // duo preview narrows the feed to the left panel minus the grid insets.
    // Either way the cards get narrower and their heights change, so the
    // bucket has to move with them or the row-height caches cross-contaminate.
    _feedVirtualContentWidth() {
      const vw = Number(this.viewportWidth || 0);
      if (this.dualScreenActive && this.showMobilePreview) {
        // ZING-21 (AB arbitration): in LEFT-handed duo the preview pane takes
        // the LEFT screen and the feed lives on the RIGHT one, so the row
        // geometry -- and therefore the content-width bucket -- follows the
        // right panel; right-handed duo keeps the left panel. Same -48px
        // container inset the CSS max-width rules assume.
        const sideWidth = this.effectiveHandedness === "left"
          ? Number(dualScreen.state.rightWidth || dualScreen.state.leftWidth || vw)
          : Number(dualScreen.state.leftWidth || vw);
        return Math.max(0, sideWidth - 48);
      }
      if (this.isTabletDrawerPreview && this.showMobilePreview) {
        return Math.max(0, vw - 440);
      }
      return vw;
    },
    // The single engine call the page makes: O(1) arithmetic, no per-row
    // loops, and the measured cache overrides the estimate per signature.
    // `layoutOverride` (ZING-17) lets an open/close landing compute the grid
    // of ANOTHER layout signature -- the preview layout while the base DOM is
    // still on screen, or the saved preview geometry while synthesizing a
    // browse anchor. A single-argument call keeps the exact old behaviour.
    _feedVirtualGridAt(scrollY, layoutOverride = null) {
      const est = this._feedVirtualRowEstimate();
      const ov = layoutOverride && typeof layoutOverride === "object" ? layoutOverride : {};
      const ovCols = Number(ov.columns);
      const ovGap = Number(ov.rowGap);
      const ovOffsetTop = Number(ov.listOffsetTop);
      const ovViewport = Number(ov.viewportHeight);
      return feedVirtualGrid({
        totalItems: (this.filteredHomeItems || []).length,
        columns: Number.isFinite(ovCols) && ovCols > 0 ? ovCols : this.feedVirtualColumns,
        scrollY,
        listOffsetTop: Number.isFinite(ovOffsetTop) ? ovOffsetTop : this.feedVirtualListOffsetTop,
        viewportHeight: Number.isFinite(ovViewport) ? ovViewport : this.feedVirtualViewportHeight,
        overscanRows: this._feedVirtualOverscanRows(),
        estimatedRowHeight: est.rowHeight,
        rowGap: Number.isFinite(ovGap) && ovGap >= 0 ? ovGap : est.rowGap,
        rowHeightCache: FEED_VIRTUAL_ROW_HEIGHT_CACHE,
        cacheKey: ov.cacheKey != null && ov.cacheKey !== "" ? String(ov.cacheKey) : this.feedVirtualLayoutKey,
        maxRenderedItems: FEED_VIRTUAL_MAX_RENDERED_ITEMS,
      });
    },
    // ZING-17 (review #1): the duo window -- base AND preview -- trims its
    // overscan buffer to one row: the first frame's relayout is the rAF2
    // budget's ceiling and every mounted card is layout work (the 4-column
    // base state mounted 28-32 cards and the close paid ~20 mounts in one
    // frame). Non-duo layouts keep the default buffer.
    _feedVirtualOverscanRows() {
      // Stateless (review round 3, blocker #3): the transition-frame boolean
      // leaked `true` through the refine=false exact branch and the Duo
      // steady state lost its buffer row forever. Duo keeps one buffer row
      // in steady state AND transition; non-duo keeps the default two.
      return this.dualScreenActive ? 1 : FEED_VIRTUAL_DEFAULT_OVERSCAN_ROWS;
    },
    // rAF-coalesced scroll sync: one write per frame, only while this page
    // owns the window. Independent of onFeedScroll's memory gating -- a
    // restore-window scroll must still move the virtual window.
    onFeedVirtualScroll() {
      if (typeof window === "undefined") return;
      if (this._feedVirtualScrollRaf) return;
      this._feedVirtualScrollRaf = window.requestAnimationFrame(() => {
        this._feedVirtualScrollRaf = 0;
        if (!this._pageActive) return;
        if (String(this.$route?.name || "") !== "dashboard") return;
        if (this.feedPaged) return;
        // ZING-17: a preview landing owns the window until its scrollTo has
        // landed -- a stray relayout scroll must not re-point the virtual
        // window at the old rows underneath it.
        if (this._feedPreviewLandingActive) return;
        this.feedVirtualScrollY = this._currentScrollY();
      });
    },
    // Force the virtual window to a target offset BEFORE a scrollTo lands:
    // the padding must already describe the full list, or the short document
    // clamps the restore to the top.
    _syncFeedVirtualScroll(y) {
      const next = Number(y);
      this.feedVirtualScrollY = Number.isFinite(next) && next > 0 ? next : 0;
    },
    // Viewport height + the zone's document top: immediate (both are
    // paint-independent). The row-derived refinement -- the content-origin
    // correction and the row geometry cache -- waits for a paint.
    _measureFeedVirtualLayout() {
      if (typeof window === "undefined") return;
      const vh = Number(window.innerHeight || 0);
      if (vh > 0) this.feedVirtualViewportHeight = vh;
      const zone = this.$refs?.homeItemsZone;
      if (!zone || typeof zone.getBoundingClientRect !== "function") return;
      const rect = zone.getBoundingClientRect();
      if (!rect) return;
      const zoneTop = Number(rect.top || 0) + this._currentScrollY();
      if (Number.isFinite(zoneTop)) {
        this.feedVirtualListOffsetTop = Math.max(0, zoneTop);
        this._stampFeedVirtualOffsetTop();
      }
      // ZING-24 review #2: the zone's painted width is the cover/dense basis;
      // the observer keeps it current between layout passes, this read covers
      // the first frame and observer-less environments.
      const zoneW = Math.round(Number(rect.width || 0));
      if (zoneW > 0 && zoneW !== this.feedContentWidthPx) this.feedContentWidthPx = zoneW;
      this._scheduleFeedVirtualRowMeasure();
    },
    // The window's rows must have PAINTED once: a never-painted card answers
    // `contain-intrinsic-size`, and content-visibility only remembers a real
    // size after the first paint -- measuring in the same frame as the DOM
    // change reads the placeholder, and the intrinsic variable feeding back
    // off it climbs the cache (+2px per round). Double rAF runs after the
    // frame's paint.
    _scheduleFeedVirtualRowMeasure() {
      if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
        this._refineFeedVirtualGeometry();
        return;
      }
      if (this._feedVirtualRowMeasureRaf) return;
      this._feedVirtualRowMeasureRaf = window.requestAnimationFrame(() => {
        this._feedVirtualRowMeasureRaf = window.requestAnimationFrame(() => {
          this._feedVirtualRowMeasureRaf = 0;
          this._refineFeedVirtualGeometry();
        });
      });
    },
    // Fold the painted window into the layout: the content-origin correction
    // (the window's padding telescopes -- row r sits at windowTop + r *
    // rowStride whatever window is mounted -- so any child padding, e.g.
    // v-list, folds into the derivation) and the row geometry cache.
    _refineFeedVirtualGeometry() {
      const win = this.$refs?.feedVirtualWindow;
      if (win && !this.feedPaged && typeof win.querySelector === "function") {
        // ZING-24: the grid rows are `.feed-grid-cell` divs now (the
        // `.v-col` ladder is gone); list rows keep `.v-list-item`.
        const firstRow = win.querySelector(".v-list-item") || win.querySelector(".feed-grid-cell");
        const grid = this.feedVirtualGridSnapshot;
        const stride = Number(grid?.rowStride || 0);
        if (firstRow && typeof firstRow.getBoundingClientRect === "function" && stride > 0) {
          const rowRect = firstRow.getBoundingClientRect();
          if (rowRect && Number.isFinite(Number(rowRect.top))) {
            const rowDocTop = Number(rowRect.top || 0) + this._currentScrollY();
            const derived = rowDocTop - Number(grid?.visibleStartRow || 0) * stride;
            if (Number.isFinite(derived) && derived >= 0) {
              this.feedVirtualListOffsetTop = derived;
              this._stampFeedVirtualOffsetTop();
            }
          }
        }
      }
      this._measureFeedVirtualRowHeight();
    },
    // Read the REAL geometry of the mounted window and let the cache refine
    // itself. A FULLY visible row is the reliable pick: it is on screen, so
    // it has painted and answers its real height -- the window's first rows
    // are overscan rows straddling the viewport top, and a never-painted
    // straddler would answer the intrinsic placeholder and feed it straight
    // back into the cache (+2px per round). A straddling row is the fallback
    // (no fully-visible row: a very tall row or a short viewport) -- it is
    // on screen too, so by the deferred measurement it has painted.
    // At most one write per layout key: a measurement within 0.5px of the
    // cache changes nothing, and the reactive cache invalidates the window
    // computeds immediately (no version counter, no waiting for a scroll).
    _measureFeedVirtualRowHeight() {
      if (typeof window === "undefined" || this.feedPaged) return;
      const win = this.$refs?.feedVirtualWindow;
      if (!win || typeof win.querySelectorAll !== "function") return;
      // ZING-24: the row host is the CSS Grid container; its cells are the
      // measured rows. (List branches keep `.v-list-item` rows.)
      const rowHost = win.querySelector(".feed-grid");
      const rows = win.querySelectorAll(rowHost ? ".feed-grid-cell" : ".v-list-item");
      const vh = Number(window.innerHeight || 0);
      let rowEl = null;
      for (const el of rows) {
        const r = el.getBoundingClientRect();
        if (r && Number.isFinite(Number(r.height)) && r.top >= 0 && r.bottom <= vh) {
          rowEl = el;
          break;
        }
      }
      if (!rowEl) {
        for (const el of rows) {
          const r = el.getBoundingClientRect();
          if (r && Number.isFinite(Number(r.height)) && r.bottom > 0 && r.top < vh) {
            rowEl = el;
            break;
          }
        }
      }
      // Nothing on screen yet (a first-frame window above the list): keep
      // the cache instead of writing an intrinsic placeholder.
      if (!rowEl || typeof rowEl.getBoundingClientRect !== "function") return;
      const rowRect = rowEl.getBoundingClientRect();
      const rowHeight = Number(rowRect?.height || 0);
      if (!(rowHeight > 0)) return;
      let rowGap = 0;
      if (rowHost && typeof window.getComputedStyle === "function") {
        const gapNum = Number.parseFloat(window.getComputedStyle(rowHost).rowGap || "");
        if (Number.isFinite(gapNum) && gapNum >= 0) rowGap = gapNum;
      }
      const key = this.feedVirtualLayoutKey;
      const cached = FEED_VIRTUAL_ROW_HEIGHT_CACHE.get(key);
      if (cached
        && Math.abs(Number(cached.rowHeight || 0) - rowHeight) <= 0.5
        && Math.abs(Number(cached.rowGap || 0) - rowGap) <= 0.5) {
        return;
      }
      FEED_VIRTUAL_ROW_HEIGHT_CACHE.set(key, { rowHeight, rowGap });
    },
    _maybeMeasureFeedVirtualRows() {
      if (!this._pageActive || this.feedPaged) return;
      // ZING-24 review #2: the adaptive cover height is row geometry too --
      // when it moves (a density switch resizes the cover box) the stamp
      // changes and the window remeasures its real row stride once.
      const stamp = `${this.feedVirtualLayoutKey}|${this.feedVirtualStartRow}|${this.feedVirtualEndRow}|${this.feedCoverHeightPx ?? 0}`;
      if (stamp === this.feedVirtualMeasuredStamp) return;
      this.feedVirtualMeasuredStamp = stamp;
      this._scheduleFeedVirtualRowMeasure();
    },
    // ZING-17: release the covers of the rows INSIDE the viewport (not the
    // overscan buffer) of the currently mounted virtual window -- a preview
    // landing's first frame must show real covers, not the placeholder.
    // Bounded by the mounted window (<= 64 cards, ~6 visible); the observer's
    // 1200px margin keeps gating the buffer rows on its own, and the call is
    // idempotent (markNear on an already-released record is a no-op).
    _releaseVirtualViewportCovers() {
      const win = this._feedCoverWindow;
      if (!win || typeof win.markNearKeys !== "function") return;
      if (this.feedPaged) return;
      const range = this._feedViewportRowRange();
      if (!range) return;
      const cols = Math.max(1, Number(this.feedVirtualColumns || 1));
      const keys = [];
      for (const entry of (this.feedVirtualCards || [])) {
        const rowIdx = Math.floor(Number(entry?.itemIndex || 0) / cols);
        if (rowIdx >= range.startRow && rowIdx < range.endRow) {
          const key = this.previewItemKey(entry.item);
          if (key) keys.push(key);
        }
      }
      win.markNearKeys(keys);
    },
    // The visible row range of the CURRENT virtual window -- pure row math
    // against the synced scroll offset and the list origin, no DOM reads.
    // Null when the window is not live (paged mode). Shared by the cover
    // release and the immediate-registration gate (ZING-19).
    _feedViewportRowRange() {
      if (this.feedPaged) return null;
      const grid = this._feedVirtualGridAt(this.feedVirtualScrollY);
      if (!grid) return null;
      return feedVirtualViewportRowRange(grid, this.feedVirtualScrollY, this.feedVirtualListOffsetTop);
    },
    // ZING-19: stamp-guarded cover release for a MOVED virtual window --
    // `updated()` calls it after every patch; the stamp makes it a no-op
    // unless the row window (or the layout signature) actually changed.
    _maybeReleaseVirtualViewportCovers() {
      if (!this._pageActive || this.feedPaged) return;
      const stamp = `${this.feedVirtualLayoutKey}|${this.feedVirtualStartRow}|${this.feedVirtualEndRow}`;
      if (stamp === this._feedVirtualCoverReleaseStamp) return;
      this._feedVirtualCoverReleaseStamp = stamp;
      this._releaseVirtualViewportCovers();
    },
    // Uploading galleries lives in the toolbox file manager, not on the feed, so
    // the empty-library state has to hand the user the path to it -- otherwise
    // "your library is empty" is a dead end for someone who skipped the setup
    // wizard's upload step.
    goToUploader() {
      // A successful upload must also clear the empty-library dead end the
      // user is looking at: refresh the feed so the first gallery shows up.
      useUploadDialogStore().openDialog("", () => {
        if (typeof this.resetHomeFeed === "function") {
          this.resetHomeFeed().catch(() => null);
        }
      });
    },
    // ZING-32: the toolbar upload button. The same shared picker the toolbox
    // and the empty-library CTA open -- folder mode aims it at the directory
    // being browsed (normalised exactly like the folder scroll key), every
    // other tab at the library root; a successful import refreshes the feed.
    openHomeUploadDialog() {
      let target = "";
      if (this.homeTab === "local_gallery" && this.isLocalFolderMode()) {
        target = String(this.localFolderPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      }
      useUploadDialogStore().openDialog(target, () => {
        if (typeof this.resetHomeFeed === "function") {
          this.resetHomeFeed().catch(() => null);
        }
      });
    },
    onCardClick(item) {
      if (Date.now() < Number(this._longPressSuppressClickUntil || 0)) return;
      this.openHomeItem(item);
    },
    // In the tablet presentation the preview is a side pane and the feed behind
    // it stays live. A tap on a gallery belongs to that gallery, a tap on a
    // control belongs to that control, and a tap on the space between them means
    // "put the pane away" -- until now only the card's own back arrow could.
    onPageShellClick(event) {
      // ZING-47 review #2: a tap on the space beside the pane puts the pane
      // away in EVERY side-docked presentation, the dual pane included.
      if (!this.isSidePanePreview) return;
      if (!this.showMobilePreview) return;
      const el = event?.target;
      if (!el || typeof el.closest !== "function") return;
      if (el.closest(SHELL_CLICK_KEEPS_PREVIEW)) return;
      this.closeMobilePreview();
    },
    // ZING-24/28: the display panel's chips and view cards write the choices
    // through `dashboardStore`'s shared actions (`setFeedViewMode`,
    // `setFeedGridPreset`, `setFeedGridColumns`, `setFeedGridGap` -- exposed
    // by `setup()` returning the store, so the template keeps calling them by
    // name). ZING-29: those actions commit the browser-local preference
    // record (instant preview + auto-save to localStorage, no /api/config
    // write) and apply the same two-way linkage the pure helpers define:
    // picking a named preset resets columns/gap to "auto" and collapses the
    // custom area, picking an explicit column/gap flips the preset to
    // "custom" and keeps the area open, returning both to "auto" puts the
    // preset back. The settings page's density card calls the SAME actions,
    // so neither entry can drift.
    // Esc inside the panel closes it and hands focus back to the entry.
    closeDisplaySettings() {
      this.displaySettingsOpen = false;
      this.$nextTick(() => {
        const entry = this.$refs.displaySettingsEntry;
        const el = (entry && entry.$el) || entry;
        if (el && typeof el.focus === "function") el.focus();
      });
    },
    // ZING-48: the shared side-modifier helper for teleported sheet content.
    paneClass(base) {
      return this.occluded ? [base, `${base}--${this.occludedPaneSide}`] : base;
    },
    // ZING-48: capture the display menu's trigger rect while it is open and
    // remember which screen it lives on; the app.css side rules pin the panel
    // there. Re-run on every geometry change so a resize / fold / template
    // switch re-pins an already-open menu.
    syncDisplayMenuPlacement() {
      if (!this.occluded) {
        this.displayMenuSide = "";
        return;
      }
      const entry = this.$refs.displaySettingsEntry;
      const el = (entry && entry.$el) || entry;
      if (!el || typeof el.getBoundingClientRect !== "function") return;
      const rect = el.getBoundingClientRect();
      this.displayMenuSide = screenForRect(rect, this.occlusionGeometry);
    },
    // The rail narrows the shell only on a PERMANENT drawer (desktop,
    // non-duo): mobile and duo force the overlay, where the rail flag moves
    // nothing. Read synchronously for the layout key (review AB #4).
    _feedSidebarRailOn() {
      const layout = useLayoutStore();
      return Boolean(layout?.rail) && !this.isMobile && !this.dualScreenActive;
    },
    // --- ZING-19: the viewport breakpoint ladder ------------------------------
    // The column counts the OLD `<v-col>` bindings painted, read at Vuetify 4's
    // OWN breakpoints (600 / 840 / 1145 / 1545 / 2138 -- NOT the old
    // 600/960/1280/1904): wide renders 2 / 3 / 4 per row, compact 3 / 4 / 6.
    // ZING-24 moved the duo branch out of here -- the density resolver folds
    // the duo geometry -- and renamed this the breakpoint SOURCE: everything
    // left on "auto" still paints exactly these counts.
    homeGridBreakpointColumns() {
      const w = Number(this.viewportWidth || (typeof window !== "undefined" ? window.innerWidth : 0) || 0);
      const wide = String(this.homeViewMode || "wide") === "wide";
      if (w >= 1145) return wide ? 4 : 6;
      if (w >= 840) return wide ? 3 : 4;
      if (w >= 600) return wide ? 2 : 3;
      return 1;
    },
    // The EFFECTIVE painted column count -- density settings first, breakpoints
    // last. Every consumer (the virtual window's row math, the long-press
    // picker's row slicing, the single-column touch guard) reads THIS, so the
    // painted grid and the window math can never disagree (the ZING-19 drift
    // contract, now covering the explicit densities too).
    homeGridColumns() {
      return Math.max(1, Number(this.feedGridDensity?.columns || 1));
    },
    openLongPressPicker(item, index, touch) {
      if (this._longPressCancelled) return;
      const rows = Array.isArray(this.filteredHomeItems) ? this.filteredHomeItems : [];
      const cols = Math.max(1, Number(this.homeGridColumns() || 1));
      const i = Math.max(0, Math.min(rows.length - 1, Number(index || 0)));
      const layout = galleryPickerLayout({
        index: i, columns: cols, dualScreen: this.dualScreenActive,
        startX: Number(touch?.clientX ?? this._longPressStartX ?? 0),
        leftWidth: dualScreen.state.leftWidth,
        rightWidth: dualScreen.state.rightWidth,
        hinge: dualScreen.state.gap,
      });
      const rowItems = rows.slice(layout.start, layout.end).filter((x) => String(x?.source || "") !== "folder");
      if (!rowItems.length) return;
      const selectedIndex = Math.max(0, rowItems.findIndex((x) => this.previewItemKey(x) === this.previewItemKey(item)));
      this.longPressPickerItems = rowItems;
      this.longPressPickerLayout = layout;
      this.longPressPickerIndex = selectedIndex;
      this._longPressBaseIndex = selectedIndex;
      this._longPressMoveX = Number(touch?.clientX || this._longPressStartX || 0);
      this._longPressAnchorY = Number(touch?.clientY || this._longPressStartY || 0);
      this.longPressPickerOpen = true;
      this._longPressActive = true;
      // The 430ms timer fires while the finger is still down, and the very next
      // touchend is the *same* touch that opened the picker. Committing on it
      // would navigate to the selected gallery on release, i.e. the picker
      // appears and is gone in the same frame. Until the finger actually lifts
      // (or the grace window passes) the end event must not commit.
      this._longPressOpenedAt = Date.now();
      this._longPressSuppressClickUntil = Date.now() + 420;
      this.setLongPressBodyLock(true);
    },
    closeLongPressPicker(force = false) {
      if (this._longPressTimer) {
        clearTimeout(this._longPressTimer);
        this._longPressTimer = null;
      }
      // Releasing the press mark is what hands the card back to the browser:
      // vertical scrolling and (after a real tap) the click both resume.
      if (this._pressedCardEl) {
        this._pressedCardEl.classList?.remove("card-pressing");
        this._pressedCardEl = null;
      }
      this._longPressActive = false;
      // The shell reads this store flag before the picker is visible as well as
      // while it is open. Clear it on every exit rather than waiting for the
      // `longPressPickerOpen` watcher to run on a later render tick.
      if (this.longPressPickerActive) this.longPressPickerActive = false;
      this._longPressOpenedAt = 0;
      this.setLongPressBodyLock(false);
      if (force) {
        this._longPressSuppressClickUntil = Date.now() + 280;
      }
      if (this.longPressPickerOpen) this.longPressPickerOpen = false;
      if (this.longPressPickerItems.length) this.longPressPickerItems = [];
      if (this.longPressPickerLayout !== null) this.longPressPickerLayout = null;
      if (this.longPressPickerIndex !== 0) this.longPressPickerIndex = 0;
      if (this._longPressBaseIndex !== 0) this._longPressBaseIndex = 0;
      if (this._longPressAnchorY !== 0) this._longPressAnchorY = 0;
      // `_longPressCancelled` deliberately survives the close: it belongs to the
      // gesture, is reset by the next touchstart, and keeps a repeated touchmove
      // from re-entering the same abort branch.
    },
    onCardTouchStart(item, itemIndex, event) {
      if (Number(this.homeGridColumns() || 1) <= 1) return;
      if (String(item?.source || "") === "folder") return;
      const touch = event?.touches?.[0] || null;
      if (!touch) return;
      this.closeLongPressPicker();
      this._longPressCancelled = false;
      // Claim the pointer for the gallery during the 430ms arming window. The
      // sidebar listens on `window`, so waiting until the picker opens leaves a
      // race in which the drawer can consume the same drag first.
      this.longPressPickerActive = true;
      // Mark the card as "the browser does not own this touch" *before* the
      // 430ms timer can fire, so the selection / callout machinery never starts
      // and there is nothing to cancel the gesture with. The mark lives on the
      // card's DOM node, not in a rendered class binding, so the feed does not
      // re-render for a single press.
      this._pressedCardEl = event?.currentTarget || null;
      this._pressedCardEl?.classList?.add("card-pressing");
      this._longPressStartX = Number(touch.clientX || 0);
      this._longPressStartY = Number(touch.clientY || 0);
      this._longPressMoveX = this._longPressStartX;
      this._longPressMoveY = this._longPressStartY;
      this._longPressTimer = setTimeout(() => {
        this._longPressTimer = null;
        if (this._longPressCancelled) return;
        const dx = Math.abs(this._longPressMoveX - this._longPressStartX);
        const dy = Math.abs(this._longPressMoveY - this._longPressStartY);
        if (dy > LONG_PRESS_VERTICAL_SLOP || dx > LONG_PRESS_MOVE_SLOP) {
          this._longPressCancelled = true;
          this.closeLongPressPicker();
          return;
        }
        this.openLongPressPicker(item, itemIndex, touch);
      }, 430);
    },
    onCardTouchMove(event) {
      const touch = event?.touches?.[0] || null;
      if (!touch) return;
      const x = Number(touch.clientX || 0);
      const y = Number(touch.clientY || 0);
      this._longPressMoveX = x;
      this._longPressMoveY = y;
      if (!this._longPressActive) {
        if (this._longPressCancelled) return;
        const dx = Math.abs(x - Number(this._longPressStartX || 0));
        const dy = Math.abs(y - Number(this._longPressStartY || 0));
        if (dy > LONG_PRESS_VERTICAL_SLOP || dx > LONG_PRESS_MOVE_SLOP) {
          this._longPressCancelled = true;
          this.closeLongPressPicker();
        }
        return;
      }
      const host = this.$refs.longPressPickerHost;
      if (host && typeof host.getBoundingClientRect === "function") {
        const rect = host.getBoundingClientRect();
        const out = x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
        if (out) {
          this._longPressCancelled = true;
          this.closeLongPressPicker(true);
          return;
        }
      }
      const step = 64;
      const delta = x - Number(this._longPressStartX || 0);
      const shift = Math.round(delta / step);
      const max = Math.max(0, (this.longPressPickerItems || []).length - 1);
      const next = Math.max(0, Math.min(max, Number(this._longPressBaseIndex || 0) + shift));
      this.longPressPickerIndex = next;
    },
    onCardTouchEnd() {
      if (!this._longPressActive) {
        this.closeLongPressPicker();
        return;
      }
      if (this._longPressCancelled) {
        this.closeLongPressPicker(true);
        return;
      }
      // The end event that arrives immediately after the picker opened belongs to
      // the opening touch, not to a selection. Swallow it and keep the picker up:
      // the user has not chosen anything yet, and the alternative is the picker
      // flashing open and shut (and navigating) the instant it appears.
      if (Date.now() - Number(this._longPressOpenedAt || 0) < LONG_PRESS_OPEN_GRACE_MS) {
        return;
      }
      const pick = (this.longPressPickerItems || [])[Number(this.longPressPickerIndex || 0)] || null;
      this.closeLongPressPicker(true);
      if (pick) {
        this.openHomeItem(pick);
      }
    },
    onCardTouchCancel() {
      // `touchcancel` means the browser took the touch away (a system gesture, a
      // scroll it decided to own, an incoming call). It never means "the user
      // chose something", so this path only dismisses -- it must never navigate.
      //
      // Once the picker is visible, a cancel still does not mean "dismiss". CSS
      // zoom and mobile browser gesture arbitration can cancel the opening touch
      // after the timer fires; keeping the picker visible lets the user continue
      // with a fresh touch, while the backdrop remains an explicit exit.
      if (this.longPressPickerOpen) {
        return;
      }
      this.closeLongPressPicker(true);
    },
    async onManualLoadMoreClick() {
      const st = this.activeHomeState || {};
      if (st.loading) return;
      const toast = useToastStore();
      if (!st.hasMore) {
        toast.open(this.t("common.no_more"), "info");
        return;
      }
      await this.loadHomeFeed(false).catch(() => null);
      const nextSt = this.activeHomeState || {};
      if (!nextSt.hasMore) {
        toast.open(this.t("common.no_more"), "info");
      }
    },
    ensureLeftTabletPreviewRailMode() {
      // ZING-47 review #2: the left-handed rail sync covers the dual pane too
      // (the old Duo resolved as `tablet` and ran it).
      if (!this.isSidePanePreview || !this.showMobilePreview || this.effectiveHandedness !== "left") return;
      const layout = useLayoutStore();
      if (this._leftPreviewPrevRail === null) {
        this._leftPreviewPrevRail = !!layout.rail;
      }
      if (layout.rail !== true) {
        layout.rail = true;
      }
    },
    restoreLeftTabletPreviewRailMode(force = false) {
      if (this._leftPreviewPrevRail === null) return;
      if (!force && this.isSidePanePreview && this.showMobilePreview && this.effectiveHandedness === "left") return;
      const layout = useLayoutStore();
      layout.rail = !!this._leftPreviewPrevRail;
      this._leftPreviewPrevRail = null;
    },
    onMobilePreviewTouchStart(event) {
      const touch = event?.touches?.[0] || null;
      this._mobilePreviewSwipeTracking = !!touch;
      if (!touch) return;
      this._mobilePreviewSwipeStartX = Number(touch.clientX || 0);
      this._mobilePreviewSwipeStartY = Number(touch.clientY || 0);
      this._mobilePreviewSwipeLastX = this._mobilePreviewSwipeStartX;
      this._mobilePreviewSwipeLastY = this._mobilePreviewSwipeStartY;
    },
    onMobilePreviewTouchMove(event) {
      if (!this._mobilePreviewSwipeTracking) return;
      const touch = event?.touches?.[0] || null;
      if (!touch) return;
      this._mobilePreviewSwipeLastX = Number(touch.clientX || this._mobilePreviewSwipeLastX || 0);
      this._mobilePreviewSwipeLastY = Number(touch.clientY || this._mobilePreviewSwipeLastY || 0);
    },
    onMobilePreviewTouchEnd(event) {
      if (!this._mobilePreviewSwipeTracking) return;
      const touch = event?.changedTouches?.[0] || null;
      const endX = Number(touch?.clientX ?? this._mobilePreviewSwipeLastX ?? this._mobilePreviewSwipeStartX ?? 0);
      const endY = Number(touch?.clientY ?? this._mobilePreviewSwipeLastY ?? this._mobilePreviewSwipeStartY ?? 0);
      const dx = endX - Number(this._mobilePreviewSwipeStartX || 0);
      const dy = endY - Number(this._mobilePreviewSwipeStartY || 0);
      this._mobilePreviewSwipeTracking = false;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      // ZING-47 review #2: the swipe-close gesture belongs to every
      // side-docked pane, the dual pane included.
      if (!this.isSidePanePreview || absDx < 64 || absDx < absDy * 1.2) return;
      const closeBySwipe = (this.effectiveHandedness === "left" && dx <= -64)
        || (this.effectiveHandedness !== "left" && dx >= 64);
      if (closeBySwipe) {
        this.closeMobilePreview();
      }
    },
    onMobilePreviewTouchCancel() {
      this._mobilePreviewSwipeTracking = false;
    },
    refreshTouchInteraction() {
      if (typeof window === "undefined") {
        this.isTouchInteraction = false;
        this.viewportWidth = 0;
        return;
      }
      this.viewportWidth = Number(window.innerWidth || 0);
      const nav = typeof navigator !== "undefined" ? navigator : null;
      const maxTouchPoints = Number(nav?.maxTouchPoints || nav?.msMaxTouchPoints || 0);
      const coarse = typeof window.matchMedia === "function"
        ? !!window.matchMedia("(pointer: coarse)").matches
        : false;
      const hasTouchEvent = "ontouchstart" in window;
      this.isTouchInteraction = hasTouchEvent || maxTouchPoints > 0 || coarse;
    },
    markTouchInteraction() {
      this.isTouchInteraction = true;
    },
    onPointerDownCapture(event) {
      const pt = String(event?.pointerType || "").toLowerCase();
      if (pt === "touch" || pt === "pen") {
        this.isTouchInteraction = true;
      }
    },
    onViewportResize() {
      this.refreshTouchInteraction();
      if (typeof this.updateViewportFlags === "function") {
        this.updateViewportFlags();
      }
      // ZING-16: resize fires per pixel; coalesce the remeasure into one
      // frame. The layout key's width bucket changes with the viewport, so
      // the fresh measurement lands under a fresh cache signature.
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        if (this._feedVirtualMeasureRaf && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(this._feedVirtualMeasureRaf);
        }
        this._feedVirtualMeasureRaf = window.requestAnimationFrame(() => {
          this._feedVirtualMeasureRaf = 0;
          this._measureFeedVirtualLayout();
        });
      }
    },
    scopedTabQueryKey() {
      return "local_tab";
    },
    applyRouteScopedTab() {
      const key = this.scopedTabQueryKey();
      const val = String(this.$route?.query?.[key] || "").trim();
      if (!val) return;
      if (this.isTabInScope(val) && String(this.homeTab || "") !== val) {
        this.setHomeTab(val);
      }
    },
    syncRouteScopedTab() {
      const key = this.scopedTabQueryKey();
      const nextTab = String(this.homeTab || "").trim();
      if (!nextTab) return;
      const currentPath = String(this.$route?.path || "");
      if (!currentPath.startsWith("/dashboard")) {
        this._syncingRouteTab = true;
        this.$router.replace({ path: "/dashboard", query: { [key]: nextTab } }).catch(() => null).finally(() => {
          this._syncingRouteTab = false;
        });
        return;
      }
      const current = String(this.$route?.query?.[key] || "").trim();
      if (current === nextTab) return;
      this._syncingRouteTab = true;
      const nextQuery = { ...(this.$route?.query || {}), [key]: nextTab };
      this.$router.replace({ query: nextQuery }).catch(() => null).finally(() => {
        this._syncingRouteTab = false;
      });
    },
    // Dismiss the filter dialog without touching the feed. Closing is all this
    // has to do: the store rolls the live filters back on the close edge, which
    // also covers a backdrop click and Esc.
    cancelHomeFilters() {
      this.homeFiltersOpen = false;
    },
    // A search replaces the result set. Any offset we remember belongs to the
    // *previous* list, so drop it (and its row ids) before the new rows land --
    // otherwise coming back later would restore a position measured against a
    // list that no longer exists.
    onHomeSearchSubmit() {
      const key = this._feedScrollKeyFor(this.homeTab);
      if (key) {
        forgetFeedScroll(key);
        if (this._feedRowIdsByKey) delete this._feedRowIdsByKey[key];
        // A new result set also retires any anchor measured on the old one.
        const anchor = this._feedAnchor;
        if (anchor && anchor.feedKey === key) this._feedAnchor = null;
      }
      return this.runHomeSearchPlaceholder();
    },
    // A horizontal drag on the feed belongs to the shell now (it pulls the
    // sidebar out and pushes it back), and the library/favorites/history switch
    // lives in the rail. Nothing in this page may claim the horizontal axis on
    // the feed itself -- the long-press row picker is the single exception, and
    // it only starts from on top of a card.
    // --- feed scroll memory ---------------------------------------------------
    // The feed list itself survives a tab switch and a trip to the toolbox; the
    // window offset does not, because every page shares one scroller and the
    // shorter destination clamps it. These four helpers are the whole mechanism:
    // a key per feed, a read on the way in, a write on the way out.
    _feedScrollKeyFor(tabKey) {
      const tab = String(tabKey ?? this.homeTab ?? "").trim();
      if (!tab) return "";
      if (tab === "local_gallery" && this.isLocalFolderMode()) {
        const path = String(this.localFolderPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        return `${tab}|folder:${path}`;
      }
      return tab;
    },
    // A stable identity per row, so "the same list" can be tested rather than
    // guessed at. `arcid` is the gallery identity; the source prefix keeps a
    // local row from colliding with a history row that happens to share a hash.
    _feedRowId(row) {
      const r = row || {};
      const source = String(r.source || "").trim();
      const arcid = String(r.arcid || "").trim();
      if (arcid) return `${source}:${arcid}`;
      const title = String(r.title || r.name || "").trim();
      const id = String(r.id ?? r.work_id ?? "").trim();
      return `${source}:${id}:${title}`;
    },
    // The ids we remembered alongside the offset, and the ids currently rendered.
    _feedSavedRowIds(key) {
      const state = this._feedRowIdsByKey || {};
      return Array.isArray(state[key]) ? state[key] : [];
    },
    _feedLiveRowIds() {
      const state = this.activeHomeState || {};
      const items = Array.isArray(state.items) ? state.items : [];
      return items.map((row) => this._feedRowId(row));
    },
    // Remember which rows the current offset belongs to. Called on the way out,
    // right next to the offset write.
    _rememberFeedRowIds(key) {
      if (!key) return;
      if (!this._feedRowIdsByKey) this._feedRowIdsByKey = {};
      this._feedRowIdsByKey[key] = this._feedLiveRowIds();
    },
    _currentScrollY() {
      if (typeof window === "undefined") return 0;
      return Math.max(
        0,
        Number(window.scrollY || 0),
        Number(document?.documentElement?.scrollTop || 0),
        Number(document?.body?.scrollTop || 0),
      );
    },
    // True when the document is too short to honour the offset we asked for --
    // the exact signature of "the feed has not finished growing yet", and never
    // the signature of a user scrolling mid-list.
    _scrollPinnedToDocumentEnd() {
      if (typeof window === "undefined") return false;
      const viewport = Number(window.innerHeight || 0);
      const height = Math.max(
        Number(document?.documentElement?.scrollHeight || 0),
        Number(document?.body?.scrollHeight || 0),
      );
      return this._currentScrollY() + viewport >= height - 8;
    },
    _saveFeedScroll(tabKey) {
      const key = this._feedScrollKeyFor(tabKey);
      if (!key) return;
      // An active anchor owns this feed's place: the preview's drawer padding
      // or the duo's two-column relayout moved the window, but the user's
      // position is the one captured before the detour. Freeze the memory at
      // the anchor instead of writing the relaid-out offset.
      const anchor = this._feedAnchor;
      if (anchor && anchor.feedKey === key) {
        writeFeedScroll(key, anchor.scrollY);
        if (!this._feedRowIdsByKey) this._feedRowIdsByKey = {};
        this._feedRowIdsByKey[key] = anchor.rowIds;
        return;
      }
      writeFeedScroll(key, this._currentScrollY());
      this._rememberFeedRowIds(key);
    },
    _restoreFeedScroll(tabKey) {
      if (typeof window === "undefined") return;
      const key = this._feedScrollKeyFor(tabKey);
      if (!key) return;
      // An offset is only meaningful against the rows it was measured on. A
      // search or a refresh that landed a *different* result set makes the stored
      // number arbitrary -- drop it rather than scrolling into nowhere. A list
      // that simply has not arrived yet is not a different list, so its offset
      // survives until the rows land.
      if (
        classifyFeedScrollRestore(this._feedSavedRowIds(key), this._feedLiveRowIds())
        === FEED_SCROLL_STALE
      ) {
        forgetFeedScroll(key);
        this._feedRestoreTarget = 0;
        this._feedRestoreUntil = 0;
        return;
      }
      const y = readFeedScroll(key);
      this._feedRestoreTarget = y;
      this._feedRestoreUntil = Date.now() + 350;
      // ZING-16: the virtual window must describe the full list height at
      // the target offset BEFORE the scrollTo lands, or the short document
      // clamps the restore to the top.
      this._syncFeedVirtualScroll(y);
      if (!y) return;
      const apply = () => {
        window.scrollTo({ top: y, left: 0, behavior: "auto" });
      };
      this.$nextTick(() => {
        window.requestAnimationFrame(() => {
          apply();
          // A feed that mounts short (a reload still in flight) clamps the first
          // attempt. One retry, and only when the clamp -- not the user -- is
          // what left us somewhere else.
          window.setTimeout(() => {
            if (Date.now() > Number(this._feedRestoreUntil || 0)) return;
            if (Math.abs(this._currentScrollY() - y) <= 8) return;
            if (!this._scrollPinnedToDocumentEnd()) return;
            apply();
          }, 150);
        });
      });
    },
    onFeedScroll() {
      if (typeof window === "undefined") return;
      const y = this._currentScrollY();
      // Inside the restore window the scroll events are mostly our own scrollTo
      // landing; writing them would overwrite the memory with the clamped value.
      if (Date.now() < Number(this._feedRestoreUntil || 0)) return;
      // Every page shares the window scroller, so a scroll on the toolbox or in
      // the settings must not be filed under the library's offset.
      if (String(this.$route?.name || "") !== "dashboard") return;
      const key = this._feedScrollKeyFor(this.homeTab);
      if (!key) return;
      // While an anchor owns this feed the place is frozen: opening the preview
      // pane re-lays the feed (drawer padding, duo columns), and those relayout
      // scrolls must not rewrite the captured position.
      const anchor = this._feedAnchor;
      if (anchor && anchor.feedKey === key) return;
      writeFeedScroll(key, y);
    },
    _scrollFeedToTop() {
      if (typeof window === "undefined") return;
      this._feedRestoreUntil = Date.now() + 350;
      // ZING-16: the window starts at the top with the new list, padding
      // included -- switching tab/mode/search must show the top immediately.
      this._syncFeedVirtualScroll(0);
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      // The new page gets a fresh place, so nothing re-anchors to the old one.
      this._saveFeedScroll(this.homeTab);
    },
    // --- feed anchor: offset + target card ----------------------------------
    // The pixel offset alone is not enough across a Preview Card / reader
    // detour: the pane re-lays the feed (tablet drawer padding, the duo's
    // two-column grid, content-visibility heights), so the same row ends up at
    // a different document position and the old offset jumps. The anchor
    // records what the user was looking at -- the offset AND the target card's
    // viewport position -- and the restore puts the card back at that viewport
    // position, whatever the layout did in between. When the card is gone, the
    // exact offset is the fallback; when the list is a different one, the
    // anchor is dropped instead of pointing into nowhere.
    _feedAnchorForCurrentFeed() {
      const anchor = this._feedAnchor;
      if (!anchor) return null;
      return anchor.feedKey === this._feedScrollKeyFor(this.homeTab) ? anchor : null;
    },
    _resolveFeedAnchorEl(rowKey) {
      if (!this._feedAnchorEls) return null;
      const node = this._feedAnchorEls.get(String(rowKey || ""));
      if (!node) return null;
      // A replaced row leaves its old node behind; only a connected,
      // measurable card may be measured against.
      if (node.isConnected === false) return null;
      if (typeof node.getBoundingClientRect !== "function") return null;
      return node;
    },
    _rememberFeedAnchorEl(item, node) {
      const key = this.previewItemKey(item);
      if (!key) return;
      if (!node || typeof node.getBoundingClientRect !== "function") {
        // The row's ref was torn down (unmounted or replaced): drop the stale
        // registration so an old node cannot linger in the Map.
        if (this._feedAnchorEls) this._feedAnchorEls.delete(key);
        return;
      }
      if (!this._feedAnchorEls) this._feedAnchorEls = markRaw(new Map());
      // Registered even while NOT yet connected: Vue fires the ref callback
      // before a freshly mounted node is inserted into the document, and a
      // first-paint card gets no later ref callback to register with -- the
      // real browser probe found every first-screen card missing. The resolve
      // side re-checks connectivity, so an entry is only ever measured once
      // it is really in the document.
      this._feedAnchorEls.set(key, node);
    },
    // Lock the feed's place BEFORE the detour, before any layout change can
    // rewrite it: the current offset, the target card's viewport position and
    // the list identity. The feed memory is frozen at the same instant, so
    // every scroll and save from here on keeps reporting the pre-detour place.
    // `opts.preview` (ZING-17) flags an anchor captured through the preview
    // open/close flow: the close then lands through the virtual row math
    // (`_restorePreviewVirtualAnchor`) instead of the DOM measurement path.
    _captureFeedAnchor(item, opts = {}) {
      const feedKey = this._feedScrollKeyFor(this.homeTab);
      const rowKey = this.previewItemKey(item);
      if (!feedKey || !rowKey) return null;
      const node = this._resolveFeedAnchorEl(rowKey);
      const rect = node ? node.getBoundingClientRect() : null;
      const viewportTop = rect && Number.isFinite(Number(rect.top)) ? Number(rect.top) : null;
      const scrollY = this._currentScrollY();
      const rowIds = this._feedLiveRowIds();
      // ZING-16: the virtual window unmounts cards -- the GLOBAL list index
      // plus the card's offset inside its row let a restore re-derive the
      // target place from the row math alone, without the card's DOM.
      // Captured at click time only (low frequency); old anchors without
      // the fields keep the exact-offset fallback.
      let itemIndex = -1;
      let inRowOffset = null;
      if (!this.feedPaged) {
        itemIndex = this._feedItemIndexOf(item);
        if (itemIndex >= 0 && viewportTop != null) {
          const grid = this._feedVirtualGridAt(scrollY);
          const rowTop = grid.rowTopForIndex(itemIndex);
          const cardDocTop = scrollY + Number(viewportTop);
          inRowOffset = Math.max(0, cardDocTop - rowTop);
        }
      }
      this._feedAnchor = {
        feedKey,
        rowKey,
        arcid: String(item?.arcid || "").trim(),
        scrollY,
        viewportTop,
        rowIds,
        itemIndex,
        inRowOffset,
        // The layout signature the offset was measured on: when it is still
        // current at restore time, the exact offset carries zero error.
        layoutKey: this.feedVirtualLayoutKey,
        // ZING-17: the preview-flow fields. `previewLayoutKey` / `previewColumns`
        // / `previewListOffsetTop` record the geometry the pane re-laid the
        // feed into; `previewLandingY` the offset the clicked card was landed
        // at inside it. A close re-derives the CURRENT browse place from them
        // (pure row math), so "browsed with the pane open, then closed"
        // returns to the card the user is looking at -- not the old one.
        previewFlow: opts?.preview === true,
        previewLayoutKey: null,
        previewColumns: null,
        previewListOffsetTop: null,
        previewLandingY: null,
        // The content origin the capture was measured on: the close landing
        // predicts the BASE layout's origin with it (the live value is the
        // preview layout's at that moment), so the first scrollTo lands exact.
        layoutOffsetTop: Number(this.feedVirtualListOffsetTop || 0),
        // ZING-17 review #2: the scroll position in preview layout that
        // represents the current browse place -- stamped on every landing and
        // snapshotted by startReader, so a reader round-trip restores the
        // browsed card instead of recomputing from the destination page.
        previewBrowseY: null,
        previewLandingCorrected: false,
        capturedAt: Date.now(),
      };
      writeFeedScroll(feedKey, scrollY);
      if (!this._feedRowIdsByKey) this._feedRowIdsByKey = {};
      this._feedRowIdsByKey[feedKey] = rowIds;
      return this._feedAnchor;
    },
    // The global list position of a row -- the virtual slice carries it on
    // every card, and the anchor needs it to survive an unmount.
    _feedItemIndexOf(item) {
      const rows = Array.isArray(this.filteredHomeItems) ? this.filteredHomeItems : [];
      const key = this.previewItemKey(item);
      if (!key) return -1;
      const at = rows.findIndex((row) => this.previewItemKey(row) === key);
      return at;
    },
    // Re-derive the anchor's scroll offset when the target card sits outside
    // the mounted window. The SAME layout signature means the document is
    // still the one the captured offset was measured on: the exact offset
    // carries zero error and wins. A changed signature falls back to the row
    // math (row offset + the card's offset inside its row, minus the
    // viewport position it was captured at) -- pure engine arithmetic, no
    // DOM required.
    _feedVirtualAnchorY(anchor) {
      if (!anchor || this.feedPaged) return null;
      const idx = Number(anchor.itemIndex);
      if (!Number.isFinite(idx) || idx < 0) return null;
      if (anchor.layoutKey != null && anchor.layoutKey === this.feedVirtualLayoutKey
        && Number.isFinite(Number(anchor.scrollY))) {
        return Math.max(0, Math.round(Number(anchor.scrollY)));
      }
      const grid = this._feedVirtualGridAt(this._currentScrollY());
      if (!grid || !Number.isFinite(Number(grid.rowStride))) return null;
      const rowTop = grid.rowTopForIndex(idx);
      const inRow = Number.isFinite(Number(anchor.inRowOffset)) ? Number(anchor.inRowOffset) : 0;
      const vpTop = Number.isFinite(Number(anchor.viewportTop)) ? Number(anchor.viewportTop) : 0;
      return Math.max(0, Math.round(rowTop + inRow - vpTop));
    },
    // --- ZING-17: preview open/close virtual landings -------------------------
    // The clicked card's target offset inside the NEW (preview) layout: pure
    // row math against the preview signature's cache/estimate -- O(1), no
    // DOM, no list walk. The pane's computed state (columns, layout key) has
    // ALREADY flipped when the watcher runs; only the DOM and the content
    // origin are still the old ones. The origin is PREDICTED from the last
    // measurement of this signature (FEED_VIRTUAL_OFFSET_BY_KEY) and the row
    // geometry is seeded from the sibling duo entry (_primePreviewRowCache),
    // so the first scrollTo lands exact on every warm open; the single
    // post-paint rAF below measures, verifies and corrects when it differs.
    _feedPreviewOpenTargetY(anchor) {
      const grid = this._feedVirtualGridAt(this._currentScrollY(), {
        listOffsetTop: this._feedVirtualPredictedOffsetTop(this.feedVirtualLayoutKey),
      });
      return feedVirtualAnchorTarget(grid, anchor);
    },
    // Land the pane open: the clicked card stays at its viewport place inside
    // the re-laid-out feed. Sequence (all bounded -- no retry window, no
    // capture listeners, no list walk):
    //   1. sync the virtual window to the target BEFORE the DOM patch, so the
    //      padding already describes the full list at the target row;
    //   2. scrollTo on nextTick -- the new layout's DOM is committed then;
    //   3. release the viewport rows' covers, so the first frame shows real
    //      covers instead of FEED_THUMB_PLACEHOLDER;
    //   4. ONE post-paint rAF: measure the new signature's real row height,
    //      refresh the content origin (the duo header band / the drawer
    //      padding moved it) and correct ONCE.
    // A stale rAF/nextTick checks the landing token: a close, a card switch or
    // a deactivated page retires it.
    _landPreviewOpenAnchor() {
      if (typeof window === "undefined") return;
      if (!this._pageActive) return;
      if (String(this.$route?.name || "") !== "dashboard") return;
      if (this.feedPaged) return;
      const anchor = this._feedAnchorForCurrentFeed();
      if (!anchor || !(Number(anchor.itemIndex) >= 0)) return;
      if (anchor.layoutKey === this.feedVirtualLayoutKey) {
        // No reflow at all (the phone's fixed overlay keeps the feed layout):
        // mark the capture with the live geometry -- nothing to land. The
        // landing "completes" on the click tick itself (review round 3: the
        // measurement adds its rAF2 ticks from here).
        this._markPreviewLanding(anchor);
        this._feedPreviewLandMark = { at: performance.now(), kind: "microtask" };
        return;
      }
      // Seed the preview signature's row cache from the sibling duo entry
      // before the target math: an empty cache means the estimate lands and
      // the refine pays a second window remount in the first frame.
      this._primePreviewRowCache();
      // Fresh measurement mark for this landing (review round 3).
      this._feedPreviewLandMark = null;
      const targetY = this._feedPreviewOpenTargetY(anchor);
      if (!Number.isFinite(targetY)) return;
      const token = ++this._feedPreviewLandToken;
      this._feedPreviewLandingActive = true;
      // The close path and the reader origin read these -- stamp them FIRST.
      anchor.previewFlow = true;
      anchor.previewColumns = Number(this.feedVirtualColumns || 0) > 0 ? Number(this.feedVirtualColumns) : null;
      anchor.previewLayoutKey = this.feedVirtualLayoutKey;
      anchor.previewListOffsetTop = Number(this.feedVirtualListOffsetTop || 0);
      anchor.previewLandingY = targetY;
      // The place the pane left the feed at: the landing offset until the
      // user browses (ZING-17 review #2 -- the reader origin snapshots it).
      anchor.previewBrowseY = targetY;
      anchor.previewLandingCorrected = false;
      this._syncFeedVirtualScroll(targetY);
      this.$nextTick(() => {
        if (this._feedPreviewLandToken !== token) return;
        window.scrollTo({ top: targetY, left: 0, behavior: "auto" });
        this._releaseVirtualViewportCovers();
        if (typeof window.requestAnimationFrame !== "function") {
          this._feedPreviewLandingActive = false;
          this._feedPreviewLandMark = { at: performance.now(), kind: "microtask" };
          return;
        }
        window.requestAnimationFrame(() => {
          this._refineFeedVirtualPreviewLanding(token, targetY, anchor, (y2) => {
            anchor.previewLandingY = y2;
            // The corrected offset IS the browse place at this moment (the
            // user has not scrolled): a stale previewBrowseY would make the
            // close read |saved - landing| > tol as "browsed" and synthesize
            // the wrong card (ZING-17 review round 2).
            anchor.previewBrowseY = y2;
            anchor.previewLandingCorrected = true;
          });
          // The refine just refreshed the content origin (the duo header band
          // moved it while the pane opened) and the row cache: re-stamp the
          // anchor's preview geometry so a browse-close synthesizes its
          // browse anchor on the REAL preview layout -- the value stamped
          // above is the pre-refine estimate.
          if (this._feedPreviewLandToken === token && this._feedAnchor === anchor) {
            anchor.previewListOffsetTop = Number(this.feedVirtualListOffsetTop || 0);
          }
        });
      });
    },
    // ONE post-paint correction for a preview landing (shared by open and
    // close): the new signature's row-height cache is usually empty, so the
    // estimate landed provisionally. Refresh the content origin, measure the
    // painted rows into the cache, recompute the target and correct ONCE --
    // no loop, no retry window, no capture listeners. A STALE token returns
    // before touching anything: the landing that took the token owns the
    // active flag and the window (ZING-17 review, non-blocking #1).
    _refineFeedVirtualPreviewLanding(token, targetY, eff, onCorrect) {
      if (this._feedPreviewLandToken !== token) return;
      this._feedPreviewLandingActive = false;
      // The measurement reads this mark: the landing completed on THIS rAF
      // tick, so the true rAF2 is one tick further (review round 3, blocker
      // #1 -- no rAF3 stacking).
      this._feedPreviewLandMark = { at: performance.now(), kind: "raf" };
      if (!this._pageActive) return;
      if (String(this.$route?.name || "") !== "dashboard") return;
      this._updateFeedVirtualListOffsetTopOnce();
      this._measureFeedVirtualRowHeight();
      const grid = this._feedVirtualGridAt(this._currentScrollY());
      const targetY2 = feedVirtualAnchorTarget(grid, eff);
      const corrected = Math.abs(targetY2 - targetY) > 0.5;
      let landed = targetY;
      if (corrected) {
        if (typeof onCorrect === "function") onCorrect(targetY2);
        // Sync the window FIRST, scrollTo on nextTick: the new window/padding
        // patch commits before the scroll lands (review round 3, blocker #4).
        this._syncFeedVirtualScroll(targetY2);
        landed = targetY2;
      }
      // One rect-based continuity check (ZING-17 review, non-blocking #2):
      // the uniform-stride model drifts ~0.2px/row, so at row depth the model
      // correction alone leaves a visible jump. The landed card's painted top
      // vs its captured viewport place is ground truth -- a single rect read
      // and a single bounded adjustment (<= 128px) close it.
      const finish = () => {
        if (this._feedPreviewLandToken !== token) return;
        if (corrected) window.scrollTo({ top: landed, left: 0, behavior: "auto" });
        // The rect check reads the RE-SLICED window: one more tick, so the
        // landed row's real node answers the measurement (review round 3,
        // blocker #4 -- a stale pre-patch node mis-corrects by the drift it
        // carries). The cover release rides the same tick.
        this.$nextTick(() => {
          if (this._feedPreviewLandToken !== token) return;
          const targetItem = (this.filteredHomeItems || [])[Number(eff?.itemIndex)] || null;
          const live = targetItem ? this._resolveFeedAnchorEl(this.previewItemKey(targetItem)) : null;
          if (live && typeof live.getBoundingClientRect === "function") {
            const rect = live.getBoundingClientRect();
            const vpTop = Number(eff?.viewportTop);
            if (rect && Number.isFinite(Number(rect.top)) && Number.isFinite(vpTop)) {
              const err = Number(rect.top) - vpTop;
              if (Math.abs(err) > 2 && Math.abs(err) <= 128) {
                const y3 = Math.max(0, landed + err);
                this._syncFeedVirtualScroll(y3);
                window.scrollTo({ top: y3, left: 0, behavior: "auto" });
                if (typeof onCorrect === "function") onCorrect(y3);
              }
            }
          }
          this._releaseVirtualViewportCovers();
        });
      };
      // The window re-slice after a correction commits on the next tick: the
      // corrected scroll runs there, the rect check one tick further.
      this.$nextTick(finish);
    },
    // One content-origin refresh for a preview landing: the duo header band
    // (duo-header <-> duo-left-band) or the tablet drawer's padding moved the
    // list's top while the pane was opening/closing. A single rect read --
    // never a loop.
    _updateFeedVirtualListOffsetTopOnce() {
      if (typeof window === "undefined") return;
      const zone = this.$refs?.homeItemsZone;
      if (!zone || typeof zone.getBoundingClientRect !== "function") return;
      const rect = zone.getBoundingClientRect();
      if (!rect) return;
      const zoneTop = Number(rect.top || 0) + this._currentScrollY();
      if (Number.isFinite(zoneTop)) {
        this.feedVirtualListOffsetTop = Math.max(0, zoneTop);
        this._stampFeedVirtualOffsetTop();
      }
    },
    // Remember the content origin under its layout signature, so the NEXT
    // landing on this signature can predict it before the DOM patch (the
    // header band / drawer padding move the origin mid-transition).
    _stampFeedVirtualOffsetTop() {
      FEED_VIRTUAL_OFFSET_BY_KEY.set(this.feedVirtualLayoutKey, Number(this.feedVirtualListOffsetTop) || 0);
    },
    // The origin a signature was last measured at; a signature never measured
    // yet falls back to the live origin (the estimate the refine corrects).
    _feedVirtualPredictedOffsetTop(layoutKey) {
      const cached = FEED_VIRTUAL_OFFSET_BY_KEY.get(layoutKey);
      return Number.isFinite(Number(cached)) ? Number(cached) : this.feedVirtualListOffsetTop;
    },
    // ZING-17 (review #1): the preview signature's row-height cache is EMPTY
    // on the first open, so the estimate landed and the post-paint correction
    // paid a second whole-window remount in the same frame. Duo preview cards
    // share the duo four-column card-width family (same panel, hinge track
    // removed), so the base duo entry of the same view mode is a sound seed --
    // the refine still measures the painted rows and corrects once when the
    // real geometry differs.
    _primePreviewRowCache() {
      if (!this.dualScreenActive) return;
      const key = this.feedVirtualLayoutKey;
      if (!/-pv/.test(key) || FEED_VIRTUAL_ROW_HEIGHT_CACHE.has(key)) return;
      const mode = String(this.homeViewMode || "wide");
      for (const [entryKey, entry] of FEED_VIRTUAL_ROW_HEIGHT_CACHE) {
        if (entryKey === key || !entryKey.startsWith(`${mode}|`)
          || !entryKey.includes("|duo") || entryKey.includes("-pv")) continue;
        const rowHeight = Number(entry?.rowHeight) || 0;
        if (rowHeight > 0) {
          FEED_VIRTUAL_ROW_HEIGHT_CACHE.set(key, { rowHeight, rowGap: Number(entry.rowGap) || 0 });
          return;
        }
      }
    },
    _captureFeedAnchorForPreview(item) {
      const rowKey = this.previewItemKey(item);
      if (!rowKey) return;
      const feedKey = this._feedScrollKeyFor(this.homeTab);
      const anchor = this._feedAnchor;
      const paneOpen = this.showMobilePreview === true;
      // Re-opening the same target keeps the original capture -- and the
      // pre-preview offset it carries. A different target re-captures.
      if (anchor && anchor.feedKey === feedKey && anchor.rowKey === rowKey) {
        // ZING-17: ...unless the user already browsed away inside the open
        // pane. Then the current place IS the place: re-capture at it instead
        // of forcing the ten-minutes-old position back.
        if (paneOpen && anchor.previewFlow && anchor.previewLayoutKey != null) {
          const landing = Number(anchor.previewLandingY);
          if (Number.isFinite(landing)
            && Math.abs(this._currentScrollY() - landing) > FEED_PREVIEW_BROWSE_TOLERANCE_PX) {
            this._captureFeedAnchor(item, { preview: true });
            this._markPreviewLanding(this._feedAnchor);
          }
        }
        return;
      }
      const captured = this._captureFeedAnchor(item, { preview: true });
      // Switching cards while the pane is open re-lays nothing (the route
      // only swaps `pv`): the live geometry and scroll ARE the landing.
      if (paneOpen) this._markPreviewLanding(captured);
    },
    // Stamp an anchor with the CURRENT preview geometry and scroll: the
    // landing the close (and the reader origin) must fall back to. One
    // definition of "where the pane left the feed", shared by the card-switch
    // path and the open landing (ZING-17).
    _markPreviewLanding(anchor) {
      if (!anchor) return anchor;
      anchor.previewLayoutKey = this.feedVirtualLayoutKey;
      const cols = Number(this.feedVirtualColumns || 0);
      anchor.previewColumns = cols > 0 ? cols : null;
      anchor.previewListOffsetTop = Number(this.feedVirtualListOffsetTop || 0);
      anchor.previewLandingY = this._currentScrollY();
      anchor.previewBrowseY = this._currentScrollY();
      return anchor;
    },
    // Land the feed at `y` and freeze the memory there: the scroll events
    // landing are our own (the restore window says so), and the row-id claim
    // is refreshed so a later pixel restore classifies against the list that
    // is actually on screen. `consume` retires the anchor that asked for this
    // -- but only if nobody captured a newer one in the meantime.
    _landFeedAnchor(key, anchor, y, consume) {
      // ZING-16: mount the window around the anchor's row first, so the
      // scrollTo lands on the full-height document instead of a clamp.
      this._syncFeedVirtualScroll(y);
      window.scrollTo({ top: y, left: 0, behavior: "auto" });
      this._feedRestoreUntil = Date.now() + 350;
      writeFeedScroll(key, y);
      if (!this._feedRowIdsByKey) this._feedRowIdsByKey = {};
      this._feedRowIdsByKey[key] = this._feedLiveRowIds();
      if (consume && this._feedAnchor === anchor) this._feedAnchor = null;
      return y;
    },
    // The exact-offset landing: same rows, no card left to measure -- the
    // captured offset itself is the answer. `y == null` means "derive it in
    // the deferred landing": by that frame the layout-signature remeasure
    // has run, so the virtual fallback sees the fresh geometry (ZING-16).
    _applyFeedAnchorScroll(key, anchor, y, consume) {
      this.$nextTick(() => {
        window.requestAnimationFrame(() => {
          const target = y == null
            ? (this._feedVirtualAnchorY(anchor) ?? anchor.scrollY)
            : y;
          this._landFeedAnchor(key, anchor, target, consume);
          this._scheduleFeedAnchorRetry(anchor, key, target, consume);
        });
      });
    },
    // Zero-leak teardown of the anchor retry window: both pending timers and
    // the four user-input listeners. `removeEventListener` matches on
    // (type, callback, capture) -- the listeners registered with
    // `capture: true` MUST be removed with the matching flag, or every
    // restore would leak four closures holding the component (the AB
    // arbitration's residual blocker).
    _clearFeedAnchorRetry() {
      if (typeof window === "undefined") return;
      if (this._feedAnchorClampTimer) {
        window.clearTimeout(this._feedAnchorClampTimer);
        this._feedAnchorClampTimer = 0;
      }
      if (this._feedAnchorSettleTimer) {
        window.clearTimeout(this._feedAnchorSettleTimer);
        this._feedAnchorSettleTimer = 0;
      }
      const handler = this._feedAnchorSettleHandler;
      if (handler) {
        for (const evt of FEED_ANCHOR_USER_INPUT_EVENTS) {
          window.removeEventListener(evt, handler, { capture: true });
        }
        this._feedAnchorSettleHandler = null;
      }
    },
    // A relaid-out document can clamp the first scrollTo: the rows have not
    // painted yet and the document is still short. One bounded retry, inside
    // the restore window, only while the clamp -- not the user -- is what
    // left us somewhere else. Plus (ZING-16) a settle correction for a
    // landing that measured a mid-relayout position -- cancelled by any user
    // input inside the window, so a 9-128px user scroll is never rolled back.
    // A new schedule replaces any previous window: stale timers and
    // listeners must not stack or fire into the new one.
    _scheduleFeedAnchorRetry(anchor, key, desiredY, consume) {
      this._clearFeedAnchorRetry();
      this._feedAnchorSettleCancelled = false;
      this._feedAnchorClampTimer = window.setTimeout(() => {
        this._feedAnchorClampTimer = 0;
        if (Date.now() > Number(this._feedRestoreUntil || 0)) return;
        const y = this._currentScrollY();
        if (Math.abs(y - desiredY) <= 8) return;
        if (!this._scrollPinnedToDocumentEnd()) return;
        const live = this._resolveFeedAnchorEl(anchor.rowKey);
        const rect = live ? live.getBoundingClientRect() : null;
        let retryY = desiredY;
        if (rect && Number.isFinite(Number(rect.top)) && anchor.viewportTop != null) {
          retryY = Math.max(0, Math.round(y + Number(rect.top) - Number(anchor.viewportTop)));
        }
        this._landFeedAnchor(key, anchor, retryY, consume);
      }, 150);
      const cancelOnUserInput = () => {
        this._feedAnchorSettleCancelled = true;
        // The user owns the place now: the settle machinery is done -- drop
        // the listeners and the settle timer at once.
        if (this._feedAnchorSettleHandler) {
          for (const evt of FEED_ANCHOR_USER_INPUT_EVENTS) {
            window.removeEventListener(evt, this._feedAnchorSettleHandler, { capture: true });
          }
          this._feedAnchorSettleHandler = null;
        }
        if (this._feedAnchorSettleTimer) {
          window.clearTimeout(this._feedAnchorSettleTimer);
          this._feedAnchorSettleTimer = 0;
        }
      };
      this._feedAnchorSettleHandler = cancelOnUserInput;
      for (const evt of FEED_ANCHOR_USER_INPUT_EVENTS) {
        window.addEventListener(evt, cancelOnUserInput, { passive: true, capture: true });
      }
      this._feedAnchorSettleTimer = window.setTimeout(() => {
        this._feedAnchorSettleTimer = 0;
        // The window is over, whatever its outcome: unbind before correcting.
        if (this._feedAnchorSettleHandler) {
          for (const evt of FEED_ANCHOR_USER_INPUT_EVENTS) {
            window.removeEventListener(evt, this._feedAnchorSettleHandler, { capture: true });
          }
          this._feedAnchorSettleHandler = null;
        }
        if (Date.now() > Number(this._feedRestoreUntil || 0)) return;
        if (this._feedAnchorSettleCancelled) return;
        this._correctFeedAnchorSettle(anchor, key, this._currentScrollY(), consume);
      }, 300);
    },
    // ZING-16: correct a landing that measured a mid-relayout position --
    // only while the drift is a settling amount (the rows above the anchor
    // painting to their real height). A genuine user move (large error), an
    // unmeasurable card or a missing capture point is left alone.
    _correctFeedAnchorSettle(anchor, key, y, consume) {
      const live = this._resolveFeedAnchorEl(anchor.rowKey);
      const rect = live ? live.getBoundingClientRect() : null;
      if (!rect || !Number.isFinite(Number(rect.top))) return;
      const vpTop = Number(anchor.viewportTop);
      if (!Number.isFinite(vpTop)) return;
      const err = Math.abs(Number(rect.top) - vpTop);
      if (err <= 8 || err > 128) return;
      this._landFeedAnchor(key, anchor, Math.max(0, Math.round(y + Number(rect.top) - vpTop)), consume);
    },
    // Put the feed back at the anchor. Returns true when the anchor took the
    // restore over (the caller must not run the pixel restore on top); false
    // means "no anchor for this feed" or "pending -- let the pixel path
    // carry it".
    _restoreFeedAnchor(tabKey, opts = {}) {
      if (typeof window === "undefined") return false;
      const consume = opts?.consume === true;
      const key = this._feedScrollKeyFor(tabKey);
      const anchor = this._feedAnchor;
      if (!key || !anchor || anchor.feedKey !== key) return false;
      // ZING-17: a preview-flow anchor lands through the virtual row math --
      // O(1), one bounded correction, no clamp/settle retry window. The
      // legacy / paged / plain anchors below keep their DOM paths untouched.
      if (anchor.previewFlow === true && !this.feedPaged && Number(anchor.itemIndex) >= 0
        && this._restorePreviewVirtualAnchor(key, anchor, consume)) {
        return true;
      }
      const cls = classifyFeedScrollRestore(anchor.rowIds, this._feedLiveRowIds());
      const node = this._resolveFeedAnchorEl(anchor.rowKey);
      const rect = node ? node.getBoundingClientRect() : null;
      const measurable = !!(rect && Number.isFinite(Number(rect.top)));
      // The scroll events landing from the restore are our own; open the
      // window now so nothing writes the in-between positions back.
      this._feedRestoreUntil = Date.now() + 350;
      if (!measurable) {
        if (cls === FEED_SCROLL_SAME) {
          // ZING-16: with the card unmounted by the virtual window, the
          // deferred landing re-derives the place from the anchor (exact
          // offset when the layout signature still matches, row math when
          // it changed); paged mode and anchors without an index keep the
          // exact-offset fallback.
          this._applyFeedAnchorScroll(key, anchor, null, consume);
          return true;
        }
        if (cls === FEED_SCROLL_STALE) {
          // A different list and the target card is gone: nothing left to
          // anchor to -- drop the claim instead of scrolling into nowhere.
          this._forgetFeedAnchor(key);
          return false;
        }
        // Pending: the rows have not landed. Keep the anchor; the pixel
        // memory's pending/retry path carries the offset until they do.
        writeFeedScroll(key, anchor.scrollY);
        return false;
      }
      // Viewport anchoring -- the card is on screen (even when pages were
      // appended around it), so put it back exactly where the user left it.
      // Measure after the layout classes settle, not in this pre-flush tick.
      const viewportTop = anchor.viewportTop == null ? null : Number(anchor.viewportTop);
      this.$nextTick(() => {
        window.requestAnimationFrame(() => {
          const live = this._resolveFeedAnchorEl(anchor.rowKey);
          const liveRect = live ? live.getBoundingClientRect() : null;
          let y = anchor.scrollY;
          if (liveRect && Number.isFinite(Number(liveRect.top)) && viewportTop != null) {
            y = Math.max(0, Math.round(this._currentScrollY() + Number(liveRect.top) - viewportTop));
          }
          this._landFeedAnchor(key, anchor, y, consume);
          this._scheduleFeedAnchorRetry(anchor, key, y, consume);
        });
      });
      return true;
    },
    _forgetFeedAnchor(key) {
      forgetFeedScroll(key);
      if (this._feedRowIdsByKey) delete this._feedRowIdsByKey[key];
      const anchor = this._feedAnchor;
      if (anchor && anchor.feedKey === key) this._feedAnchor = null;
    },
    // --- ZING-17: the O(1) preview close landing ------------------------------
    // The anchor describing WHERE THE USER IS NOW inside an open preview pane:
    // the clicked card's place when nothing moved, the viewport-top card's
    // place after the user scrolled around (pure row math on the saved preview
    // geometry -- no DOM, no list walk). The close landing and the reader
    // origin share this one definition of "the current place".
    // Where the user browsed to inside the open pane: the LIVE window scroll
    // while the dashboard owns it, the SAVED preview browse scroll after a
    // reader detour (the live scroll is the reader page's then). `landing` is
    // the offset the pane landed at; anything beyond the tolerance is a
    // browse. One definition for the close landing and the reader origin.
    _previewBrowseState(anchor) {
      const landing = Number(anchor.previewLandingY);
      const saved = Number(anchor.previewBrowseY);
      const liveY = this._currentScrollY();
      const tol = FEED_PREVIEW_BROWSE_TOLERANCE_PX;
      // A payload anchor folded in from a reader origin carries its browse
      // snapshot (`previewOriginFrozen`, one-shot): the destination page's
      // window.scrollY says nothing about where the feed was left -- reading
      // it would drop an unscrolled detour back to the top of the list and
      // let a stale snapshot override a live scroll (ZING-17 review round 3,
      // blocker #2). The restore landing that consumes the payload clears the
      // flag; a live dashboard close reads the live scroll only.
      if (anchor.previewOriginFrozen === true && Number.isFinite(saved)) {
        return {
          browsed: Number.isFinite(landing) && Math.abs(saved - landing) > tol,
          browseY: saved,
        };
      }
      return {
        browsed: Number.isFinite(landing) && Math.abs(liveY - landing) > tol,
        browseY: liveY,
      };
    },
    _previewEffectiveAnchor(anchor) {
      if (!anchor || anchor.previewFlow !== true) return anchor;
      // After a reader detour the saved preview browse scroll wins over the
      // live window scroll: the live one is the READER page's, and recomputing
      // from it would place the top-of-list card instead of the one the user
      // was browsing (ZING-17 review #2). On the live dashboard both agree.
      const { browsed, browseY: curY } = this._previewBrowseState(anchor);
      if (!browsed) return anchor;
      const previewCols = Number(anchor.previewColumns);
      if (!Number.isFinite(previewCols) || previewCols <= 0) return anchor;
      // `Number(null)` is 0 and finite: an absent origin must fall through to
      // the live one, not adopt 0 (ZING-17 review #3).
      const previewOffsetTop = anchor.previewListOffsetTop;
      const listOffsetTop = previewOffsetTop == null || !Number.isFinite(Number(previewOffsetTop))
        ? this.feedVirtualListOffsetTop
        : Number(previewOffsetTop);
      const previewGrid = this._feedVirtualGridAt(curY, {
        columns: previewCols,
        cacheKey: anchor.previewLayoutKey,
        listOffsetTop,
      });
      const browse = feedVirtualBrowseAnchor(previewGrid, { scrollY: curY, listOffsetTop });
      // Ground the viewport place in the PAINTED card: the uniform-stride
      // model carries the cumulative row-height drift (~0.2px/row at depth),
      // and the landing must return to where the card IS, not where the model
      // thinks it is -- one bounded rect read over the row's mounted cards
      // (ZING-17 review round 2, blocker #3). The refine's rect check then
      // measures the residual base-layout drift and corrects once.
      let viewportTop = browse.viewportTop;
      const rowIdx = Number(browse.rowIndex);
      if (Number.isFinite(rowIdx) && rowIdx >= 0) {
        for (const entry of (this.feedVirtualCards || [])) {
          if (Math.floor(Number(entry?.itemIndex || 0) / previewCols) !== rowIdx) continue;
          const node = this._resolveFeedAnchorEl(this.previewItemKey(entry.item));
          if (!node) continue;
          const rect = node.getBoundingClientRect();
          if (rect && Number.isFinite(Number(rect.top))) {
            viewportTop = Number(rect.top);
            break;
          }
        }
      }
      return {
        ...anchor,
        itemIndex: browse.itemIndex,
        inRowOffset: browse.inRowOffset,
        viewportTop,
        previewBrowseY: curY,
      };
    },
    // "Just opened and closed" returns the clicked card to its captured place
    // (the exact offset when the base layout's signature -- and its measured
    // row-height cache -- survived the trip, zero error). "Browsed with the
    // pane open, then closed" re-derives the place from the CURRENT preview
    // scroll -- never the original card. Returns false when this anchor has
    // no usable row math, so the caller falls through to the legacy paths.
    _restorePreviewVirtualAnchor(key, anchor, consume) {
      const { browsed, browseY } = this._previewBrowseState(anchor);
      const eff = browsed ? this._previewEffectiveAnchor(anchor) : anchor;
      // Bookkeeping for the acceptance probe: the eff this landing used.
      this._feedPreviewLastEff = { browsed, browseY, itemIndex: eff.itemIndex, viewportTop: eff.viewportTop };
      if (!browsed && anchor.layoutKey != null && anchor.layoutKey === this.feedVirtualLayoutKey
        && Number.isFinite(Number(anchor.scrollY))) {
        // The base layout is exactly where the capture was measured: the
        // captured offset IS the answer (and the phone's no-reflow overlay
        // lands here too -- nothing moved, nothing to measure).
        return this._landPreviewVirtualTarget(
          key, anchor, eff, consume, Math.max(0, Math.round(Number(anchor.scrollY))), false,
        );
      }
      // The base layout's origin is PREDICTED from the base signature's last
      // measurement: the capture's own `layoutOffsetTop` may have been stamped
      // inside the preview layout (a card switch re-captures there), and the
      // close lands on the base grid (ZING-17 review round 3).
      const grid = this._feedVirtualGridAt(browseY, {
        listOffsetTop: this._feedVirtualPredictedOffsetTop(this.feedVirtualLayoutKey),
      });
      const targetY = feedVirtualAnchorTarget(grid, eff);
      // A correction is only worth a frame when the open DID reflow: the
      // phone overlay's preview signature equals the base one.
      // ZING-19: compare against the LIVE base signature, not the capture's
      // `layoutKey`. A card switch INSIDE the open pane re-captures the
      // anchor there, so `layoutKey` itself carries a preview signature and
      // the old comparison was always false -- the close after A->B->C
      // skipped its post-paint refine and rect check and could land a few
      // pixels off. `previewLayoutKey` (the pane-open signature, `-pv...` on
      // tablet/duo) vs the current base key is the real "did the close
      // reflow" test; the phone overlay's equal signatures still skip it.
      const refined = anchor.previewLayoutKey != null && anchor.previewLayoutKey !== this.feedVirtualLayoutKey;
      return this._landPreviewVirtualTarget(key, anchor, eff, consume, targetY, refined);
    },
    // The shared landing sequence: sync the window to the target BEFORE the
    // patch (the padding must describe the full list at the target row, or the
    // still-relaying document clamps), scrollTo + memory write + consume on
    // nextTick, then ONE rAF correction when the measured geometry moved it.
    _landPreviewVirtualTarget(key, anchor, eff, consume, targetY, refine) {
      const token = ++this._feedPreviewLandToken;
      this._feedPreviewLandingActive = true;
      // Fresh measurement mark for this landing (review round 3).
      this._feedPreviewLandMark = null;
      this._syncFeedVirtualScroll(targetY);
      this.$nextTick(() => {
        if (this._feedPreviewLandToken !== token) return;
        window.scrollTo({ top: targetY, left: 0, behavior: "auto" });
        // The landing's own scroll events are ours: keep the memory window
        // open, write the landed offset and retire the anchor that asked.
        this._feedRestoreUntil = Date.now() + 350;
        writeFeedScroll(key, targetY);
        if (!this._feedRowIdsByKey) this._feedRowIdsByKey = {};
        this._feedRowIdsByKey[key] = this._feedLiveRowIds();
        if (consume && this._feedAnchor === anchor) this._feedAnchor = null;
        // The frozen origin is one-shot: this landing consumed the payload's
        // browse snapshot (review round 3, blocker #2) -- later live scrolls
        // read the live window scroll again.
        if (anchor.previewOriginFrozen === true) anchor.previewOriginFrozen = false;
        this._releaseVirtualViewportCovers();
        if (!refine) {
          this._feedPreviewLandingActive = false;
          this._feedPreviewLandMark = { at: performance.now(), kind: "microtask" };
          return;
        }
        if (typeof window.requestAnimationFrame !== "function") {
          this._feedPreviewLandingActive = false;
          this._feedPreviewLandMark = { at: performance.now(), kind: "microtask" };
          return;
        }
        window.requestAnimationFrame(() => {
          this._refineFeedVirtualPreviewLanding(token, targetY, eff, (y2) => {
            // A corrected landing rewrites the memory at the corrected spot.
            writeFeedScroll(key, y2);
          });
        });
      });
      return true;
    },
    // --- background refresh gating -------------------------------------------
    // The 30s tick is the feed's freshness heartbeat, but a whole-table
    // refresh is a reset: appended pages collapse back to page one and the
    // document height drops under the user. So the tick only refreshes while
    // nothing owns the feed's place -- no overlay, no anchor, no deep scroll,
    // no paged stack -- and never while the page is deactivated at all.
    _startAutoRefreshTimer() {
      // Idempotent: activated() runs on every KeepAlive re-entry, and a second
      // interval would double the tick rate.
      if (this._autoRefreshTimer) return;
      this._autoRefreshTimer = setInterval(() => this._onAutoRefreshTick(), AUTO_REFRESH_INTERVAL_MS);
    },
    _stopAutoRefreshTimer() {
      if (!this._autoRefreshTimer) return;
      clearInterval(this._autoRefreshTimer);
      this._autoRefreshTimer = null;
    },
    _canAutoRefreshFeedNow() {
      // Overlays own the screen: a refresh behind an open pane would reset the
      // rows the pane points at.
      if (this.showMobilePreview || this.showDesktopHoverPreview || this.tagExploreOpen
        || this.longPressPickerOpen) return false;
      // An anchor mid-flight owns the feed's place: refreshing now would reset
      // the very rows the anchor will restore against.
      if (this._feedAnchorForCurrentFeed()) return false;
      // Paged mode deep in the stack: a whole-table refresh jumps back to
      // page one, which is a different place.
      if (this.feedPaged && Number(this.feedPage || 1) > 1) return false;
      // Deep scroll position outranks freshness: the user is reading, not
      // refreshing. Only the top of the feed is fair game for a whole-table
      // reload.
      return this._currentScrollY() <= AUTO_REFRESH_TOP_SLOP;
    },
    _onAutoRefreshTick() {
      if (!this.isRealtimeRefreshTab(this.homeTab)) return;
      if (!this.isFeedStale(this.homeTab, AUTO_REFRESH_TTL_MS)) return;
      // Stale but not safe: skip this tick -- the next one re-checks, and the
      // user returning to the top (or closing an overlay) unblocks it.
      if (!this._canAutoRefreshFeedNow()) return;
      this.refreshCurrentHomeFeed({ force: false }).catch(() => null);
    },
    _feedTabSwitchCanRefresh(nextTab) {
      // The tab watcher's refresh gate, same contract as the tick's: a tab
      // holding a deep saved offset, an open overlay or an in-flight anchor
      // must not be reset to page one by the switch itself.
      if (this.showMobilePreview || this.showDesktopHoverPreview || this.tagExploreOpen
        || this.longPressPickerOpen) return false;
      const anchor = this._feedAnchor;
      if (anchor && anchor.feedKey === this._feedScrollKeyFor(nextTab)) return false;
      return Number(readFeedScroll(this._feedScrollKeyFor(nextTab))) <= AUTO_REFRESH_TOP_SLOP;
    },
    // --- paging ---------------------------------------------------------------
    // Every pager entry point funnels through here so the "a new page means a
    // new place" rule is written once.
    async _applyPagerMove(run) {
      const before = Number(this.feedPage || 1);
      await run();
      if (Number(this.feedPage || 1) === before) return;
      this._scrollFeedToTop();
    },
    onPagerPrev() {
      if (!this.feedCanPrev) return;
      return this._applyPagerMove(() => this.prevFeedPage().catch(() => null));
    },
    onPagerNext() {
      if (!this.feedCanNext) return;
      return this._applyPagerMove(() => this.nextFeedPage().catch(() => null));
    },
    onPagerJump(page) {
      return this._applyPagerMove(() => this.goToFeedPage(page).catch(() => null));
    },
    setLongPressBodyLock(locked) {
      if (typeof document === "undefined") return;
      const body = document.body;
      if (!body) return;
      if (locked) {
        if (this._longPressBodyLocked) return;
        this._longPressBodyPrevOverflow = String(body.style.overflow || "");
        body.style.overflow = "hidden";
        this._longPressBodyLocked = true;
        return;
      }
      if (!this._longPressBodyLocked) return;
      body.style.overflow = String(this._longPressBodyPrevOverflow || "");
      this._longPressBodyPrevOverflow = "";
      this._longPressBodyLocked = false;
    },
    closeDesktopHoverPreview() {
      if (this._hoverLeaveTimer) {
        clearTimeout(this._hoverLeaveTimer);
        this._hoverLeaveTimer = null;
      }
      if (this._hoverOpenTimer) {
        clearTimeout(this._hoverOpenTimer);
        this._hoverOpenTimer = null;
      }
      this._hoverPendingItem = null;
      this._hoverPendingPos = null;
      this._hoverTargetRect = null;
      this._hoverInsidePreview = false;
      this.desktopGhostEditActive = false;
      this.showDesktopHoverPreview = false;
      this.desktopHoverPreviewItem = null;
      this.desktopHoverPreviewMaxHeightPx = 0;
    },
    clearDesktopHoverTimer() {
      if (this._hoverLeaveTimer) {
        clearTimeout(this._hoverLeaveTimer);
        this._hoverLeaveTimer = null;
      }
    },
    _hoverItemKey(item) {
      return String(item?.id || `${item?.source || ""}:${item?.arcid || ""}:${item?.gid || 0}:${item?.token || ""}`);
    },
    _openDesktopHoverPreview(item, pos) {
      this.desktopHoverPreviewItem = item || null;
      const p = pos || { x: 8, y: 8 };
      this._applyDesktopHoverPosition(p);
      this.showDesktopHoverPreview = !!item;
      this.desktopHoverPreviewKey = Number(this.desktopHoverPreviewKey || 0) + 1;
      // A new ghost card starts in the browse state; the fresh PreviewCard
      // instance does not emit an edit-mode change of its own.
      this.desktopGhostEditActive = false;
    },
    /**
     * ZING-27: every ghost reposition funnels through here -- x, y AND the
     * card's height budget move together (resolveDesktopHoverPosition returns
     * all three from one computation), so the card can never keep a stale
     * budget from a previous placement.
     */
    _applyDesktopHoverPosition(pos) {
      this.desktopHoverPreviewX = Number(pos?.x || 8);
      this.desktopHoverPreviewY = Number(pos?.y || 8);
      this.desktopHoverPreviewMaxHeightPx = Math.max(0, Number(pos?.maxHeightPx || 0));
    },
    _scheduleDesktopHoverOpen(item, event) {
      const pos = this.positionDesktopHoverPreview(event);
      if (!pos) return;
      if (this._hoverOpenTimer) {
        clearTimeout(this._hoverOpenTimer);
        this._hoverOpenTimer = null;
      }
      this._hoverPendingItem = item || null;
      this._hoverPendingPos = pos;
      this._hoverOpenTimer = setTimeout(() => {
        this._hoverOpenTimer = null;
        const pending = this._hoverPendingItem;
        const pendingPos = this._hoverPendingPos;
        this._hoverPendingItem = null;
        this._hoverPendingPos = null;
        if (!pending) return;
        this._openDesktopHoverPreview(pending, pendingPos);
      }, Math.max(250, Number(this._hoverOpenDelayMs || 1000)));
    },
    onCardMouseEnter(item, event) {
      if (this.effectivePreviewUiMode !== "desktop") return;
      if (String(item?.source || "") === "folder") return;
      const target = event?.currentTarget;
      if (target && typeof target.getBoundingClientRect === "function") {
        this._hoverTargetRect = target.getBoundingClientRect();
      }
      if (this._hoverLeaveTimer) {
        clearTimeout(this._hoverLeaveTimer);
        this._hoverLeaveTimer = null;
      }
      const currentKey = this._hoverItemKey(this.desktopHoverPreviewItem || null);
      const nextKey = this._hoverItemKey(item || null);
      if (currentKey && currentKey === nextKey && this.desktopHoverPreviewItem) {
        const pos = this.positionDesktopHoverPreview(event);
        if (pos) {
          this._applyDesktopHoverPosition(pos);
        }
        return;
      }
      this._scheduleDesktopHoverOpen(item, event);
    },
    onCardMouseMove(item, event) {
      if (this.effectivePreviewUiMode !== "desktop") return;
      if (String(item?.source || "") === "folder") return;
      const nextKey = this._hoverItemKey(item || null);
      const currentKey = this._hoverItemKey(this.desktopHoverPreviewItem || null);
      const pendingKey = this._hoverItemKey(this._hoverPendingItem || null);
      const pos = this.positionDesktopHoverPreview();
      if (!pos) return;
      if (currentKey && currentKey === nextKey && this.desktopHoverPreviewItem) {
        this._applyDesktopHoverPosition(pos);
        return;
      }
      if (pendingKey && pendingKey === nextKey) {
        this._hoverPendingPos = pos;
      }
    },
    onCardMouseLeave() {
      if (this.effectivePreviewUiMode !== "desktop") return;
      this._hoverTargetRect = null;
      if (this._hoverOpenTimer) {
        clearTimeout(this._hoverOpenTimer);
        this._hoverOpenTimer = null;
      }
      this._hoverPendingItem = null;
      this._hoverPendingPos = null;
      if (this._hoverLeaveTimer) clearTimeout(this._hoverLeaveTimer);
      this._hoverLeaveTimer = setTimeout(() => {
        if (!this._hoverInsidePreview && !this.desktopGhostEditActive) {
          this.showDesktopHoverPreview = false;
          this.desktopHoverPreviewItem = null;
        }
      }, 180);
    },
    onGhostPreviewEnter() {
      this._hoverInsidePreview = true;
      if (this._hoverLeaveTimer) {
        clearTimeout(this._hoverLeaveTimer);
        this._hoverLeaveTimer = null;
      }
    },
    onGhostPreviewLeave() {
      this._hoverInsidePreview = false;
      if (!this.desktopGhostEditActive) {
        this.showDesktopHoverPreview = false;
        this.desktopHoverPreviewItem = null;
      }
    },
    // ZING-22: the ghost's card entered/left its edit variant.
    onGhostEditModeChange(active) {
      this.desktopGhostEditActive = !!active;
    },
    positionDesktopHoverPreview(event = null) {
      let rect = this._hoverTargetRect;
      if (!rect) {
        const target = event?.currentTarget;
        if (!target || typeof target.getBoundingClientRect !== "function") return null;
        rect = target.getBoundingClientRect();
        this._hoverTargetRect = rect;
      }
      // ZING-27: placement AND the card's height budget from one source.
      return resolveDesktopHoverPosition(rect, {
        width: Number(window.innerWidth || 0),
        height: Number(window.innerHeight || 0),
      });
    },
    showNlToggle() {
      return true;
    },
    toggleNlSearch() {
      if (!this.showNlToggle()) return;
      this.config.SEARCH_NL_ENABLED = !this.config.SEARCH_NL_ENABLED;
    },
    requestFavoriteToggle(item) {
      const key = String(item?.arcid || "").trim();
      const next = !this.isFavorited(item);
      // The previews hold *snapshot* objects (the desktop hover ghost and the
      // mobile full-screen card) while the store patches the feed rows by
      // replacing them -- so the snapshot would keep the old star forever.
      // Flip what the user is actually looking at, and undo it if the write fails.
      this._patchPreviewFavoriteSnapshot(key, next);
      this.toggleFavorite(item).then((ok) => {
        if (ok === false) this._patchPreviewFavoriteSnapshot(key, !next);
      }).catch(() => null);
    },
    _patchPreviewFavoriteSnapshot(arcid, on) {
      const key = String(arcid || "").trim();
      if (!key) return;
      const patch = (row) => {
        if (!row || String(row.arcid || "").trim() !== key) return row;
        const tags = (row.tags || [])
          .map((x) => String(x || "").trim())
          .filter(Boolean)
          .filter((x) => x.toLowerCase() !== "favorited");
        return { ...row, tags: on ? [...tags, "favorited"] : tags };
      };
      if (this.desktopHoverPreviewItem) {
        this.desktopHoverPreviewItem = patch(this.desktopHoverPreviewItem);
      }
      if (this.tempMobileItem) {
        this.tempMobileItem = patch(this.tempMobileItem);
      }
    },
    requestLocalDelete(item) {
      const src = String(item?.source || "").trim();
      const arcid = String(item?.arcid || "").trim();
      if (src !== "works" || !arcid) return;
      this.deleteDialogItem = item;
      this.deleteDialogDeleteFiles = false;
      this.deleteDialogDeleteDb = false;
      this.deleteDialogDeleteReadEvents = false;
      this.deleteDialogDangerConfirmed = false;
      this.deleteDialogOpen = true;
    },
    async applyLocalDelete() {
      const item = this.deleteDialogItem;
      this.deleteDialogOpen = false;
      this.deleteDialogItem = null;
      if (!item) return;
      const arcid = String(item?.arcid || "").trim();
      if (!arcid) return;
      try {
        await deleteLocalGallery({
          arcid,
          delete_files: !!this.deleteDialogDeleteFiles,
          delete_db: !!this.deleteDialogDeleteDb,
          delete_read_events: !!this.deleteDialogDeleteReadEvents,
        });
        await this.resetHomeFeed();
      } catch (_e) {
        // store/api layer handles error text elsewhere
      }
    },
    categoryLabelFor(cat) {
      return getCategoryLabel(cat, this.t);
    },
    /**
     * ZING-22: a PreviewCard edit-mode save landed.
     *
     * Same contract as the retired quick-add dialog's apply: fold the
     * batch-update deltas into the row already on screen (a single-card refresh
     * that keeps the scroll position), and re-point every open pane at the
     * patched row. A whole-feed reset stays reachable ONLY as the fallback for
     * a row nobody can find or a refused edit -- the happy path must never
     * rebuild the grid.
     */
    async onPreviewMetaUpdated(payload) {
      const arcid = String(payload?.arcid || "").trim();
      const edit = (payload?.edit && typeof payload.edit === "object") ? payload.edit : null;
      const ns = String(payload?.namespace || "").trim();
      const target = arcid ? this.findMetaTargetItem(arcid) : null;
      if (!arcid || !edit) {
        await this.resetHomeFeed();
        this.refreshOpenPreviewFromFeed();
        return;
      }
      if (edit.ok === false) {
        // The server refused the edit: a stale card is worse than a rebuild --
        // but only when a row on screen actually holds the gallery.
        if (target) {
          await this.resetHomeFeed();
          this.refreshOpenPreviewFromFeed();
        }
        return;
      }
      if (!target) {
        // Nobody on screen holds this row (an overlay's search result outside
        // the feed already merged its own snapshot locally): do not pay for a
        // whole-feed rebuild nobody needs (ZING-22 review round 1).
        return;
      }
      const merged = mergeMetaEditIntoItem(target, { ...edit, namespace: ns });
      this.patchHomeItem(merged);
      this.refreshOpenPreviewFromArcids(arcid);
    },
    // The row a metadata edit targets, looked up across the feed states. Used
    // to merge the edit back into the exact snapshot on screen.
    findMetaTargetItem(arcid) {
      const key = String(arcid || "").trim();
      if (!key) return null;
      const own = Array.isArray(this.activeHomeState?.items) ? this.activeHomeState.items : [];
      return (
        own.find((r) => String(r?.arcid || "").trim() === key)
        || [
          ...(Array.isArray(this.homeLocal?.items) ? this.homeLocal.items : []),
          ...(Array.isArray(this.homeHistory?.items) ? this.homeHistory.items : []),
          ...(Array.isArray(this.homeLocalFavorite?.items) ? this.homeLocalFavorite.items : []),
        ].find((r) => String(r?.arcid || "").trim() === key)
        || (String(this.mobilePreviewItem?.arcid || "").trim() === key ? this.mobilePreviewItem : null)
        || (String(this.tempMobileItem?.arcid || "").trim() === key ? this.tempMobileItem : null)
        || (String(this.desktopHoverPreviewItem?.arcid || "").trim() === key ? this.desktopHoverPreviewItem : null)
        || null
      );
    },
    // Point whichever pane is showing `arcid` at the freshly patched feed row.
    refreshOpenPreviewFromArcids(arcid) {
      const key = String(arcid || "").trim();
      if (!key) return;
      const hit = this.findMetaTargetItem(key)
        || (this.$refs.previewCard?.item && String(this.$refs.previewCard.item.arcid || "").trim() === key
          ? this.$refs.previewCard.item
          : null);
      if (!hit) return;
      if (String(this.mobilePreviewItem?.arcid || "").trim() === key) this.mobilePreviewItem = hit;
      if (String(this.tempMobileItem?.arcid || "").trim() === key) this.tempMobileItem = hit;
      if (String(this.desktopHoverPreviewItem?.arcid || "").trim() === key) this.desktopHoverPreviewItem = hit;
    },
    // Re-resolve whichever preview pane is open against the current feed rows.
    // Called after anything that rewrites a gallery's metadata, so the pane shows
    // the edit the user just made rather than the row it was opened with.
    refreshOpenPreviewFromFeed() {
      const pv = String(this.$route?.query?.pv || "").trim();
      if (!pv) return;
      const hit = this.findPreviewItemByKey(pv)
        || this.findPreviewItemByKey(pv, Array.isArray(this.activeHomeState?.items) ? this.activeHomeState.items : []);
      if (!hit) return;
      if (this.previewItemKey(this.mobilePreviewItem) === pv) this.mobilePreviewItem = hit;
      // `tempMobileItem` shadows the feed in `resolvedMobilePreviewItem`, so it has
      // to be refreshed too -- otherwise the pane keeps the pre-edit snapshot.
      if (this.previewItemKey(this.tempMobileItem) === pv) this.tempMobileItem = hit;
      if (this.previewItemKey(this.desktopHoverPreviewItem) === pv) this.desktopHoverPreviewItem = hit;
    },
    async onPreviewApplyTagFilter(payload) {
      const tag = String(typeof payload === "object" && payload !== null ? (payload.tag || "") : (payload || "")).trim();
      if (!tag) return;
      if (this.effectivePreviewUiMode === "desktop") {
        this.showDesktopHoverPreview = false;
        this._hoverInsidePreview = false;
      }
      this.tagExploreSeedTag = tag;
      this.tagExploreOpen = true;
    },
    closeAllOverlayPanels() {
      this.quickSearchOpen = false;
      this.imageSearchDialog = false;
      this.homeFiltersOpen = false;
      this.localSortOpen = false;
      this.favoriteDialogOpen = false;
      this.deleteDialogOpen = false;
      this.tagExploreOpen = false;
      this.tagExploreSeedTag = "";
      const hasPv = this.useRoutePreview && !!String(this.$route?.query?.pv || "").trim();
      if (hasPv) {
        this.mobilePreviewItem = null;
        this.tempMobileItem = null;
        // ZING-19: the same history teardown as `closeMobilePreview` -- pop
        // the entry this page pushed, rewrite everything else, so closing
        // every overlay never leaves a duplicate preview record behind.
        this._teardownPreviewRoute();
      } else {
        this.mobilePreviewItem = null;
        this.tempMobileItem = null;
      }
      this.restoreLeftTabletPreviewRailMode(true);
    },
    _mergeHydratedItem(current, incoming) {
      const cur = (current && typeof current === "object") ? current : {};
      const row = (incoming && typeof incoming === "object") ? incoming : {};
      return {
        ...cur,
        ...row,
        meta: { ...(cur.meta || {}), ...(row.meta || {}) },
        raw: { ...(cur.raw || {}), ...(row.raw || {}) },
        tags: Array.isArray(row.tags) ? row.tags : (cur.tags || []),
        tags_translated: Array.isArray(row.tags_translated) ? row.tags_translated : (cur.tags_translated || []),
      };
    },
    // A hydrated row is a *fresher version of an item we already hold*. The
    // preview panes keep their own snapshot (the row object they were opened
    // with), so replacing the feed is not enough -- the open pane would keep
    // showing the tags the user just edited away.
    //
    // This used to open with a call to a hydration helper that does not exist
    // anywhere in the tree (an EH-era leftover). The call threw on every
    // hydration and the merge below it never ran, which is exactly the "edit a
    // tag, the card does not change" report. The store now owns the row patch.
    onPreviewHydrated(item) {
      const key = this.previewItemKey(item);
      if (!key) return;
      this.patchHomeItem(item);
      if (this.previewItemKey(this.desktopHoverPreviewItem) === key && this.desktopHoverPreviewItem) {
        this.desktopHoverPreviewItem = this._mergeHydratedItem(this.desktopHoverPreviewItem, item);
      }
      if (this.previewItemKey(this.mobilePreviewItem) === key && this.mobilePreviewItem) {
        this.mobilePreviewItem = this._mergeHydratedItem(this.mobilePreviewItem, item);
      }
      if (this.previewItemKey(this.tempMobileItem) === key && this.tempMobileItem) {
        this.tempMobileItem = this._mergeHydratedItem(this.tempMobileItem, item);
      }
    },
    applyReaderOriginRestore(options = {}) {
      if (typeof window === "undefined") return false;
      let payload = null;
      try {
        const raw = window.sessionStorage.getItem("zgl_reader_origin");
        if (raw) payload = JSON.parse(raw);
      } catch {
        payload = null;
      }
      if (!payload || typeof payload !== "object") return false;
      try {
        window.sessionStorage.removeItem("zgl_reader_origin");
      } catch {
        // ignore
      }
      const tab = String(payload.tab || "").trim();
      const legacy = {
        recommend: "local_gallery",
        favorite: "local_favorite",
        local: "local_gallery",
        history: "local_history",
        search: this.scopeDefaultTab(),
      };
      const mappedTab = legacy[tab] || tab;
      if (["local_gallery", "local_favorite", "local_history"].includes(mappedTab) && this.isTabInScope(mappedTab)) {
        this.setHomeTab(mappedTab);
      }
      const vm = String(payload.viewMode || "").trim();
      if (["wide", "compact", "list"].includes(vm)) {
        this.homeViewMode = vm;
      }
      const restoreOverlay = payload.tagExploreOpen === true;
      if (restoreOverlay) {
        this.tagExploreSeedTag = String(payload.tagExploreSeedTag || "").trim();
        this.tagExploreOpen = true;
      }
      // The mount path re-opens the preview the reader left (mobile Back and
      // refresh reproduce it); a KeepAlive `activated()` must NOT -- the
      // reader's Home button lands on a clean dashboard, and a browser Back
      // onto a `?pv=` route keeps the preview by itself.
      const reopenPreview = options?.reopenPreview !== false;
      const pv = String(payload.pv || "").trim();
      let reopenedPreview = false;
      if (reopenPreview && this.useRoutePreview && pv && String(this.$route?.query?.pv || "").trim() !== pv) {
        const q = { ...(this.$route?.query || {}), pv };
        this.$router.replace({ query: q }).catch(() => null);
        reopenedPreview = true;
      }
      // The origin carries the pre-detour anchor. The component field survives
      // KeepAlive, so a live anchor wins -- the payload only matters on a full
      // reload or remount, where nothing else remembers the place.
      const payloadAnchor = payload.anchor && typeof payload.anchor === "object" ? payload.anchor : null;
      const feedKey = this._feedScrollKeyFor(this.homeTab);
      // ZING-17 review #2: a payload carrying the preview browse scroll
      // REPLACES a stale KeepAlive anchor -- it was snapshotted at startReader,
      // i.e. it IS the current browse place; the live anchor only wins when
      // the payload carries no browse snapshot (the historic precedence).
      const payloadWins = payloadAnchor && payloadAnchor.feedKey === feedKey
        && (!this._feedAnchor || payloadAnchor.previewBrowseY != null);
      if (payloadWins) {
        this._feedAnchor = {
          feedKey: String(payloadAnchor.feedKey || ""),
          rowKey: String(payloadAnchor.rowKey || ""),
          arcid: String(payloadAnchor.arcid || ""),
          scrollY: Number(payloadAnchor.scrollY || 0),
          viewportTop: payloadAnchor.viewportTop == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.viewportTop)) ? Number(payloadAnchor.viewportTop) : null),
          rowIds: Array.isArray(payloadAnchor.rowIds) ? payloadAnchor.rowIds : [],
          // Old payloads carry no index: -1 keeps the exact-offset path.
          itemIndex: Number.isFinite(Number(payloadAnchor.itemIndex)) ? Number(payloadAnchor.itemIndex) : -1,
          inRowOffset: payloadAnchor.inRowOffset == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.inRowOffset)) ? Number(payloadAnchor.inRowOffset) : null),
          layoutKey: payloadAnchor.layoutKey != null ? String(payloadAnchor.layoutKey) : null,
          layoutOffsetTop: payloadAnchor.layoutOffsetTop == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.layoutOffsetTop)) ? Number(payloadAnchor.layoutOffsetTop) : null),
          // ZING-17: the preview-flow fields round-trip through the origin
          // payload, so a reload / Back behind an open pane keeps the current
          // browse place -- the close landing re-derives it from row math.
          previewFlow: payloadAnchor.previewFlow === true,
          previewLayoutKey: payloadAnchor.previewLayoutKey != null ? String(payloadAnchor.previewLayoutKey) : null,
          previewColumns: Number(payloadAnchor.previewColumns) > 0 ? Number(payloadAnchor.previewColumns) : null,
          previewListOffsetTop: payloadAnchor.previewListOffsetTop == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.previewListOffsetTop)) ? Number(payloadAnchor.previewListOffsetTop) : null),
          previewLandingY: payloadAnchor.previewLandingY == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.previewLandingY)) ? Number(payloadAnchor.previewLandingY) : null),
          previewBrowseY: payloadAnchor.previewBrowseY == null
            ? null
            : (Number.isFinite(Number(payloadAnchor.previewBrowseY)) ? Number(payloadAnchor.previewBrowseY) : null),
          // One-shot origin marker (review round 3, blocker #2): the browse
          // snapshot above is authoritative for THIS restore -- the landing
          // that consumes the payload clears it, so later live scrolls read
          // the live window scroll again.
          previewOriginFrozen: payloadAnchor.previewBrowseY != null,
          capturedAt: Number(payloadAnchor.at || payloadAnchor.capturedAt || Date.now()),
        };
      }
      // A legacy payload (scrollY only, no anchor): hand the offset to the
      // feed memory and let the existing restore path land it. With an anchor
      // in play the anchor owns the scroll -- a second scrollTo would fight it.
      const y = Number(payload.scrollY || 0);
      if (!this._feedAnchor && Number.isFinite(y) && y > 0 && feedKey) {
        writeFeedScroll(feedKey, y);
        // The payload claims no row identity; drop any older claim so the
        // restore classifies it as pending (still restorable), not stale.
        if (this._feedRowIdsByKey) delete this._feedRowIdsByKey[feedKey];
      }
      return reopenedPreview;
    },
    startReader(item, page = 1) {
      const src = String(item?.source || "").trim();
      if (src === "folder") return;
      const arcid = String(item?.arcid || "").trim();
      const p = Math.max(1, Math.floor(Number(page || 1)));
      if (src !== "works" || !arcid) return;
      // Hand the reader the order the user was actually looking at, so its end
      // screen can offer "next gallery" without the client having to replay the
      // feed's sort. `filteredHomeItems` is exactly what is on screen.
      try {
        useReaderQueueStore().setQueue(
          (this.filteredHomeItems || []).map((row) => ({
            arcid: row?.arcid,
            __queue_title: this.getGalleryTitle(row),
          })),
          String(this.homeTab || ""),
        );
      } catch {
        // a missing queue only costs the "next gallery" affordance
      }
      // Keep the preview route and selection in history for mobile Back.
      if (typeof window !== "undefined") {
        const currentPv = String(this.$route?.query?.pv || "").trim();
        // The origin describes where the user was BEFORE the detour: the
        // preview pane may already have re-laid the feed out, so the numbers
        // come from the locked anchor, not the live window.scrollY. Reusing an
        // existing anchor keeps the original browsing place even when the
        // reader is entered through another card.
        // ZING-17 review #2: with the pane open the origin must carry WHERE
        // THE USER IS inside it right now -- the live preview scroll is
        // snapshotted onto the anchor first, and the effective anchor (shared
        // with the close landing) turns it into the browsed card's row math.
        const liveAnchor = this._feedAnchorForCurrentFeed();
        if (liveAnchor && liveAnchor.previewFlow === true && this.showMobilePreview === true) {
          liveAnchor.previewBrowseY = this._currentScrollY();
        }
        const anchor = liveAnchor
          ? this._previewEffectiveAnchor(liveAnchor)
          : this._captureFeedAnchor(item);
        const payload = {
          tab: String(this.homeTab || "local_gallery"),
          viewMode: String(this.homeViewMode || "wide"),
          scrollY: anchor?.scrollY ?? this._currentScrollY(),
          anchor: anchor
            ? {
              feedKey: anchor.feedKey,
              rowKey: anchor.rowKey,
              arcid: anchor.arcid,
              scrollY: anchor.scrollY,
              viewportTop: anchor.viewportTop,
              rowIds: anchor.rowIds,
              // ZING-16: the virtual-window fallback fields travel with the
              // anchor, so a full reload re-derives the place too.
              itemIndex: anchor.itemIndex,
              inRowOffset: anchor.inRowOffset,
              layoutKey: anchor.layoutKey,
              layoutOffsetTop: anchor.layoutOffsetTop == null
                ? null
                : (Number.isFinite(Number(anchor.layoutOffsetTop)) ? Number(anchor.layoutOffsetTop) : null),
              // ZING-17: the preview-flow fields ride along, so a return
              // behind an open pane keeps the current browse place too.
              previewFlow: anchor.previewFlow === true,
              previewLayoutKey: anchor.previewLayoutKey == null ? null : String(anchor.previewLayoutKey),
              previewColumns: Number(anchor.previewColumns) > 0 ? Number(anchor.previewColumns) : null,
              previewListOffsetTop: anchor.previewListOffsetTop == null
                ? null
                : (Number.isFinite(Number(anchor.previewListOffsetTop)) ? Number(anchor.previewListOffsetTop) : null),
              previewLandingY: anchor.previewLandingY == null
                ? null
                : (Number.isFinite(Number(anchor.previewLandingY)) ? Number(anchor.previewLandingY) : null),
              previewBrowseY: anchor.previewBrowseY == null
                ? null
                : (Number.isFinite(Number(anchor.previewBrowseY)) ? Number(anchor.previewBrowseY) : null),
            }
            : null,
          tagExploreOpen: this.tagExploreOpen === true,
          tagExploreSeedTag: String(this.tagExploreSeedTag || ""),
          pv: currentPv,
          at: Date.now(),
        };
        try {
          window.sessionStorage.setItem("zgl_reader_origin", JSON.stringify(payload));
        } catch {
          // ignore
        }
      }
      this.$router.push({
        name: "reader",
        params: { arcid },
        query: { page: String(p), origin: "dashboard" },
      }).catch(() => null);
    },
    startReaderAtPage(payload) {
      const it = payload?.item || null;
      const page = Number(payload?.page || 1);
      if (!it) return;
      this.startReader(it, page);
    },
    onImageLoaded(item) {
      if (!item) return;
      item._is_retrying = false;
      item._retries = 0;
    },
    onImageError(item) {
      if (!item || !item.thumb_url || item._is_retrying) return;
      if (item._retries === undefined) item._retries = 0;
      if (item._retries >= 5) {
        const backup = String(item._thumb_backup || "").trim();
        const cur = String(item.thumb_url || "").trim();
        if (backup && backup !== cur) {
          item._retries = 0;
          item.thumb_url = backup;
        } else if (typeof this.showImageLoadTraceback === "function") {
          this.showImageLoadTraceback(item, cur || item._thumb_primary || "").catch(() => null);
        }
        return;
      }

      item._retries += 1;
      item._is_retrying = true;

      const retryDelayMs = Math.min(3200, 800 + (item._retries * 550));
      const primaryUrl = String(item._thumb_primary || item.thumb_url || "").trim();
      const backupUrl = String(item._thumb_backup || "").trim();
      const activeUrl = String(item.thumb_url || "").trim();
      const baseOriginal = activeUrl || primaryUrl;

      setTimeout(() => {
        let baseUrl = baseOriginal.replace(/([?&])r=\d+/g, "").replace(/[?&]$/, "");
        if (backupUrl && baseUrl === primaryUrl && item._retries >= 3) {
          baseUrl = backupUrl;
        }
        if (!baseUrl) {
          item._is_retrying = false;
          return;
        }
        const separator = baseUrl.includes("?") ? "&" : "?";
        const testUrl = `${baseUrl}${separator}r=${Date.now()}-${item._retries}`;

        const ghostImg = new Image();
        let settled = false;
        const timeoutId = setTimeout(() => {
          if (settled) return;
          settled = true;
          item._is_retrying = false;
          this.onImageError(item);
        }, 9000);
        ghostImg.onload = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          item.thumb_url = testUrl;
          item._is_retrying = false;
        };
        ghostImg.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          item._is_retrying = false;
          this.onImageError(item);
        };
        ghostImg.src = testUrl;
      }, retryDelayMs);
    },
    previewItemKey(item) {
      const src = String(item?.source || "").trim().toLowerCase();
      if (src === "works") {
        const arcid = String(item?.arcid || "").trim();
        return arcid ? `works:${arcid}` : "";
      }
      return "";
    },
    findPreviewItemByKey(key, rows = null) {
      const k = String(key || "").trim();
      if (!k) return null;
      const list = Array.isArray(rows)
        ? rows
        : (Array.isArray(this.filteredHomeItems) ? this.filteredHomeItems : []);
      return list.find((it) => this.previewItemKey(it) === k) || null;
    },
    syncMobilePreviewFromRoute() {
      if (!this.useRoutePreview) {
        this.mobilePreviewItem = null;
        this.tempMobileItem = null;
        // ZING-19: the desktop presentation keeps no route preview -- the
        // page no longer owns a pushed preview entry.
        if (String(this.$route?.name || "") === "dashboard") this._previewHistoryPushed = false;
        this.restoreLeftTabletPreviewRailMode(true);
        return;
      }
      const pv = String(this.$route?.query?.pv || "").trim();
      if (!pv) {
        this.mobilePreviewItem = null;
        this.tempMobileItem = null;
        // ZING-19: the preview entry is gone from the CURRENT route -- an
        // Android/browser Back popped it, or a close rewrite landed here.
        // The page no longer owns a pushed preview entry. A trip through the
        // reader keeps the flag: the route is not the dashboard then, and a
        // Back onto `?pv=` still re-opens the pane this page pushed for.
        if (String(this.$route?.name || "") === "dashboard") this._previewHistoryPushed = false;
        this.restoreLeftTabletPreviewRailMode(true);
        return;
      }
      const hit = this.takePendingPreviewItem(pv)
        || this.findPreviewItemByKey(pv)
        || this.findPreviewItemByKey(pv, Array.isArray(this.activeHomeState?.items) ? this.activeHomeState.items : [])
        || ((this.previewItemKey(this.tempMobileItem) === pv) ? this.tempMobileItem : null);
      if (hit) {
        this.mobilePreviewItem = hit;
        this.tempMobileItem = hit;
        this.ensureLeftTabletPreviewRailMode();
        // A deep-linked `?pv=` on a fresh mount: nobody captured an anchor for
        // this target. Capture one now -- the card's current viewport position
        // is at least a place to come back to.
        if (this._pageActive && String(this.$route?.name || "") === "dashboard") {
          const feedKey = this._feedScrollKeyFor(this.homeTab);
          const anchor = this._feedAnchor;
          if (!anchor || anchor.feedKey !== feedKey) {
            // ZING-17 (review, non-blocking #4): a deep-linked capture is a
            // preview-flow anchor too -- the close then lands through the
            // same virtual O(1) branch instead of the legacy retry window.
            this._captureFeedAnchor(hit, { preview: true });
            this._markPreviewLanding(this._feedAnchor);
          }
        }
        return;
      }
      this.mobilePreviewItem = null;
      this.restoreLeftTabletPreviewRailMode(true);
    },
    openDetailCard(item) {
      if (String(item?.source || "") === "folder") {
        this.enterLocalFolderFromItem(item).catch(() => null);
        return;
      }
      const key = this.previewItemKey(item);
      // Lock the feed's place BEFORE the pane opens: the preview re-lays the
      // feed (tablet drawer padding, the duo's two-column grid), and the
      // anchor must carry the pre-relayout offset and the card's viewport
      // position. Re-opening the same target keeps the original capture.
      this._captureFeedAnchorForPreview(item);
      this.tempMobileItem = item || null;
      this.mobilePreviewItem = item || null;
      if (!this.useRoutePreview || !key) return;
      const cur = String(this.$route?.query?.pv || "").trim();
      if (cur === key) return;
      const q = { ...(this.$route?.query || {}), pv: key };
      // ZING-19: only the FIRST open (no preview yet) pushes a history entry,
      // so one Android/browser Back pops straight past the pane. Switching
      // cards INSIDE the open pane (`A -> B -> C`) replaces that single entry
      // instead of stacking one preview record per card -- the old behaviour
      // made Back replay every preview card before reaching the feed.
      if (!cur) {
        this._previewHistoryPushed = true;
        this.$router.push({ query: q }).catch(() => null);
      } else {
        this.$router.replace({ query: q }).catch(() => null);
      }
    },
    closeMobilePreview() {
      this.mobilePreviewItem = null;
      this.tempMobileItem = null;
      const hadPv = this._teardownPreviewRoute();
      if (!hadPv) {
        // No URL change means no `showMobilePreview` flip either -- the feed
        // was never re-laid-out, so an anchor still standing can be consumed
        // right here instead of waiting for a watcher that will not fire.
        if (this._feedAnchorForCurrentFeed()) {
          this._restoreFeedAnchor(this.homeTab, { consume: true });
        }
        return;
      }
    },
    // ZING-19: the shared preview-history teardown used by `closeMobilePreview`
    // and `closeAllOverlayPanels`. The pane's local state is already cleared
    // by the caller; this rewrites the URL so the pane closes:
    //   - the entry THIS page pushed on first open is POPPED (`router.back`),
    //     leaving no "no-pv -> no-pv" duplicate and no per-card history pile;
    //   - every other entry (deep link, reload, reader-origin reopen -- none
    //     of them pushed) is REWRITTEN (`replace`), exactly as before.
    // Returns false when there was no `pv` to tear down. A `back` that does
    // not land inside the bounded window falls back to the `replace` rewrite,
    // guarded by the close sequence so a newer close owns the outcome.
    _teardownPreviewRoute() {
      const hasPv = !!String(this.$route?.query?.pv || "").trim();
      // Tear the pane down *first*, then fix the URL. The pane's lifetime is the
      // local state; the query key only mirrors it. Doing it the other way round
      // (router.back() and hope) meant the route watcher could re-resolve a `pv`
      // that was still there -- the previous gallery's card slid back in.
      this._previewCloseSeq = Number(this._previewCloseSeq || 0) + 1;
      const seq = this._previewCloseSeq;
      if (!hasPv) {
        this.restoreLeftTabletPreviewRailMode(true);
        return false;
      }
      const ownedPush = this._previewHistoryPushed === true
        && String(this.$route?.name || "") === "dashboard";
      this._previewHistoryPushed = false;
      if (ownedPush) {
        // ZING-19 review B1: vue-router 5's `back()` returns VOID (its
        // `go` queues `history.go(-1)` and answers undefined) -- chaining
        // `.catch` onto the return value threw a TypeError and skipped
        // everything after it. The pop is queued regardless of the return,
        // so the landing is watched by a one-shot `popstate` listener (the
        // router's own popstate handler runs first -- it is registered at
        // router init -- so the route is already updated when this fires),
        // with the bounded 120ms `replace` fallback covering a pop that
        // never lands (no entry below, a concurrent navigation). Exactly
        // one of the two paths finishes the cleanup; `_previewCloseSeq`
        // retires both when a newer close took over.
        const finish = () => {
          if (Number(this._previewCloseSeq || 0) !== seq) return;
          const stillPv = String(this.$route?.query?.pv || "").trim();
          if (stillPv) {
            const q2 = { ...(this.$route?.query || {}) };
            delete q2.pv;
            delete q2.detail;
            this.$router.replace({ query: q2 }).catch(() => null);
          }
          this.restoreLeftTabletPreviewRailMode(true);
        };
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("popstate", onPop);
          }
          finish();
        };
        const onPop = () => settle();
        const canWatchPop = typeof window !== "undefined" && typeof window.addEventListener === "function";
        if (canWatchPop) window.addEventListener("popstate", onPop, { once: true });
        try {
          // `?.catch?.()`: a promise-returning router (vue-router 4) is
          // drained, the void return of vue-router 5 is a no-op -- and a
          // throwing `go` still left its pop queued for the fallback.
          this.$router.back()?.catch?.(() => null);
        } catch {
          // The bounded fallback below covers a back that never lands.
        }
        if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
          window.setTimeout(settle, PREVIEW_BACK_FALLBACK_MS);
        } else if (!canWatchPop) {
          // Neither a timer nor a listener: finish synchronously (the old
          // stub-environment path).
          finish();
        }
        // A watcher without a timer: the one-shot popstate listener owns the
        // landing -- no synchronous finish to race it.
        return true;
      }
      const q = { ...(this.$route?.query || {}) };
      delete q.pv;
      delete q.detail;
      // `replace`, not `back`: going back assumes every pv change pushed a new
      // history entry, which is not true after a reload or a deep link. Replacing
      // always lands on exactly "dashboard, no preview".
      this.$router.replace({ query: q }).catch(() => null).finally(() => {
        if (Number(this._previewCloseSeq || 0) !== seq) return;
        // The replace can be a no-op when the query was already clean (a stale
        // `pv` in the resolved route, for instance); make sure the mirror is off
        // regardless -- this used to be a 320ms timer, which both raced the
        // watcher and left the pane up for a third of a second after the tap.
        const stillPv = String(this.$route?.query?.pv || "").trim();
        if (stillPv) {
          const q2 = { ...(this.$route?.query || {}) };
          delete q2.pv;
          this.$router.replace({ query: q2 }).catch(() => null);
        }
        this.restoreLeftTabletPreviewRailMode(true);
      });
      return true;
    },
    openHomeItem(item) {
      if (String(item?.source || "") === "folder") {
        this.enterLocalFolderFromItem(item).catch(() => null);
        return;
      }
      if (this.useRoutePreview) {
        this.openDetailCard(item);
        return;
      }
      this.onCoverClick(item);
    },
    isLocalScope() {
      return true;
    },
    scopeDefaultTab() {
      return "local_gallery";
    },
    isTabInScope(tab) {
      const t = String(tab || "");
      return t.startsWith("local_");
    },
    ensureScopeTab() {
      const current = String(this.homeTab || "");
      if (!this.isTabInScope(current)) {
        this.setHomeTab(this.scopeDefaultTab());
      }
    },
    isPlaceholderHomeTab() {
      return false;
    },
    placeholderHomeTitle() {
      const key = String(this.homeTab || "");
      return this.t("home.placeholder.title");
    },
  },
};
</script>

<style scoped>
/* ZING-32: the merged toolbar row. The switch slot and the action slot share
   ONE line, space-between; the action slot's margin-left:auto keeps it
   hugging the right edge on tabs that render no switch slot (favorites /
   history), so no blank row is left behind. `wrap` is only the last-resort
   fallback the plan allows: a phone-portrait row physically cannot carry both
   labelled switches and the action group on ONE line, so the action group
   drops to a right-aligned second line instead of the switch labels being
   hidden. The row is also a size container: the label-drop below keys off the
   row's OWN width, which is what makes duo half-panels and phone portrait
   behave alike instead of trusting the device type. */
.home-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
  container-type: inline-size;
}

.home-switch-slot {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  min-width: 0;
}

.home-action-slot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  flex-shrink: 0;
}

/* The four toolbar actions (sort / filter / view settings / upload) share ONE
   geometry contract -- same height, 8px small-radius rectangle and an 18px
   primary glyph -- so the row reads as a single control family (the ZING-31
   button audit). The view-settings chevron is an accessory glyph and keeps
   its smaller size; the chevron's rotation transition is untouched. */
.home-tool-btn {
  /* ONE size variable carries the shared geometry: 40px everywhere, 44px
     inside the duo grid (AB round 1), so the icon-only upload key stays a
     true square on every surface instead of 40x44. */
  --home-tool-btn-size: 40px;
  height: var(--home-tool-btn-size);
  border-radius: 8px;
  flex: 0 0 auto;
}

.home-tool-btn :deep(.v-icon) {
  font-size: 18px;
  width: 18px;
  height: 18px;
}

.home-tool-btn :deep(.v-icon.home-display-btn-chevron) {
  font-size: 14px;
  width: 14px;
  height: 14px;
}

/* The upload glyph + label share ONE centring face (AB round 1): with the
   label hidden the face holds a single child and auto-centres it, which is
   what keeps the icon dead-centre in the icon-only square. */
.home-upload-btn-face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

/* Narrow surface (phone portrait, DUO HALF-PANEL, narrow desktop window): the
   upload button keeps only its icon to save space; the localized title /
   aria-label stay on the button so hover and assistive tech still read the
   action, and the square geometry matches the icon-only sort / filter keys.
   The threshold is the row's own width: a duo right half (~496px) can no
   longer carry switch labels AND the upload label on one line, so it joins
   the icon-only tier instead of wrapping or overflowing. */
@container (max-width: 520px) {
  .home-upload-label {
    display: none;
  }

  .home-upload-btn {
    padding: 0 !important;
    width: var(--home-tool-btn-size);
    /* Vuetify's 64px button floor would keep the icon-only key wide. */
    min-width: 0;
    justify-content: center;
  }
}

/* Even narrower (phone-portrait rows measure ~310px): the switch labels STAY
   visible -- the brief never authorised hiding them -- and only tighten, so
   both labelled switches still sit side by side on ONE switch row; the row's
   `wrap` then drops the action group below as the last-resort fallback. */
@container (max-width: 400px) {
  .home-switch-slot {
    gap: 4px 10px;
  }

  .home-switch-slot :deep(.v-label) {
    font-size: 0.8125rem;
    padding-inline-start: 4px;
    white-space: nowrap;
  }
}

.mobile-action-row {
  display: flex;
  margin-left: auto;
  gap: 8px;
}

.mobile-action-btn {
  flex: 0 0 auto;
}

.home-search-input {
  flex-basis: 240px;
  min-width: min(100%, 240px);
}

.list-rating-row {
  margin-top: 0;
  margin-bottom: 4px;
  transform: translateY(-2px);
}

.home-filter-categories {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.home-filter-categories .category-btn {
  flex: 0 1 auto;
  min-width: 0;
  min-height: 32px;
  max-width: 100%;
  padding-inline: 10px !important;
}

.home-items-zone {
  min-height: 42vh;
  touch-action: pan-y pinch-zoom;
}

/* ZING-23 AB arbitration (B1): Vuetify 4 puts
   `opacity: var(--v-medium-emphasis-opacity)` on `.v-list-item-subtitle`, and
   an ancestor opacity multiplies down the tree with no per-child override --
   so the coloured category capsule (and the progress / rating badges riding
   beside it in the #subtitle slot) washed out to 0.6 (light) / 0.7 (dark and
   OLED), while the metadata div that ALREADY carries `text-medium-emphasis`
   was dimmed twice. Reset it to 1 inside the gallery zone only: the badges
   recover their true 1.0 effective opacity and the metadata row keeps exactly
   one medium-emphasis pass through its own class. Zero new DOM nodes; the
   sidebar / settings lists keep Vuetify's default untouched. */
.home-items-zone :deep(.v-list-item-subtitle) {
  opacity: 1;
}

/* ZING-23 AB arbitration (B2): the cover capsule and the progress capsule
   render 20px tall while a plain caption line is 16px, so pill-less rows came
   out 4px shorter than pill rows -- and the virtual window's measured row
   stride then crossed the 0.5px cache threshold every time the viewport's
   first row switched between the two. Lock the metadata row at the capsule
   height on BOTH branches: every row shares one height whether or not it
   carries pills, and an in-place category edit that clears a badge cannot
   collapse the row either. */
.list-meta-row {
  min-height: 20px;
}

/* ZING-16 review: inside the virtual window every mounted card (<=64, all
   near the viewport) must lay out at its REAL height -- `content-visibility`'s
   skip made never-painted rows answer `contain-intrinsic-size`, and the
   placeholder fed straight back into the measured cache (+2px per round,
   and a 301px default inflating a 222px compact row's total height by 33%).
   The skip's benefit lives where the list is long: the paged branch keeps
   FeedCard's own `content-visibility: auto` rule untouched. */
.feed-virtual-window :deep(.home-card) {
  content-visibility: visible;
}

/* ZING-15: the `.home-card` selection/callout/press guards and the
   content-visibility rule moved to FeedCard.vue together with the card
   markup -- a scoped rule only reaches elements carrying the component's own
   scope id, so they must live in the component that owns the card subtree. */

.longpress-picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2790;
  background: rgba(18, 22, 30, 0.36);
  pointer-events: auto;
}

.longpress-picker-host {
  position: fixed;
  left: 0;
  right: 0;
  top: 0;
  z-index: 2800;
  display: flex;
  justify-content: center;
  pointer-events: auto;
  /* The scrub is a horizontal drag. `none` keeps the browser from claiming that
     axis (which it would answer with `touchcancel`), and the handlers already
     call preventDefault, so nothing here needs the passive default. */
  touch-action: none;
  -webkit-touch-callout: none;
  user-select: none;
}

.longpress-picker-card {
  width: auto;
  max-width: 92vw;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.16);
  background: rgba(var(--v-theme-surface), 0.96);
  border-radius: 14px;
  padding: 10px 8px 8px;
  box-sizing: border-box;
}

.longpress-picker-track {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 5px;
  align-items: end;
  padding: 0;
}

.longpress-picker-item {
  width: 100%;
  min-width: 0;
  transform: scale(0.9);
  transition: transform 0.16s ease, opacity 0.16s ease;
  opacity: 0.92;
}

.longpress-picker-item.active {
  transform: scale(1);
  opacity: 1;
}

.longpress-picker-item.inactive {
  opacity: 0.84;
}

.longpress-picker-thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.2);
}

.longpress-picker-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  -webkit-touch-callout: none;
  user-select: none;
  -webkit-user-drag: none;
  pointer-events: none;
}

.longpress-picker-thumb-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(var(--v-theme-on-surface), 0.56);
  background: rgba(var(--v-theme-surface-variant), 0.4);
}

.longpress-picker-mask {
  position: absolute;
  inset: 0;
  background: rgba(25, 30, 40, 0.42);
}

.longpress-picker-title {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.25;
  color: rgba(var(--v-theme-on-surface), 0.9);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dashboard-page-shell {
  --tablet-preview-pane-width: min(460px, 92vw);
  overflow-x: clip;
}

@media (min-width: 768px) {
  .dashboard-page-shell {
    --tablet-preview-pane-width: 440px;
  }

  .dashboard-page-shell.tablet-preview-open-right {
    padding-right: var(--tablet-preview-pane-width);
  }

  /* The drawer docks against the rail, so the grid only has to give up the pane
     itself. Without this the left drawer floats over the first column of cards
     while the right one pushes them aside -- same feature, two different feels. */
  .dashboard-page-shell.tablet-preview-open-left {
    padding-left: var(--tablet-preview-pane-width);
  }
}

.mobile-preview-fullscreen {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: 100%;
  min-width: 0;
  z-index: 2500;
  /* ZING-17: fully opaque -- the old 0.98 alpha blended the page underneath
     into the pane's first frame, which on OLED read as a black flash behind
     the card. The transform promotes the pane to its own compositing layer so
     the transition paints without repainting the feed underneath it. */
  background: rgb(var(--v-theme-background));
  display: flex;
  flex-direction: column;
  transform: translateZ(0);
  backface-visibility: hidden;
  will-change: transform;
  isolation: isolate;
}

.mobile-preview-fullscreen.tablet-preview-drawer {
  left: auto;
  right: 0;
  width: var(--tablet-preview-pane-width);
  border-left: 1px solid rgba(var(--v-theme-on-surface), 0.12);
  box-shadow: -12px 0 32px rgba(0, 0, 0, 0.55);
  background: rgb(var(--v-theme-surface));
  transform: translateZ(0);
  backface-visibility: hidden;
  will-change: transform, opacity;
  contain: layout paint;
}

.mobile-preview-fullscreen.tablet-preview-drawer.drawer-left {
  /* ZING-47 AB round 3: the plain tablet left drawer follows the sidebar's
     ACTUAL occupied width (`--v-layout-left`: 0 for the temporary overlay,
     56px for the rail, the drawer width when permanent). The old fixed 56px
     rail origin left the gallery's first column and the quick-action stack's
     left edge underneath the pane whenever the sidebar occupied nothing
     (768/820/1101px). The duo-specific override below stays byte-identical. */
  left: var(--v-layout-left, 0px);
  right: auto;
  border-left: 0;
  border-right: 1px solid rgba(var(--v-theme-on-surface), 0.12);
  box-shadow: 12px 0 32px rgba(0, 0, 0, 0.55);
  z-index: 1004;
}

/* ZING-17: OLED pure black -- every pane surface is truly opaque #000000, so
   the first frame shows no 2% seam of the layer underneath. The whole
   descendant selector lives inside :global(...) (the scoped compiler drops
   everything outside the parens). */
:global(html.zgl-theme-oled .mobile-preview-fullscreen) {
  background: #000000;
}

:global(html.zgl-theme-oled .mobile-preview-fullscreen.tablet-preview-drawer) {
  background: #000000;
}

:global(html.zgl-theme-oled .mobile-preview-fullscreen .mobile-preview-toolbar) {
  background: #000000;
}

:global(html.zgl-theme-oled .mobile-preview-fullscreen .mobile-preview-body) {
  background: #000000;
}

.mobile-preview-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: rgb(var(--v-theme-surface));
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

/* ZING-21: left-handed mirror -- `row-reverse` swaps the two children under
   the existing `space-between`, moving the [←][⌂] group to the right edge
   (the side the phone sheet's mirrored action row docks at) and the caption
   to the left. The background, the border and the buttons' a11y are
   untouched; right-handed keeps the rule-free historic arrangement. */
.mobile-preview-toolbar.mobile-preview-toolbar-mirror {
  flex-direction: row-reverse;
}

.mobile-preview-body {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  display: flex;
  flex-direction: column;
  background: rgb(var(--v-theme-background));
}

.mobile-preview-body > .v-card {
  flex: 1;
  overflow-y: auto;
}

.mobile-preview-body :deep(.preview-card) {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  max-height: none;
  height: 100%;
  border-radius: 0;
}

.mobile-preview-fullscreen.tablet-preview-drawer .mobile-preview-body :deep(.preview-card) {
  width: 100%;
}

.cookie-empty-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.desktop-hover-ghost {
  position: fixed;
  z-index: 2500;
  pointer-events: auto;
  animation: fade-in 0.2s ease-out forwards;
}

.preview-slide-up-enter-active,
.preview-slide-up-leave-active {
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease;
}

/* ZING-17: the ENTER starts AT the docked position, fully opaque -- an
   opacity:0 / off-screen first frame was the OLED black flash the zero-black
   open removes: the first frame already paints cover, title, buttons and
   tags. The leave keeps the short exit slide. */
.preview-slide-up-enter-from {
  transform: translateY(8px);
  opacity: 1;
}

.preview-slide-up-leave-to {
  transform: translateY(24px);
  opacity: 0;
}

.preview-slide-side-enter-active,
.preview-slide-side-leave-active {
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
}

/* Same contract for the drawers: the first frame sits docked (an <=8px
   settle instead of a full off-screen slide-in) and opaque; the leave keeps
   the full exit slide. */
.preview-slide-side-enter-from.mobile-preview-fullscreen.tablet-preview-drawer.drawer-right {
  transform: translate3d(8px, 0, 0);
  opacity: 1;
}

.preview-slide-side-leave-to.mobile-preview-fullscreen.tablet-preview-drawer.drawer-right {
  transform: translate3d(100%, 0, 0);
  opacity: 0.96;
}

.preview-slide-side-enter-from.mobile-preview-fullscreen.tablet-preview-drawer.drawer-left {
  transform: translate3d(-8px, 0, 0);
  opacity: 1;
}

.preview-slide-side-leave-to.mobile-preview-fullscreen.tablet-preview-drawer.drawer-left {
  transform: translate3d(-100%, 0, 0);
  opacity: 0.96;
}

@keyframes fade-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* Dual-screen header: the controls form one band across the hinge instead of
   crowding into the left panel and leaving the right one empty.

   Five tracks -- two per panel plus the hinge between -- so the groups land
   in a 2 x 2 arrangement: the search field above two equal-width action
   buttons on the left, the merged toolbar row (switches + view settings +
   upload) on the right. The hinge track is what keeps the two halves
   visually separate without any spacer element.

   `.home-search-row` uses `display: contents`, which is the whole trick: sort
   and filter live inside that row for the single-panel layout, and dissolving
   the wrapper lets them become grid items here without duplicating the markup. */
.duo-header {
  display: grid;
  grid-template-columns: 1fr 1fr var(--duo-hinge, 27px) 1fr 1fr;
  grid-template-rows: auto auto;
  gap: 8px;
  align-items: center;
}

/* Both wrappers have to dissolve. `.mb-3` is the one that is easy to miss: the
   search row sits inside it, so without this the whole group is a single grid
   item in track 1 and the buttons stack inside it -- measured on the device as
   `mb-3: 241x128`, one track wide.

   `!important` because the inner element also carries Vuetify's `d-flex`, which
   is itself `display: flex !important`. */
.duo-header > .mb-3,
.duo-header .home-search-row {
  display: contents !important;
}

/* ZING-48: the mobile branch's action row dissolves the same way, so the sort
   and filter buttons carry their duo grid placement into the 900-959px window
   (the audit measured them ON the seam there: the row's `margin-left: auto`
   pushed them to the right edge, which under a band IS the seam). */
.duo-header .mobile-action-row {
  display: contents !important;
}

.duo-header .home-search-input {
  grid-column: 1 / 3;
  grid-row: 1;
}

/* Two equal buttons rather than two icons: the row they sit on is otherwise
   empty once the hinge has taken its share. The 44px height lives on the
   shared tool-button contract so sort / filter / view settings / upload grow
   together inside the duo grid instead of drifting apart -- and the icon-only
   upload key follows the SAME variable, staying 44x44 square (AB round 1). */
.duo-header .home-sort-btn,
.duo-header .home-filter-btn {
  width: 100% !important;
  grid-row: 2;
}

.duo-header .home-tool-btn {
  --home-tool-btn-size: 44px;
}

.duo-header .home-sort-btn {
  grid-column: 1;
}

.duo-header .home-filter-btn {
  grid-column: 2;
}

.duo-header .home-filter-wide {
  grid-column: 1 / 3;
}

/* ZING-32: the merged switch + action row is ONE grid item in the right
   half -- it keeps its space-between split inside its own tracks, never
   crossing the hinge and never wrapping onto a second line. */
.duo-header .home-toolbar-row {
  grid-column: 4 / 6;
  grid-row: 2;
  margin-top: 0 !important;
}

/* "Load more" is centred in the content width, which is the whole viewport, so
   on a dual screen it lands in the middle of the hinge. Keeping it on the left
   panel puts it under the cards it appends to. */
.duo-left-band {
  max-width: calc(var(--duo-left-width, 100%) - 48px);
}

/* The detail drawer already sits on the right edge; on a dual screen it is sized
   to the right panel exactly, so it fills the second screen instead of leaving
   a strip of feed visible beside it. */
.duo-detail-right {
  --tablet-preview-pane-width: var(--duo-right-width, 50%);
}

/* ZING-47: a dual pane below the tablet breakpoint (a manual dual-pane choice
   in a 700-767px window) still docks the pane to its panel, so the shell gives
   up that panel at EVERY width -- the >=768px media query above only covers the
   tablet drawer. Inside :global(...) because the scoped compiler drops
   selectors outside the parens. */
:global(html.duo-active .dashboard-page-shell.tablet-preview-open-right) {
  padding-right: var(--duo-right-width, 50%);
}

/* ZING-21 (AB arbitration round 1): the LEFT-handed duo split. Under
   `html.duo-active` the sidebar is a temporary overlay -- there is NO 56px
   permanent rail -- so the tablet `.drawer-left` offset (`left: 56px`) plus
   the duo width pushed the pane across the physical hinge and swallowed the
   mirrored `[⌂]` button. Dock the pane to the left screen edge exactly and
   size it to the left panel (0..537 on a symmetric duo, hinge at 537..564).
   The existing `.drawer-left` / `.duo-detail-right` rules stay untouched: the
   plain tablet drawer and the right-handed duo keep their geometry. */
.mobile-preview-fullscreen.tablet-preview-drawer.drawer-left.duo-detail-right {
  left: 0;
  --tablet-preview-pane-width: var(--duo-left-width, 50%);
}

/* The left-handed duo shell gives up the WHOLE left screen plus the hinge
   (`--duo-left-width + --duo-hinge`), not the tablet pane width (440px): with
   the container's own 24px inset the right screen's content then lands 24px
   clear of the hinge and of the right edge -- pixel-symmetric with the
   right-handed mode. The whole descendant selector lives inside :global(...)
   because the scoped compiler drops everything outside the parens. */
:global(html.duo-active .dashboard-page-shell.tablet-preview-open-left) {
  padding-left: calc(var(--duo-left-width, 50%) + var(--duo-hinge, 27px));
}

/* And in left-handed duo the feed row / load-more band live on the RIGHT
   screen, so they narrow to the right panel instead of the left one. */
:global(html.duo-active .dashboard-page-shell.tablet-preview-open-left .duo-feed-left),
:global(html.duo-active .dashboard-page-shell.tablet-preview-open-left .duo-left-band) {
  max-width: calc(var(--duo-right-width, 100%) - 48px);
}

/* ZING-24: the gallery grid container. `feedGridStyle()` carries the track
   count and the resolved gap as inline styles (the duo keeps its own
   five-track geometry); these class rules are the structural base -- display,
   sizing and stretch -- plus the cell guard that keeps a long title or a
   history subtitle from forcing a cell wider than its track (grid items
   default to `min-width: auto`, the very bug the old flex row had). */
.feed-grid {
  display: grid;
  width: 100%;
  box-sizing: border-box;
  align-items: stretch;
  justify-items: stretch;
}

.feed-grid > .feed-grid-cell {
  min-width: 0;
  max-width: none;
}

/* ZING-24 dense cards: high column counts on narrow screens (estimated card
   width < 200px, see `feedGridDense`) tighten the text metrics, padding and
   badges so titles, ratings and capsules stop overflowing their cards. The
   cover box turns aspect-driven here (capped both ways) instead of the fixed
   190/220px -- a 68px-wide card must not carry a 190px-tall letterbox. Auto
   mode never crosses the threshold, so the default look is untouched. */
.feed-grid-dense :deep(.home-card .pa-2) {
  padding: 4px 6px;
}
.feed-grid-dense :deep(.home-card .cover-link-title) {
  font-size: 0.74rem;
}
.feed-grid-dense :deep(.home-card .text-caption) {
  font-size: 0.66rem;
}
.feed-grid-dense :deep(.home-card .cover-ph) {
  height: auto;
  aspect-ratio: 4 / 5;
  min-height: 96px;
  max-height: 240px;
}
.feed-grid-dense :deep(.home-card .cat-badge) {
  right: 4px;
}
/* ZING-30: the dense tier no longer RESIZES the capsules -- font size,
   padding and ring dimensions come from the app.css base rules alone, so
   switching density presets or column counts keeps the progress ring, the
   percentage and the category badge at one visual size. What dense keeps
   here is position only: the tighter insets, and on narrow NON-compact
   cards the category capsule steps ABOVE the progress capsule instead of
   sharing its bottom line -- the two stagger vertically, never overlap,
   never leave the cover, and 100% stays fully visible. The cover box and
   the grid row height do not move. */
.feed-grid-dense :deep(.home-card:not(.compact) .cat-badge) {
  bottom: 30px;
  /* ZING-30 review AB: symmetric 4px insets (the dense rule already
     pins right: 4px) -- 4px more usable width than the 12px cap, so
     short names keep their full right rounded corner and long ones a
     full ellipsis on phone 4-5 column cards. */
  max-width: calc(100% - 8px);
}
.feed-grid-dense :deep(.home-card.compact .cat-badge) {
  top: 4px;
  bottom: auto;
  /* Same symmetric caps as the non-compact dense rule (the base
     app.css compact rule reserves 12px for a progress capsule that
     never rides the compact top lane). */
  max-width: calc(100% - 8px);
}
.feed-grid-dense :deep(.home-card .progress-badge-anchor) {
  left: 4px;
  bottom: 4px;
}
.feed-grid-dense :deep(.home-card.compact .progress-badge-anchor) {
  bottom: 26px;
}
/* ZING-30 review AB: on the ultra-narrow tier (phone custom 5 columns /
   12px, inner box 56.8px) the fixed-size 100% capsule (54.58px) plus the
   4px dense inset overshot the card by ~0.8px. A 2px inset keeps the
   capsule whole without touching any type size, padding or ring
   dimension. Pure position, like every other dense rule here. */
.feed-grid-ultra :deep(.home-card .progress-badge-anchor) {
  left: 2px;
}
.feed-grid-dense :deep(.home-card.compact .cover-title-overlay) {
  font-size: 0.68rem;
  padding: 4px 6px;
}

/* ZING-24 review AB #1: the rating badge was the one dense rule the phone
   4-5 column cards still overflowed -- five 15px glyphs at the 12px pitch
   plus the numeric label measure 87px against a ~51px inner box, so the
   fifth star got waist-cut and the score vanished entirely. Dense shrinks
   the glyph pitch and the score type; the ULTRA tier (cards under 100px)
   shows ONE star plus the compact score -- ~28px total, inside even a 65px
   card. The non-dense 15px / -3px geometry and the CardRatingBadge DOM
   budget (root + five aria-hidden glyphs, score as a pseudo-element) stay
   untouched, and nothing hides the overflow: the badge simply fits. */
.feed-grid-dense :deep(.home-card .card-rating-badge) {
  gap: 0;
}
.feed-grid-dense :deep(.home-card .rating-star) {
  font-size: 10px;
  line-height: 10px;
  margin-right: -2px;
}
.feed-grid-dense :deep(.home-card .rating-star:first-child) {
  margin-left: -1px;
}
.feed-grid-dense :deep(.home-card .rating-star--half::after) {
  font-size: 10px;
  line-height: 10px;
}
.feed-grid-dense :deep(.home-card .card-rating-badge)::after {
  margin-left: 2px;
  font-size: 9px;
  line-height: 1;
}
.feed-grid-ultra :deep(.home-card .rating-star:nth-child(n + 2)) {
  display: none;
}
.feed-grid-ultra :deep(.home-card .card-rating-badge)::after {
  margin-left: 1px;
}

/* ZING-28: the merged display-settings entry and panel. The entry shares the
   row with the ZING-32 primary upload action and steps back tonally (grid
   glyph + chevron, as in the mockup); the
   panel is a narrow card -- three view-mode selection cards on top, equal-
   width rounded density segments below, columns / gap ONLY behind "custom",
   and the resolved column / gap readout at the bottom. Selected options carry
   the theme primary as a tinted background + primary text (the mockup's green
   states); unselected stay muted. Narrow screens clamp to 92vw so nothing
   overflows. */
.home-display-btn-face {
  display: flex;
  align-items: center;
  gap: 3px;
}

.home-display-btn-chevron {
  transition: transform 0.15s ease;
}

.home-display-btn-open .home-display-btn-chevron {
  transform: rotate(180deg);
}

.feed-display-menu {
  width: min(92vw, 420px);
  /* ZING-48: the teleported content wrapper carries the screen cap under a
     band; without this the card would overflow its own capped wrapper. */
  max-width: 100%;
}

.feed-display-title {
  margin-bottom: 10px;
}

.feed-display-label {
  margin-bottom: 6px;
  color: rgba(var(--v-theme-on-surface), 0.72);
}

.feed-display-custom .feed-display-label {
  margin-top: 10px;
}

.feed-display-view-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.feed-display-view-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 10px 6px 8px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.16);
  border-radius: 10px;
  background: rgba(var(--v-theme-on-surface), 0.05);
  color: rgba(var(--v-theme-on-surface), 0.75);
  cursor: pointer;
  font: inherit;
}

.feed-display-view-card:hover {
  background: rgba(var(--v-theme-on-surface), 0.1);
}

.feed-display-view-card.is-selected {
  background: rgba(var(--v-theme-primary), 0.16);
  border-color: rgba(var(--v-theme-primary), 0.5);
  color: rgb(var(--v-theme-primary));
}

.feed-display-view-thumb {
  width: 46px;
  height: 33px;
}

.feed-display-view-label {
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
}

.feed-display-view-card:focus-visible,
.feed-display-seg:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}

.feed-display-divider {
  margin: 12px 0;
}

.feed-display-seg-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
}

.feed-display-seg-row-six {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

.feed-display-seg {
  min-width: 0;
  padding: 6px 2px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.16);
  border-radius: 8px;
  background: rgba(var(--v-theme-on-surface), 0.05);
  color: rgba(var(--v-theme-on-surface), 0.78);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.feed-display-seg:hover {
  background: rgba(var(--v-theme-on-surface), 0.1);
}

.feed-display-seg.is-selected {
  background: rgba(var(--v-theme-primary), 0.18);
  border-color: rgba(var(--v-theme-primary), 0.5);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.feed-display-readout {
  margin-top: 10px;
}

/* Dual-screen feed grid: tracks, hinge slot and gaps come from
   `duoFeedGridStyle()` as inline styles, which take the container over
   entirely -- no dependence on Vuetify 4's `--v-col-gap-x/y`, so a density
   or gap change cannot break the four-across arithmetic again. These class
   rules are the structural fallback (display/gap); they carry no geometry of
   their own. Unlayered scoped CSS beats Vuetify's
   `@layer vuetify-components` `.v-row { display: flex }`. */
.duo-feed-grid {
  display: grid;
  width: 100%;
  box-sizing: border-box;
  align-items: stretch;
  justify-items: stretch;
  column-gap: 12px;
  row-gap: 12px;
}

/* The inline per-cell `min-width: 0` / `max-width: none` (and this rule as
   backup) keep a long title or history subtitle from forcing a cell past its
   track -- the old `.v-col` flex-remnant bug, now on the grid cells. */
.duo-feed-grid > :deep(.feed-grid-cell) {
  min-width: 0;
  max-width: none;
}

/* With the detail open the feed narrows to the left panel and reads two
   across -- two explicit columns from `duoFeedGridStyle({ preview: true })`,
   not the old flex basis that overflowed by one gap and collapsed to one. */
.duo-feed-left {
  max-width: calc(var(--duo-left-width, 100%) - 48px);
}

</style>
