# 喰导 (CanDao) — Agent 项目指引

> 本文件面向新接手的 AI Coding Agent，以当前代码与 `package.json` 为准。
> **注意**：`ARCHITECTURE.md` 与 `dev-logs/`（停留在 2026-06-06）已部分过时，切勿直接采信其中关于 `Electron 28`、`better-sqlite3`、`axios`、`fluent-ffmpeg`、`src/shared/` 或单文件 `handlers.ts` 的描述。

## 1. 项目概览

- **定位**：Windows 桌面端本地视频归档与管理软件（含元数据抓取、FANZA 榜单同步、加密保险箱 Vault、喰译字幕工作流）。
- **当前版本**：`2.0.0`（见 [package.json](package.json)）。
- **核心技术栈**：
  - 桌面端：`Electron ^32.2.7`、`electron-vite ^2.0.0`、`electron-builder ^24.9.0`
  - 前端：`React ^18.2.0`、`TypeScript ^5.3.0`（`strict: true`）、`Ant Design ^5.29.3`、`Zustand ^4.5.0`
  - 数据与解析：`sql.js ^1.10.0`（纯 JS WASM SQLite）、`cheerio ^1.0.0-rc.12`、`opencc-js ^1.4.2`
  - 网络：零第三方 HTTP 库（已移除 `axios`），统一使用内置的 [src/main/utils/http.ts](src/main/utils/http.ts)（支持 HTTP/HTTPS、HTTP CONNECT、SOCKS5、gzip/deflate/br、重定向、AbortSignal、流式下载）
  - 测试：Node 内置 `node --test` + `esbuild` 动态加载 TS 模块 + `fast-check ^5.0.1` 属性测试（PBT）

## 2. 常用命令

```bash
# 类型检查
npm run typecheck

# 运行测试（tests/*.test.mjs）
npm test

# 构建
npm run build

# 开发模式（Windows CMD/PowerShell 若设置了 ELECTRON_RUN_AS_NODE=1，必须先清除）
npm run dev

# 打包发布（Windows NSIS）
npm run release
```

- CMD 清除环境变量示例：`set ELECTRON_RUN_AS_NODE=`
- PowerShell 清除环境变量示例：`Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`
- Git Bash 清除环境变量示例：`unset ELECTRON_RUN_AS_NODE && npm run dev`

## 3. 目录与模块地图

```text
src/
├── main/
│   ├── index.ts              # 主进程入口、单实例锁、托盘、BossKey、mpv-pace、各模块生命周期
│   ├── database/
│   │   ├── schema.ts         # sql.js 初始化、建表与迁移、settings 读写、flushDatabase
│   │   ├── db-helpers.ts     # queryAll / queryOne / runSql / inTransaction / escapeLike
│   │   ├── video.ts          # 视频/演员/标签/播放历史 CRUD
│   │   ├── ranking-db.ts     # 榜单快照与翻译存储
│   │   └── workflow-db.ts    # 喰译工作流任务持久化
│   ├── ipc/
│   │   ├── handlers.ts       # 汇总注册以下全部域 handler
│   │   ├── video-handlers.ts
│   │   ├── crawler-handlers.ts
│   │   ├── system-handlers.ts
│   │   ├── workflow-handlers.ts
│   │   ├── ranking-handlers.ts
│   │   └── vault-handlers.ts
│   ├── crawler/              # fanza, fanza-browser, fc2, javbus, caribbeancom, video-dmm(-search), tag-dict
│   ├── ranking/              # fanza-ranking-crawler, ranking-config, ranking-manager, ranking-translator, relay-sync, title-translation-quality
│   ├── vault/                # crypto, disguise, stream-server, vault-manager, windows-acl
│   ├── workflow/             # workflow-manager, workflow-config, yimu-runner, xunlei-sub, subtitle-filter, video-probe
│   ├── scanner/              # scanner, parser（番号解析）
│   ├── ffprobe/              # probe（媒体信息探测）
│   └── utils/                # http, proxy, download, ai-translate, ollama-manager, shuffle-bag, boss-key, mpv-pace, preview-generator
├── preload/
│   └── index.ts              # contextBridge IPC 暴露（对应类型在 src/renderer/typings/electron.d.ts）
└── renderer/
    ├── App.tsx               # 侧边栏与页面切换入口
    ├── pages/                # HomePage, DetailPage, HistoryPage, RankingPage, TagWallPage, TagDetailPage, WorkflowPage
    ├── components/           # VideoCard, VideoGrid, AddVideoModal, DeleteVideoModal, SettingsModal, SidebarIcons, StarRating, BackgroundLayer, settings/*
    ├── hooks/                # useImmersive.ts
    ├── stores/               # videoStore, bgStore, immersiveStore, layoutStore, themeStore, workflowStore
    ├── styles/               # candao.css, dark-theme.css, wallpaper-theme.css, ranking.css, theme.ts
    ├── utils/                # format.ts（toFileUrl / formatDuration / keyEventToAccelerator / createRequestGuard / AI presets）, pinyin.ts
    └── assets/               # favicons/, icons/
tests/
├── helpers/load-ts.mjs       # 用 esbuild 实时打包单个 TS 模块并在 Node 中执行（支持 externalMocks）
├── *.test.mjs                # 单元测试（subtitle-filter, vault, video-probe, workflow-dual-channel, xunlei-sub, yimu-runner, ranking-title-translation）
└── pbt-*.test.mjs            # fast-check 属性测试（8 套）
```

