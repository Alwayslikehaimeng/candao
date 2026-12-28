# 喰导 (CanDao) — 技术架构文档

> 本文档基于当前源码（v2.0.0）整理，与 [package.json](package.json) 和 [AGENTS.md](AGENTS.md) 保持一致。

## 1. 技术栈

| 层 | 选型 | 版本 / 说明 |
|---|---|---|
| 桌面框架 | Electron | `^32.2.7` |
| 前端框架 | React | `^18.2.0` |
| 语言 | TypeScript | `^5.3.0`（`strict: true`） |
| UI 组件库 | Ant Design + `@ant-design/icons` | `^5.29.3` / `^5.6.1` |
| 状态管理 | Zustand | `^4.5.0` |
| 数据库 | `sql.js` | `^1.10.0`（纯 JS WASM SQLite，异步初始化） |
| HTML 解析 | `cheerio` | `^1.0.0-rc.12`（固定此版本，避免 Electron 兼容问题） |
| 繁简转换 | `opencc-js` | `^1.4.2` |
| 网络请求 | 内置 `src/main/utils/http.ts` | 零第三方 HTTP 库（已移除 `axios`），支持 HTTP/HTTPS、HTTP CONNECT、SOCKS5、gzip/deflate/br、重定向、AbortSignal、流式下载 |
| 媒体探测 | 系统/本地 ffprobe | 由 `src/main/ffprobe/probe.ts` 与 `src/main/workflow/video-probe.ts` 封装（无 `fluent-ffmpeg`） |
| 构建 / 打包 | `electron-vite` + `electron-builder` | `^2.0.0` / `^24.9.0`（esbuild 打包压缩，仅复制 `sql-wasm.wasm` 与 `sql-wasm.js`） |
| 测试 | `node --test` + `esbuild` + `fast-check` | `fast-check ^5.0.1`（单元测试 + 8 套 PBT 属性测试） |

## 2. 项目结构

```text
candao/
├── src/
│   ├── main/                         # Electron 主进程
│   │   ├── index.ts                  # 入口、单实例锁、窗口、托盘、BossKey、mpv-pace、各模块生命周期
│   │   ├── database/                 # sql.js 数据库
│   │   │   ├── schema.ts             # 初始化、建表与增量迁移、settings 读写/批量读取、flushDatabase
│   │   │   ├── db-helpers.ts         # queryAll / queryOne / runSql / inTransaction / escapeLike
│   │   │   ├── video.ts              # 视频、演员、标签、示例图、播放历史 CRUD
│   │   │   ├── ranking-db.ts         # FANZA 榜单快照与翻译存储
│   │   │   └── workflow-db.ts        # 喰译工作流任务持久化
│   │   ├── ipc/                      # 按域拆分的 IPC 处理器
│   │   │   ├── handlers.ts           # 汇总注册全部域 handler
│   │   │   ├── video-handlers.ts     # 视频/标签/播放历史
│   │   │   ├── crawler-handlers.ts   # 元数据抓取与图片管理（动态按需导入爬虫与翻译模块）
│   │   │   ├── system-handlers.ts    # 扫描、播放、ffprobe、代理/AI 设置、弹窗、BossKey、mpv-pace、预览图、标题栏主题
│   │   │   ├── workflow-handlers.ts  # 喰译字幕工作流队列与配置
│   │   │   ├── ranking-handlers.ts   # FANZA 榜单同步、抓取与查询
│   │   │   └── vault-handlers.ts     # 媒体保险箱加解密与恢复
│   │   ├── crawler/                  # 爬虫模块（video-dmm, video-dmm-search, fanza, fanza-browser, fc2, javbus, caribbeancom, tag-dict）
│   │   ├── ranking/                  # FANZA 榜单（fanza-ranking-crawler, ranking-config, ranking-manager, ranking-translator, relay-sync, title-translation-quality）
│   │   ├── vault/                    # 加密保险箱（crypto, disguise, stream-server, vault-manager, windows-acl）
│   │   ├── workflow/                 # 喰译字幕工作流（workflow-manager, workflow-config, yimu-runner, xunlei-sub, subtitle-filter, video-probe）
│   │   ├── scanner/                  # 文件扫描（scanner.ts）与番号解析（parser.ts）
│   │   ├── ffprobe/                  # 媒体信息探测（probe.ts）
│   │   └── utils/                    # http, proxy, download, ai-translate, ollama-manager, shuffle-bag, boss-key, mpv-pace, preview-generator
│   ├── preload/
│   │   └── index.ts                  # contextBridge API 暴露（类型定义位于 src/renderer/typings/electron.d.ts）
│   └── renderer/                     # React 前端
│       ├── index.html
│       ├── main.tsx
│       ├── App.tsx                   # 侧边栏与页面切换入口
│       ├── pages/                    # HomePage, DetailPage, HistoryPage, RankingPage, TagWallPage, TagDetailPage, WorkflowPage
│       ├── components/               # VideoCard, VideoGrid, AddVideoModal, DeleteVideoModal, SettingsModal, SidebarIcons, StarRating, BackgroundLayer, settings/*
│       ├── hooks/                    # useImmersive.ts
│       ├── stores/                   # videoStore, bgStore, immersiveStore, layoutStore, themeStore, workflowStore
│       ├── styles/                   # candao.css, dark-theme.css, wallpaper-theme.css, ranking.css, theme.ts
│       ├── utils/                    # format.ts, pinyin.ts
│       ├── typings/                  # electron.d.ts
│       └── assets/                   # icon.png, favicons/, icons/
├── tests/
│   ├── helpers/load-ts.mjs           # 用 esbuild 实时打包单个 TS 模块并在 Node 中执行（支持 externalMocks）
│   ├── *.test.mjs                    # 单元测试（subtitle-filter, vault, video-probe, workflow-dual-channel, xunlei-sub, yimu-runner, ranking-title-translation）
│   └── pbt-*.test.mjs                # 8 套 fast-check 属性测试
├── build/                            # icon.ico, icon.png
├── docs/                             # 历史需求/设计/路线图文档
├── dev-logs/                         # 历史开发日志
├── electron.vite.config.ts
├── tsconfig.json
└── package.json
```

