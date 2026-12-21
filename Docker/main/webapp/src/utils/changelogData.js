/**
 * ZING-33: the structured, user-facing changelog rendered by ChangelogDialog.
 *
 * The Docker build context is `Docker/main`, so the repo-root `CHANGELOG.md`
 * (the developer-facing record, kept in sync by `scripts/bump_version.py`) is
 * NOT part of the image and cannot be read at runtime. This module is the
 * dialog's data source, kept inside `Docker/main/webapp/src/` so `docker
 * build` and `npm run build` ship exactly the same digest -- no raw commit
 * logs piled up, but grouped zh/en highlights a user can actually read.
 *
 * `CHANGELOG_RELEASES[0]` is ALWAYS the version the running app reports
 * (`package.json` / `public/version.json`): `test_changelog_upgrade.mjs`
 * pins that against both files and against the CHANGELOG's release date, so
 * a bump that forgets the digest fails the suite instead of shipping a
 * dialog that announces a stale version.
 */

/** Group order + the i18n key stem each group renders under. */
export const CHANGELOG_GROUP_KEYS = ["features", "improvements", "fixes"];

export const CHANGELOG_RELEASES = [
  {
    version: "1.3.0-beta",
    releasedAt: "2026-12-20",
    groups: {
      features: [
        {
          zh: "API Key 无状态访问，OpenAPI 文档按稳定面 / 管理面分组",
          en: "API-key stateless access, with the OpenAPI docs split into stable and management surfaces",
        },
        {
          zh: "OPDS 目录（/opds），支持 Tachiyomi / Mihon 等阅读端",
          en: "OPDS catalog under /opds for Tachiyomi / Mihon and other readers",
        },
        {
          zh: "本地上传对话框：拖拽压缩包、整个目录或散图一键导入",
          en: "One local upload dialog: drag archives, whole folders or loose images",
        },
        {
          zh: "预览卡就地编辑：标题、分类与命名空间标签",
          en: "In-place preview-card editing: title, category and namespaced tags",
        },
        {
          zh: "画廊网格密度 / 列数 / 间距可自定义并持久化",
          en: "Persisted gallery grid density, column count and gap",
        },
        {
          zh: "版本升级更新日志弹窗，设置页「更新日志」按钮可随时重看",
          en: "An upgrade changelog dialog, plus a Changelog button in settings to reopen it any time",
        },
      ],
      improvements: [
        {
          zh: "顶栏语言入口改为单色地球图标，主界面按钮统一 8px 圆角矩形规范",
          en: "The top-bar language entry becomes a monochrome globe; main-UI buttons share the 8px rectangle spec",
        },
        {
          zh: "画廊工具栏合并为单行并新增显式上传入口",
          en: "The gallery toolbar folds into one line with an explicit upload action",
        },
        {
          zh: "预览卡操作行随左右手习惯自动镜像",
          en: "The preview action row mirrors automatically for left-handed use",
        },
        {
          zh: "通用设置交互区与画廊网格密度改为紧凑可视化图示卡片，本地库视图弹层同步袖珍化",
          en: "General settings interaction and gallery grid density become compact visual option cards, with a pocket popover row",
        },
        {
          zh: "外观设置可视化：主题模式迷你窗口卡 + Tachiyomi 风格配色方案卡与自定义调色弹窗，新增紫气薰衣 / 玫瑰流金 / 丹霞绯红三套预设",
          en: "Visual appearance settings: theme-mode mini-window cards, Tachiyomi-style palette cards with a custom-color dialog, plus three new named palettes",
        },
        {
          zh: "阅读器设置核心选项可视化卡片，5 项轮盘控件收纳为「缩略图轮盘设置」空阅读器实时调校入口",
          en: "Visual cards for the core reader settings; the five wheel controls fold into an empty-reader wheel tuning entry",
        },
        {
          zh: "图示选择器视觉收尾：紧凑靠左卡片、五态交互规范与统一画布/描边/圆角",
          en: "Visual finish for the option cards: compact left-aligned rows, five interaction states, one canvas / stroke / radius ladder",
        },
        {
          zh: "移除「交互 → UI 模板」卡片下方的多余说明文字",
          en: "The redundant hint line under the UI-template picker is removed",
        },
        {
          zh: "OPDS 接入文案精简：保留服务说明、地址与开关，移除第三方客户端教程细节",
          en: "Simplified OPDS access copy: the service description, address and switch stay; client tutorials are removed",
        },
      ],
      fixes: [
        {
          zh: "桌面模式惯用手修正：悬浮预览固定标准布局，手机 / 平板仍随惯用手偏好",
          en: "Desktop-mode handedness fix: the hover preview keeps the standard layout while phone / tablet still follow the preference",
        },
        {
          zh: "自定义调色弹窗改草稿态：选三色 → 点「应用」才生效，取消 / Esc / 遮罩丢弃草稿",
          en: "Custom palette dialog edits a draft: pick three colours, Apply commits, Cancel discards",
        },
        {
          zh: "API Key 哈希加盐，参数化自助路径不再 403",
          en: "Key hashes carry an installation salt; parameterised self-service paths no longer 403",
        },
        {
          zh: "预览卡 / 阅读器返回落点精确，列表滚动与锚点不再重置",
          en: "Preview and reader returns land exactly; feed scroll and anchors no longer reset",
        },
        {
          zh: "OPDS 分页、IRI 编码与阅读器缓存修复",
          en: "OPDS pagination / IRI encoding and reader cache fixes",
        },
        {
          zh: "手机预览卡操作行惯用手方向对齐平板：右手停靠右侧，左手左侧对齐",
          en: "Phone preview-card action row follows the tablet handedness rule: right-handed docks right, left-handed stays left-aligned",
        },
      ],
    },
  },
  {
    version: "1.2.6",
    releasedAt: "2026-12-19",
    groups: {
      features: [
        {
          zh: "封面缩略图与阅读器图片强缓存，虚拟列表长库流畅浏览",
          en: "Strong-cached covers and reader images; virtual lists browse large libraries smoothly",
        },
      ],
      improvements: [
        {
          zh: "阅读器增量预载与差分缩略图预载，长列表性能大幅提升",
          en: "Differential reader preloading and thumbnails: much faster long lists",
        },
      ],
      fixes: [
        {
          zh: "扫描标记 missing 的画廊可恢复；配置自动保存的 DSN 转义修复",
          en: "Missing galleries recover after scans; DSN escaping fixed in config autosave",
        },
      ],
    },
  },
  {
    version: "1.2.5",
    releasedAt: "2026-12-17",
    groups: {
      features: [
        {
          zh: "封面缩略图与页面图携带缓存头，重复访问零传输",
          en: "Covers and page images carry cache headers; repeat visits transfer nothing",
        },
      ],
      improvements: [
        {
          zh: "阅读器图片 URL 跨会话稳定，浏览器强缓存命中更高",
          en: "Stable reader image URLs across sessions for better cache hits",
        },
      ],
      fixes: [
        {
          zh: "双屏仪表盘网格对齐与预览返回落点修复",
          en: "Duo dashboard grid alignment and preview return landing fixed",
        },
      ],
    },
  },
];