> 路径别名：`@main/* → src/main/*`、`@renderer/* → src/renderer/*`、`@shared/* → src/shared/*`（注意当前仓库实际不存在 `src/shared/` 目录）。

## 4. 数据库表（sql.js）

定义于 [src/main/database/schema.ts](src/main/database/schema.ts)：

- **媒体库核心**：`videos`、`settings`、`actors`、`tags`、`video_actors`、`video_tags`、`sample_images`、`play_history`
- **工作流**：`workflow_tasks`（历史列 `run_lada` / `lada_status` / `speed_or_eta` / `run_subtitle` 已被迁移删除）
- **榜单**：`ranking_snapshots`、`ranking_items`、`ranking_works`、`ranking_translations`
- **保险箱与字幕**：`video_vault`、`video_subtitles`、`vault_journal`

## 5. 关键约束与踩坑提示

1. **打包与依赖方式（极易误改）**：
   - 运行时依赖已全部移入 `devDependencies`，由 `electron-vite` 通过 `esbuild` 打包进 `out/`，并配置 `electron-builder` 的 `files: ["!node_modules/**/*"]` + `compression: "maximum"` + `electronLanguages: ["zh-CN", "en-US"]`。
   - [electron.vite.config.ts](electron.vite.config.ts) 中的 `copySqlWasmPlugin()` 仅复制 `sql-wasm.wasm` 与 `sql-wasm.js` 到 `out/main/`，新增依赖前先确认能否被打包进 `out/`。
2. **Windows 盘符大小写分裂问题**：
   - [electron.vite.config.ts](electron.vite.config.ts) 中的 `normalizeWinDrivePlugin()` 会统一将盘符归一化为大写，避免 `a:\...` 与 `A:\...` 混用导致 `database/schema.ts` 等模块被 Rollup 打包成两份单例。不要移除。
3. **sql.js 句柄与通配符**：
   - 查询优先走 [src/main/database/db-helpers.ts](src/main/database/db-helpers.ts) 的 `queryAll` / `queryOne` / `runSql` / `inTransaction`，保证异常路径释放 WASM Statement。
   - 拼接 `LIKE` 参数时使用 `escapeLike()` 并配合 `ESCAPE '\'`。
4. **`cheerio` 版本约束**：
   - 必须保持 `^1.0.0-rc.12`（新版与 Electron 存在兼容性问题）。
5. **网络与代理**：
   - 出站请求统一走 `src/main/utils/http.ts`，不要再重新引入 `axios`。
   - FANZA/DMM 抓取需要日本 IP，会配合 `src/main/utils/proxy.ts` 检测系统代理。
6. **渲染进程工具复用**：
   - 本地文件路径转 `file://` URL 统一用 `toFileUrl()`（完整转义 `#`、`?`、`%`、空格与非 ASCII 字符）。
   - 列表/搜索等异步请求注意用 `createRequestGuard()` 防止晚到的旧响应覆盖最新状态。
7. **IPC 契约同步**：
   - 修改主进程 IPC handler 时，同步更新 `src/preload/index.ts` 与 `src/renderer/typings/electron.d.ts`。
8. **已知小坑**：
   - 主进程默认翻译模型已升级为 `Sakura-14B`（Qwen3 v2.0beta1），但 `src/renderer/utils/format.ts` 和 `src/renderer/components/SettingsModal.tsx` 中仍有旧字符串 `Sakura-14B-Qwen2.5-v1.0-GGUF:Q4_K_M`（修改翻译配置时注意对齐）。

## 6. 工作规范

- **Git 提交格式**：`类型: 描述`（`feat` / `fix` / `refactor` / `docs` / `style` / `test` / `chore`）。
- **最小改动**：只修改与当前任务直接相关的文件；不要顺手改动无关代码或已有未提交改动。
- **验证习惯**：改完代码后按影响范围运行 `npm run typecheck`、`npm test`、`npm run build`。
- **行尾符注意**：当前仓库在 Windows 上部分文件存在 LF/CRLF 警告，编辑时保持原文件风格即可。