> 说明：虽然 `tsconfig.json` 与 `electron.vite.config.ts` 中保留了 `@shared/*` 路径别名，但当前仓库不存在 `src/shared/` 目录。

## 3. 数据库设计 (sql.js)

所有表结构与增量迁移定义于 [src/main/database/schema.ts](src/main/database/schema.ts)：

### 媒体库核心表
- `videos`：`id`, `code` (UNIQUE), `category` (`av` / `fc2` / `other`), `title`, `cover_path`, `file_path`, `duration`, `resolution`, `release_date`, `maker`, `director`, `rating`, `description`, `fanza_url`, `created_at`, `updated_at`，以及增量迁移列 `source`, `video_dmm_id`, `ratingCount`, `file_size`, `frame_rate`, `play_count`, `last_played_at`, `series`, `label`, `video_type`, `product_code`
- `settings`：`key` (PRIMARY KEY), `value`
- `actors`：`id`, `name` (UNIQUE)
- `tags`：`id`, `name` (UNIQUE)
- `video_actors`：`(video_id, actor_id)` 复合主键，外键 `ON DELETE CASCADE`
- `video_tags`：`(video_id, tag_id)` 复合主键，外键 `ON DELETE CASCADE`
- `sample_images`：`id`, `video_id`, `url`, `local_path`, `sort_order`
- `play_history`：`id`, `video_id`, `played_at`

### 工作流表
- `workflow_tasks`：`id`, `video_id`, `subtitle_status`, `overall_status`, `current_stage`, `progress`, `status_message`, `error_message`, `online_status`, `subtitle_source`, `created_at`, `updated_at`（历史列 `run_lada` / `lada_status` / `speed_or_eta` / `run_subtitle` 已被迁移删除）

### FANZA 榜单表
- `ranking_snapshots`：`window_end_utc` (PRIMARY KEY), `fetched_at_utc`, `source`
- `ranking_items`：`(window_end_utc, work_id)` 复合主键，含 `rank`, `wishlist`, `review_avg`, `review_total`, `price_effective`, `price_regular`, `sale_name`, `sale_end_at`
- `ranking_works`：`id` (PRIMARY KEY), `title`, `actresses`, `genres`, `package_medium`, `package_large`, `url`, `exclusive`, `release_status`
- `ranking_translations`：`(kind, source_text)` 复合主键，`zh_text`

### 媒体保险箱与防毁片日志表
- `video_vault`：`video_id` (PRIMARY KEY), `encrypted`, `vault_path`, `original_path`, `original_filename`, `original_ext`, `file_size`, `iv_hex`, `head_size`, `tail_size`, `encrypted_at`
- `video_subtitles`：`id`, `video_id`, `vault_path`, `original_filename`, `original_ext`, `iv_hex`, `file_size`, `is_default`, `created_at`
- `vault_journal`：`id`, `video_id`, `op`, `file_path`, `iv_hex`, `head_size`, `tail_size`, `created_at`

### 查询约定
统一优先使用 [src/main/database/db-helpers.ts](src/main/database/db-helpers.ts) 提供的 `queryAll` / `queryOne` / `runSql` / `inTransaction`（确保异常路径释放 WASM Statement 句柄），拼接 `LIKE` 参数时使用 `escapeLike()` 并配合 `ESCAPE '\'`。

## 4. IPC 通信概览

主进程由 [src/main/ipc/handlers.ts](src/main/ipc/handlers.ts) 注册以下 6 个域，对应前端契约位于 [src/preload/index.ts](src/preload/index.ts) 与 [src/renderer/typings/electron.d.ts](src/renderer/typings/electron.d.ts)：

