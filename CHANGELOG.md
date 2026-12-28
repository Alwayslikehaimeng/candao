# 更新日志 (Changelog)

## v2.0.2 — 2026-12-29

### 变更
- **移除封面分类标志**：视频卡片封面左上角的 AV / FC2 / 其他 分类徽章已删除，并清理对应样式；详情页顶栏的分类标签保留。

## v2.0.1 — 2026-12-29

### 修复
- **详情页顶栏窄窗口溢出**：顶栏按钮改为随详情页可用宽度等比缩放（容器查询 `cqw`），空间不足时由番号与 spacer 吸收，按钮完整可读，不再被右上角窗口控制按钮遮挡。
- **字幕按钮文案精简**：详情页「已有字幕 · 强制喰译重制 / 生成中文字幕」统一为「重译」，标题提示保留原说明。

## v2.0.0 — 2026-12-28

> 彻底的底层重塑版本：保留 100% 原版 Ant Design 视觉质感、动态壁纸与毛玻璃体验，同时完成极致瘦身、冷启动加速、数据库原子化改造、隐式不变量修复与 `fast-check` 属性测试防护。

### 性能与打包瘦身
- **打包体积缩小 25.8×**：`app.asar` 从 `101.50 MiB` 压缩至 `3.93 MiB`，运行期 `node_modules` 归零（全部依赖由 `electron-vite` / `esbuild` 静态打包并按需分包，`sql-wasm.js` / `sql-wasm.wasm` 原生复制加载）。
- **语言包精简**：`electronLanguages` 仅保留 `zh-CN` 与 `en-US`（`41.3 MB` / 55 文件 → `0.96 MB` / 2 文件）。
- **冷启动提速 4×**：窗口首帧前仅执行数据库初始化、IPC 注册与窗口创建；托盘、老板键、保险箱、工作流与榜单模块延迟至首帧后初始化，爬虫与 `opencc-js` 动态按需导入，榜单联网同步延后 5 秒。
- **渲染与内存优化**：千部视频空闲内存 WorkingSet 净省约 306 MB（`~1,162 MB` → `~856 MB`）；消除 `mousemove` 全树重绘风暴与后台空转定时器；`VideoCard` 启用 `React.memo`，右键菜单与删除弹窗改为全局单例；页面与弹窗全面 `React.lazy` 按需加载。
- **数据库查询提速 4.6×**：视频列表加载从 `5N+1` 次查询合并为 6 次批量 SQL（1,000 部视频 `80.98 ms` → `17.54 ms`），并引入 `db-helpers.ts`、`ESCAPE '\'`、`deleteVideosBatch` 与 `getSettingsBatch`。

### 架构与依赖清理
- **零第三方 HTTP 依赖**：彻底移除 `axios`，新增内置 [src/main/utils/http.ts](src/main/utils/http.ts)（支持 HTTP/HTTPS、HTTP CONNECT、SOCKS5、gzip/deflate/br、重定向、AbortSignal 与流式下载）。
- **移除冗余代码与死 IPC**：清理根目录遗留临时调试文件与未使用的死 IPC 通道；`electron.d.ts` 改为单一类型源复用 `preload/index.ts`；移除顶栏“重新抓取全部”功能及对应前后端通道。
- **默认翻译模型升级**：主进程默认 AI 翻译模型升级为 `Sakura-14B-Qwen3-v2.0beta1` 并支持自动迁移旧配置。

### 安全性、隐私与隐式不变量修复
- **公开版隐私脱敏**：清空源码中硬编码的默认中转服务器 IP/令牌（`relayUrl` / `relayToken`）与本机绝对路径默认值，中转同步默认关闭；修复测试文件硬编码本地路径。
- **密码学与保险箱加固**：
  - 修复 `decryptManifestJson` 使用 `toString('ascii')` 导致的魔数高位截断校验漏洞，改为逐字节 `Buffer.equals` 比对。
  - 新增 `vault_journal` WAL 事务日志与对称回滚、跨盘流式安全加解密（`transformVideoToFile`）、`discoverAssociatedSubtitles` 严格词边界防护，以及非法 HTTP `Range` 请求严格返回 `416`。
- **原子落盘**：数据库引入 `PRAGMA user_version` 跳过无变更启动写盘，`saveDatabase` 改为 `.tmp.<pid>` → `fsyncSync` → `renameSync` 原子落盘并支持崩溃自愈与防抖合并；字幕生成统一先写 `.yimu.tmp.srt` 再原子替换。
- **其他修复**：老板键改为精准注销自身快捷键；前端统一 `toFileUrl`（完整转义 `#`/`?`/`%`/空格/非 ASCII）与 `createRequestGuard`（防止晚到旧请求覆盖最新状态）；修复 `pinyin.ts` 中“阿/去/属”读音；修复 Windows 盘符大小写混用导致模块单例分裂。

### 功能与视觉体验
- **榜单标题译文质检**：新增 `title-translation-quality.ts` 与单元测试，拒绝过短及高假名占比坏译文，支持作品 ID / 原题双键回退并在中转合并前自动备份清理坏行。
- **主题适配**：保留 100% 原版 AntD 交互与视觉质感，完善顶栏按钮、列数/排序下拉框、搜索框与批量操作栏的壁纸毛玻璃与深色主题适配。
- **可插拔侧边栏图标包**：新增 `CanDaoIconPack` 接口与 `SidebarIcons.tsx`，内置 9 个定制艺术线稿图标（通过 CSS Mask 自动随主题染色，未配置槽位回退官方图标）。
- **测试体系**：新增 8 套 `fast-check` 属性测试（PBT）与榜单标题翻译测试，全量覆盖扫盘、番号解析、数据库 CRUD、保险箱流服务、字幕过滤、双通道状态机、爬虫翻译与渲染器不变量。

### CI 与文档
- 重写 [README.md](README.md)、[ARCHITECTURE.md](ARCHITECTURE.md)、[AGENTS.md](AGENTS.md) 与 [CHANGELOG.md](CHANGELOG.md)。
- 修复 `.github/workflows/release.yml` 编码乱码，升级 Node 20，补齐 `npm run typecheck` 与 `npm test` 检查门禁并修正 Release 安装包说明。

---

## v1.0.4 及更早版本
- 引入 FANZA 榜单模块（日榜/周榜/实时榜、中转同步、本地定时抓取）。
- 引入媒体保险箱（Vault）加密存储与流式播放、Windows NTFS ACL 防误删保护。
- 引入喰译双通道字幕工作流（迅雷字幕严苛预检 + WhisperJAV/Sakura 本地生成）。
- 支持 Shuffle Bag 无重复随机播放、视频雪碧图预览、BossKey 老板键与 mpv-pace 节奏控制。
