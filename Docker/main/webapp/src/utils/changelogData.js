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
    version: "1.3.1-beta",
    releasedAt: "2027-01-01",
    groups: {
      improvements: [
        {
          zh: "Python 运行时与测试依赖全量升级：fastapi 0.170.9、uvicorn 0.58.0、psycopg 3.3.11 / psycopg-pool 3.3.4、apscheduler 3.11.4、scikit-learn 1.10.0、numpy 2.6.0、python-multipart 0.0.37、cryptography 51.0.1（主版本，密钥加解密路径已复验）及 httpx2 2.18.4",
          en: "Full Python runtime and test dependency refresh: fastapi 0.170.9, uvicorn 0.58.0, psycopg 3.3.11 / psycopg-pool 3.3.4, apscheduler 3.11.4, scikit-learn 1.10.0, numpy 2.6.0, python-multipart 0.0.37, cryptography 51.0.1 (major, secret-encryption path re-verified) and httpx2 2.18.4",
        },
        {
          zh: "WebUI 依赖全量升级：vue 3.5.49、vue-router 5.7.7、vuetify 4.4.3、pinia 4.1.1、axios 1.23.0、plotly.js-dist-min 4.4.0、vite 8.4.6 与 @vitejs/plugin-vue 6.1.2；vite 8 改用 rolldown 构建，esbuild 安装脚本批准随其退出依赖树一并退役",
          en: "Full WebUI dependency refresh: vue 3.5.49, vue-router 5.7.7, vuetify 4.4.3, pinia 4.1.1, axios 1.23.0, plotly.js-dist-min 4.4.0, vite 8.4.6 and @vitejs/plugin-vue 6.1.2; vite 8 bundles with rolldown, retiring the esbuild install-script approval along with esbuild leaving the tree",
        },
        {
          zh: "Dependabot 治理：github-actions / npm / pip 三组配置显式指定 target-branch 为 agent-dev，修复 -beta 版本线下 Dependabot PR 因指向滞后 main 分支而批量红灯的问题；10 条历史 dependabot/* PR 与分支由本次全量升级覆盖收口",
          en: "Dependabot governance: github-actions / npm / pip ecosystems now explicitly target agent-dev, fixing the batch-red Dependabot PRs caused by aiming at the lagging main branch on the -beta line; the ten stale dependabot/* PRs and branches are superseded by this refresh",
        },
      ],
    },
  },
  {
    version: "1.3.0",
    releasedAt: "2027-01-01",
    groups: {
      features: [
        {
          zh: "通用双面板布局：新增「双面板」UI 模板，自动识别展开折叠屏并按真实左右屏宽排版，预览操作与快捷按钮随手性停靠，设置与弹窗避开物理铰链",
          en: "Generalized dual-pane layout: new Dual-pane UI template with unfolded-foldable detection, real left/right panel widths, handedness-mirrored preview/quick actions and hinge-safe settings and overlays",
        },
        {
          zh: "API Key 无状态访问体系：支持作用域权限、过期与吊销管理，OpenAPI 文档按稳定外部面与管理面分组并支持匿名访问开关",
          en: "Stateless API Key auth with scope gating, expiry and revocation; OpenAPI docs split into stable-external and management surfaces with an anonymous-access switch",
        },
        {
          zh: "OPDS 1.2 + PSE 流式阅读目录（/opds）：支持浏览、搜索、逐页阅读与压缩包下载，支持账号密码或 opds / read 权限 API Key 认证",
          en: "OPDS 1.2 + PSE streaming catalog under /opds with browsing, search, page-by-page reading and archive downloads, authenticated via account credentials or opds / read API Keys",
        },
        {
          zh: "统一本地上传对话框：支持拖拽压缩包、整个目录树或散图一键分组导入，并适配移动端文件/文件夹上传与画廊工具栏直达入口",
          en: "Unified local upload dialog supporting drag-and-drop archives, directory trees and grouped loose images, with touch-friendly pickers and a direct gallery-toolbar button",
        },
        {
          zh: "预览卡就地编辑：操作行新增「编辑」按钮，支持在预览卡内直接修改标题、分类与命名空间标签并实时写回",
          en: "In-place preview-card editing: edit title, category and namespaced tags directly inside the preview card with live write-back",
        },
        {
          zh: "画廊显示与网格密度自定义：合并「显示设置」入口（完整/简约/列表视图 + 网格密度预设与 1–5 列/间距调节），按当前浏览器独立持久保存",
          en: "Merged gallery Display Settings (Full / Simple / List views + grid density presets, 1–5 columns and gap tiers), persisted locally per browser",
        },
        {
          zh: "设置页全面可视化卡片升级：交互模板与惯用手、网格密度、主题模式迷你窗口与配色方案卡（新增紫气薰衣 / 玫瑰流金 / 丹霞绯红与草稿态自定义调色弹窗）及阅读器排版选项",
          en: "Visual option cards across Settings: interaction templates and handedness, grid density, theme-mode mini-windows, palette cards (adding Lavender, Rose and Crimson plus a draft-based custom colour dialog) and core reader layout pickers",
        },
        {
          zh: "缩略图轮盘独立空阅读器调校入口：将 5 项轮盘控件收纳为「缩略图轮盘设置」，进入无后端请求的示例画廊实时调校并自动保存",
          en: "Dedicated empty-reader Thumbnail Wheel Settings tuning route: collapses five wheel controls into a live, request-free sample gallery that auto-saves changes",
        },
        {
          zh: "版本升级更新日志弹窗：版本或构建升级后登录后自动展示一次新版亮点，设置页运行时版本号旁新增「更新日志」按钮可随时重看",
          en: "Automatic upgrade changelog dialog shown once after login on version/build updates, plus a Changelog button beside the runtime version in Settings",
        },
      ],
      improvements: [
        {
          zh: "手机与平板惯用手体验统一：手机与平板/双屏预览卡操作行按惯用手停靠（右手停靠右侧、左手左侧对齐），桌面悬浮预览固定标准布局",
          en: "Unified handedness for phone and tablet/duo preview-card action rows (right-handed docks right, left-handed stays left-aligned), while desktop hover previews keep the standard layout",
        },
        {
          zh: "列表与网格视觉精简：列表模式补齐彩色分类徽章，精简完整/列表冗余副标题，固定进度与分类徽章尺寸并在窄卡片下自动错层防重叠",
          en: "Cleaner list and grid cards: coloured category badges in list view, trimmed redundant subtitles, fixed-size progress/category capsules with narrow-card staggering",
        },
        {
          zh: "主界面按钮与顶栏/工具栏整合：统一主界面按钮为 8px 小圆角矩形，顶栏语言入口改为单色地球图标，画廊工具栏压缩为单行并精简交互与 OPDS 说明文案",
          en: "Unified 8px rounded-rectangle button language, monochrome globe language trigger in the top bar, single-row gallery toolbar, and trimmed interaction/OPDS settings copy",
        },
      ],
      fixes: [
        {
          zh: "物理铰链遮挡避让：设置、阅读器、轮盘调校、工具箱、XP、登录/向导与全局弹层避开中缝；图库中央间距等于普通列距加实际铰链宽度（零宽连续），模板与网格密度选项收至设置同侧",
          en: "Physical hinge avoidance across settings, reader/wheel tuning, tools, XP, login/wizard and global overlays; gallery centre spacing equals the ordinary gap plus the effective hinge (continuous at zero), with template/density options on the settings side",
        },
        {
          zh: "API Key 与配置安全加固：API Key 哈希引入安装级随机盐，修复普通用户参数化自助路径误报 403、混合凭据身份隔离与密文解密失败清空回退配置",
          en: "Hardened API Key and config handling: per-installation key-hash salt, parameterised self-service routes no longer 403, mixed-credential isolation and intact fallback secrets",
        },
        {
          zh: "OPDS 目录规范化修复：统一目录与作品流分类、修复含斜杠/特殊字符标签的 IRI 编码与分页链接、规范 PSE 0-based 页码与缓存失效机制",
          en: "OPDS catalog fixes: unified folder/works classification, IRI encoding and pagination links for special-character tags, 0-based PSE pages and invalidation-aware cache keys",
        },
        {
          zh: "预览与设置导航修复：修复桌面悬浮预览窄屏无法滚动及底部越界，修复从非通用设置页单击「API Keys」标签跳回通用页的问题",
          en: "Preview and settings navigation fixes: desktop hover preview scrolls within viewport bounds at all widths, and clicking the API Keys tab lands in one click from any settings tab",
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