- **视频 / 标签 / 历史**（`video-handlers.ts`）
  - `video:list`, `video:get`, `video:create`, `video:update`, `video:delete`, `video:deleteBatch`, `video:categoryCounts`
  - `tag:listWithCount`
  - `history:list`, `history:topPlayed`, `history:deleteItem`, `history:clear`
- **爬虫与图片**（`crawler-handlers.ts`）
  - `crawler:fetchAv`, `crawler:fetchFc2`, `crawler:fetchJavbus`, `crawler:fetchFromUrl`
  - `crawler:downloadImages`, `crawler:uploadImage`, `crawler:deleteSampleImage`
- **榜单**（`ranking-handlers.ts`）
  - `ranking:getStatus`, `ranking:saveConfig`, `ranking:syncNow`, `ranking:crawlNow`
  - `ranking:getAvailablePeriods`, `ranking:getDaily`, `ranking:getWeekly`, `ranking:getRealtime`
- **喰译工作流**（`workflow-handlers.ts`）
  - `workflow:getSnapshot`, `workflow:enqueue`, `workflow:checkSubtitle`, `workflow:pause`, `workflow:resume`, `workflow:cancel`, `workflow:retry`, `workflow:clearFinished`, `workflow:clearLogs`
  - `workflow:getGeneralConfig`, `workflow:saveGeneralConfig`, `workflow:getYiMuConfig`, `workflow:saveYiMuConfig`, `workflow:probeYiMu`
  - `dialog:openExecutable`
- **媒体保险箱**（`vault-handlers.ts`）
  - `vault:getConfig`, `vault:saveConfig`, `vault:getStats`, `vault:getBatchProgress`
  - `vault:encryptVideo`, `vault:decryptVideo`, `vault:encryptAll`, `vault:decryptAll`, `vault:recoverFromDir`
- **系统 / 设置 / 工具**（`system-handlers.ts`）
  - `scanner:scanFolder`, `scanner:parseCode`
  - `player:play`, `player:randomPlay`
  - `ffprobe:probe`
  - `settings:getProxy`, `settings:setProxy`, `settings:getApiKey`, `settings:setApiKey`, `settings:getApiBase`, `settings:setApiBase`, `settings:getModel`, `settings:setModel`, `settings:testAiTranslation`, `settings:get`, `settings:getBatch`, `settings:set`
  - `dialog:openFile`, `dialog:openFolder`, `shell:openExternal`
  - `bossKey:getConfig`, `bossKey:saveConfig`, `bossKey:setSuspended`
  - `mpvPace:getStatus`, `mpvPace:saveConfig`, `mpvPace:detectMpv`, `mpvPace:toggleCooldown`, `mpvPace:setShortcutSuspended`
  - `preview:getSprite`, `preview:ensureSprite`, `preview:generateAll`, `preview:stopBatch`, `preview:getBatchProgress`, `preview:getCacheStats`, `preview:clearCache`
  - `window:setTitleBarTheme`

## 5. 关键业务策略

- **元数据抓取**：`crawler:fetchAv` 按 `Caribbeancom 格式识别` / `video.dmm → FANZA` 顺序抓取并经统一 AI 翻译管线处理；爬虫与翻译模块在 `crawler-handlers.ts` 中通过动态 `import()` 按需加载，避免拖慢冷启动。
- **番号解析**：[src/main/scanner/parser.ts](src/main/scanner/parser.ts) 复用 `subtitle-filter.ts` 中的 `extractExactCode()`，支持标准 AV（含数字前缀厂牌如 `200GANA-1234`）、`FC2-PPV-*`，并兜底匹配 `carib`/`1pondo`/`heyzo`/`n*` 与 `YYMMDD-NNN` 无码格式。
- **随机播放**：采用 `src/main/utils/shuffle-bag.ts` 实现无放回随机池（同一轮内不重复，筛选条件变化自动重建，支持重启恢复进度）。
- **构建打包**：所有依赖均放入 `devDependencies`，由 `electron-vite` 通过 `esbuild` 打包进 `out/`；`electron-builder` 排除 `!node_modules/**/*` 并启用 `compression: "maximum"` 与 `electronLanguages: ["zh-CN", "en-US"]`。`electron.vite.config.ts` 中的 `normalizeWinDrivePlugin()` 用于防止 Windows 盘符大小写混用导致模块单例分裂。

## 6. UI 主题配置

Ant Design 主题基准定义于 [src/renderer/styles/theme.ts](src/renderer/styles/theme.ts)（默认浅色粉白风格），并通过 `dark-theme.css` 与 `wallpaper-theme.css` 支持深色与自定义壁纸主题切换：

- 主色：`#FF8FB1`（Hover `#FFB5CC` / Active `#E87A9E`）
- 浅色基准背景：`#F8F8FA`，容器背景：`#FFFFFF`
- 文字主色：`#222222`，次要文字：`#666666`
- 字体：`'Noto Sans SC', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`
