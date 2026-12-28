# 喰导 (CanDao)

<p align="center">
  <strong>现代化 Windows 本地视频归档与管理桌面端 · v2.0.0</strong><br />
  轻盈极速 · 零第三方 HTTP 依赖 · 加密保险箱 · 榜单同步 · AI 字幕工作流
</p>

> `v2.0.0` 是一次彻底的底层重塑版本：在 **100% 保留原有 Ant Design 质感、动态壁纸与毛玻璃体验** 的前提下，完成了全链路瘦身、启动加速、数据库原子化重塑、隐式不变量修复与 `fast-check` 属性测试防护体系。

---

## v2.0.0 性能与体量跃升

基于 1,000 部视频合成测试库、同一 Windows 主机的实测对比：

| 指标 | 优化前 (`v1.0.4`) | 当前 (`v2.0.0`) | 变化 |
| :--- | ---: | ---: | :--- |
| **`app.asar` 体积** | 101.50 MiB | **3.93 MiB** | **缩小 25.8×（-96.1%）** |
| **渲染器首屏 JS** | 1.77 MB | **623 KB** | **缩小 2.85×（-64.9%）** |
| **Language Packs (`locales`)** | 41.3 MB（55 文件） | **0.96 MB（2 文件）** | **仅保留 `zh-CN` / `en-US`** |
| **冷启动至窗口可见** | 1,892 ms | **~420–470 ms** | **提速 4.0×** |
| **千条视频列表查询** | 80.98 ms（5,001 次 SQL） | **17.54 ms（6 次批量 SQL）** | **提速 4.6×** |
| **空闲内存（WorkingSet / 4 进程树）** | ~1,162 MB | **~856 MB** | **净省 ~306 MB（-26.3%）** |
| **运行期 `node_modules` 进 asar** | 69+ 个传递包 | **0 个** | **全量打包 + 按需分包** |

---

## 核心功能

- **本地媒体库管理**
  - 单文件导入、文件夹递归批量扫描、番号智能解析（支持标准 AV、数字厂牌前缀如 `200GANA-1234`、`FC2-PPV-*`、`carib`/`1pondo`/`heyzo` 等）。
  - 分类统计、评分筛选、系列聚合视图、标签墙（支持拼音/首字母检索）、观看历史与排行榜。
  - 小窗 / 全屏双列数独立记忆、Shuffle Bag 无放回随机播放（筛选变更自动重建，支持重启恢复进度）。
- **元数据抓取与 AI 翻译**
  - 内置零第三方依赖 HTTP 客户端 [src/main/utils/http.ts](src/main/utils/http.ts)，原生支持 HTTP/HTTPS、HTTP CONNECT 与 SOCKS5 代理、gzip/deflate/br、重定向、AbortSignal 与流式下载。
  - 支持 `video.dmm` / FANZA / JavBus / FC2 / Caribbeancom 抓取与代理自动检测。
  - 统一 AI 翻译管线：支持本地 Ollama（默认 `Sakura-14B-Qwen3-v2.0beta1`）以及 DeepSeek、硅基流动、智谱、OpenAI 等兼容接口。
- **FANZA 榜单与译文质检**
  - 支持日榜 / 周榜 / 实时榜浏览、历史快照对比、本地定时抓取与可选的自建 Relay 中转同步。
  - 内置标题译文质量校验（`title-translation-quality.ts`），拒绝过短译文与高假名占比残缺译文，按作品 ID 与原题双键回退并在合并前自动备份清理坏行。
- **媒体保险箱 (Vault)**
  - 视频头尾分段 `AES-256-CTR` 加密与伪装、字幕全量加密、本地 HTTP `Range` 实时解密流播放（支持跨边界解密与非法 `Range` 返回 `416`）。
  - `AES-256-GCM` 恢复清单（逐字节魔数校验）、`vault_journal` WAL 事务日志回滚与 Windows NTFS ACL 防误删保护。
- **双通道字幕工作流（喰译）**
  - 优先执行迅雷字幕严苛预检（番号精确边界、时长误差、CID 校验、乱码/广告过滤、繁转简、复读幻觉检测），未达标自动转入本地 GPU 语音识别与翻译。
  - 字幕写入采用 `.yimu.tmp.srt` 原子替换，支持中断/崩溃零残缺字幕与托盘暂停释放显存。
- **多主题 UI 与定制图标**
  - 基于 Ant Design 5，支持浅色粉白、深色与自定义图片/动态视频壁纸毛玻璃主题，顶栏按钮、下拉框与批量栏全面适配。
  - 提供可扩展的 `CanDaoIconPack` 接口（[src/renderer/components/SidebarIcons.tsx](src/renderer/components/SidebarIcons.tsx)），支持通过 CSS Mask 接入单色透明 PNG/SVG 图标并自动跟随主题配色；内置 9 个定制线稿图标（未配置槽位自动回退官方图标）。
- **播放与效率工具**
  - 自动探测 mpv 或调用系统默认播放器、悬停雪碧图预览、全局老板键（精准注销自身快捷键）与 `mpv-pace` 节奏控制。

---

## 技术栈

| 层级 | 技术 |
| --- | --- |
| 桌面框架 | Electron `^32.2.7` |
| 前端 | React `^18.2.0` + TypeScript `^5.3.0` (`strict: true`) + Zustand `^4.5.0` |
| UI 组件 | Ant Design `^5.29.3` + `@ant-design/icons` `^5.6.1` |
| 数据库 | `sql.js` `^1.10.0`（纯 JS WASM SQLite，原子写盘 + `PRAGMA user_version` 版本跳过） |
| 网络与解析 | 内置 `src/main/utils/http.ts` + `cheerio ^1.0.0-rc.12` + `opencc-js ^1.4.2` |
| 构建打包 | `electron-vite ^2.0.0` + `electron-builder ^24.9.0`（`compression: maximum`） |
| 测试 | `node --test` + `esbuild` + `fast-check ^5.0.1`（单元测试 + 8 套 PBT 属性测试） |

---

## 快速开始

### 安装使用
前往 [Releases](https://github.com/Alwayslikehaimeng/candao/releases) 下载最新版 `CanDao-<version>-win-x64.exe` 双击安装即可。

### 本地开发与验证

```bash
# 安装依赖
npm install

# 开发模式（Windows 下若设置了 ELECTRON_RUN_AS_NODE=1，需先清除）
npm run dev

# 类型检查
npm run typecheck

# 运行全部单元测试与 fast-check 属性测试
npm test

# 构建生产包
npm run build

# 打包 Windows NSIS 安装包
npm run release
```

---

## 隐私与安全说明

- 所有媒体索引、观看历史、设置、代理与 API Key 均**仅保存在本地** Electron `userData` 目录下的 SQLite 数据库中，项目源码不包含任何默认服务器地址、同步令牌或个人本机路径。
- 榜单中转同步（Relay）默认为关闭状态；如需使用自建中转服务，请在「设置 → 榜单」中自行填写服务地址与同步令牌。
- 喰译字幕与 WhisperJAV 外部工具路径默认留空，请在「设置 → 工作流」中按本机环境自行配置或留空自动探测。

---

## 文档导航

- [CHANGELOG.md](CHANGELOG.md) — 版本变更记录
- [ARCHITECTURE.md](ARCHITECTURE.md) — 架构设计、数据库表、IPC 频道与关键策略
- [AGENTS.md](AGENTS.md) — 面向 AI Coding Agent 的模块地图与踩坑提示
- [CLAUDE.md](CLAUDE.md) — 开发协作准则

---

## License

MIT
