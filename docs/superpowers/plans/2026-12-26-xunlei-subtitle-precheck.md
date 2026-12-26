# 迅雷现成字幕快慢双通道前置检索与 5 层质检实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 CanDao 后台字幕队列中实现「快慢双通道」迅雷现成字幕严苛前置检索与 5 层质检净化（含广告剥离、自动繁转简、既有 `.srt` 保护与一键强制喰译重制），命中即秒配落盘并跳过 GPU 生成，未达标无缝转入本地喰译。

**Architecture:** 在 Electron 主进程（`src/main/workflow/`）用原生 TypeScript 拆分为三个高内聚模块：`video-probe.ts`（60KB 抽样 `cid` 与毫秒级容器头/`ffprobe` 浮点时长）、`subtitle-filter.ts`（5 层纵深漏斗 + 广告剥离 + `opencc-js` 繁转简）、`xunlei-sub.ts`（国内直连优先双路并发检索与下载调度）；`WorkflowManager` 升级为快通道（最大并发 2，独立于 GPU 暂停）+ 慢通道（单并发 GPU 串行），配合 `workflow_tasks` 增量字段与前端详情页/队列页交互。

**Tech Stack:** Electron 32, TypeScript 5, Node.js 24 (`crypto`, `fs/promises`, `TextDecoder`), `axios`, `opencc-js`, `sql.js`, React 18, Zustand, Ant Design 5.

**Spec:** [2026-12-26-xunlei-subtitle-precheck-design.md](file:///a:/ai/candao/docs/superpowers/specs/2026-12-26-xunlei-subtitle-precheck-design.md)

## Global Constraints

- Electron 32 + TypeScript 主进程原生实现，不依赖外部 Python 或额外 `.exe`，保证 `npx electron-vite build` 与打包即用。
- 严禁依赖数据库 `videos.duration` 作为字幕时长对齐基准；必须读取本地物理视频文件的毫秒级浮点时长，且不改动现有入库/爬虫展示用 `videos.duration` 逻辑。
- 只做 60KB 抽样计算迅雷 `cid`（`0`、`Math.floor(size / 3)`、`size - 0x5000` 各 20KB），严禁通读全文件算 `gcid`。
- 迅雷接口与 CDN 请求默认国内直连（`proxy: false`），仅在直连网络异常时单次回退 `resolveEffectiveProxy()`。
- 数据库迁移通过 `schema.ts` 的 `addColumnIfNotExists` 幂等完成，不破坏存量 `candao.db`。
- 输出字幕统一为标准 UTF-8（无 BOM）`.srt`，写入 `getExpectedSrtPath(video.file_path)`。
- 注意当前工作区已有用户未提交的其他业务改动，执行 Git 提交时仅暂存本计划涉及的文件（或按用户要求统一管理，避免误提交无关变更）。

## Review Focus

- **番号边界与前导零等价**：`SSNI-049` 绝不能匹配 `SSNI-497`，但需匹配 `SSNI-0049`；`FC2-PPV-123456` 绝不能匹配 `FC2-PPV-1234567`（由 Task 2 测试覆盖）。
- **`-C`/`-ch` 中字后缀与分卷标记区分**：`SSNI-497-C.srt`、`SSNI-497-ch.srt` 属于合法中字标识，不得被误判为分卷标记；而 `SSNI-497-CD1.srt`、`SSNI-497_A.srt` 在本地非分卷时必须淘汰（由 Task 2 测试覆盖）。
- **CID 命中串台与 `duration=0` 兜底复核**：`matchType === 'cid'` 若文件名含不同番号 `ABP-123.srt` 必须一票否决；`duration=0` 时必须通过末句越界（`<= videoDuration + 2.0`）与 55% 覆盖率校验（由 Task 2 测试覆盖）。
- **GPU 暂停期间快通道独立运行与取消中止**：GPU 队列 `paused` 时新入队任务仍可在快通道完成迅雷秒配，未命中后转入 `paused` 状态而非唤醒 GPU；预检中取消任务须触发 `AbortController` 且绝不写盘（由 Task 5 测试覆盖）。
- **强制重制原子替换防丢旧字幕**：本地已有旧 `.srt` 时 `forceYiMu: true` 须先写 `<stem>.yimu.tmp.srt`，成功后原子替换；中途取消或失败须保留原 `.srt` 并清理临时文件（由 Task 4 测试覆盖）。

---

## File Structure

| 路径 | 动作 | 职责 |
|---|---|---|
| `package.json` | Modify | 新增纯 JS 依赖 `opencc-js`（用于字级繁转简） |
| `src/shared/types.ts` | Modify | 扩展 `WorkflowStage`、`WorkflowTask`、`WorkflowGeneralConfig`，新增 `EnqueueOptions`、`EnqueueWorkflowResult`、`LocalSubtitleStatus` |
| `src/main/workflow/video-probe.ts` | Create | 异步 60KB 抽样 `computeXunleiCid()` 与毫秒级容器头/`ffprobe` 浮点时长 `probeExactVideoDuration()` |
| `src/main/workflow/subtitle-filter.ts` | Create | 番号边界解析、分卷判断、第 1~5 层纵深漏斗、广告剥离、双语去日文行、PK 评分与 `opencc-js` 繁转简 SRT 格式化 |
| `src/main/workflow/xunlei-sub.ts` | Create | 迅雷双路并发检索（`cid` + `name`）、国内直连优先/代理回退、候选限流下载（最多 5 条 / 3 条全通关早停）、`AbortSignal` 支持与落盘编排 |
| `src/main/database/schema.ts` | Modify | `workflow_tasks` 增量迁移 `online_status`、`subtitle_source` 两列 |
| `src/main/database/workflow-db.ts` | Modify | 支持 `online_status`/`subtitle_source` 读写、快慢通道各自出队查询、区分快慢中断恢复 |
| `src/main/workflow/workflow-config.ts` | Modify | `DEFAULT_GENERAL_CONFIG` 增加 `enable_xunlei_precheck: true` |
| `src/main/workflow/yimu-runner.ts` | Modify | 增加目标 `.srt` 存在时的临时文件 `.yimu.tmp.srt` 原子替换保护 |
| `src/main/workflow/workflow-manager.ts` | Modify | 实现快慢双通道调度（快通道并发 2 + `AbortController` + 独立于 `paused`）、普通入队跳过既有非空 `.srt`、`forceYiMu` 支持 |
| `src/main/ipc/workflow-handlers.ts` | Modify | 更新 `workflow:enqueue` 支持 `options` 并返回 `EnqueueWorkflowResult`，新增 `workflow:checkSubtitle` |
| `src/preload/index.ts` & `src/renderer/typings/electron.d.ts` | Modify | 暴露 `enqueueWorkflow(videoIds, options)` 与 `checkSubtitle(filePath)` |
| `src/renderer/stores/workflowStore.ts` | Modify | 更新 `enqueue(videoIds, options)` 返回 `EnqueueWorkflowResult` |
| `src/renderer/components/SettingsModal.tsx` | Modify | 在「队列与托盘」Tab 增加「生成字幕前优先检索迅雷现成字幕」开关 |
| `src/renderer/pages/WorkflowPage.tsx` | Modify | 展示快通道 `迅雷严苛预检中`、已完成来源徽标（`迅雷秒配`/`喰译精制`）与「喰译重制」按钮 |
| `src/renderer/pages/DetailPage.tsx` | Modify | 查询本地字幕状态，无字幕显示「生成中文字幕」，已有字幕显示状态与「强制喰译重制」按钮 |
| `src/renderer/pages/HomePage.tsx`、`AddVideoModal.tsx`、`VideoCard.tsx` | Modify | 批量/入库提示跳过已有字幕数量；海报卡片展示快通道 `检索字幕...` 角标 |
| `tests/video-probe.test.mjs`、`tests/subtitle-filter.test.mjs`、`tests/xunlei-sub.test.mjs`、`tests/workflow-dual-channel.test.mjs` | Create | 单元测试与集成测试（通过 `esbuild` 打包 TS 模块后由 `node --test` 执行） |

---

### Task 1: 本地视频 CID 抽样与毫秒级浮点时长探测 (`video-probe.ts`)

**Files:**
- Create: `src/main/workflow/video-probe.ts`
- Test: `tests/video-probe.test.mjs`

**Interfaces:**
- Consumes: Node.js `fs/promises`, `crypto`, `child_process`, `path`
- Produces:
  - `computeXunleiCid(filePath: string): Promise<string | null>`
  - `probeExactVideoDuration(filePath: string): Promise<number | null>`

- [ ] **Step 1: Write the failing test in `tests/video-probe.test.mjs`**

创建测试文件，构造临时二进制样本文件验证：
1. 小于 `0xF000` (61440B) 文件的 `computeXunleiCid` 等于全文件 SHA1 大写 Hex；
2. 大于 `0xF000`（如 200KB）文件的 `computeXunleiCid` 等于 `0`、`Math.floor(size/3)`、`size - 0x5000` 三段各 20480B 拼接后的 SHA1 大写 Hex；
3. 构造最小合法 MP4（含 `moov > mvhd` v0 `timescale=1000, duration=7183420`）测得 `probeExactVideoDuration` 约等于 `7183.42`（精度误差 `< 0.01s`，未整数舍入）；
4. 构造最小合法 AVI（含 `RIFF...AVI ` 与 `avih` `usec=40000, frames=3000`）测得 `120.0`；
5. 不存在的文件两者均返回 `null` 而不抛异常。

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/video-probe.test.mjs`
Expected: FAIL（`video-probe.ts` 尚未创建）

- [ ] **Step 3: Implement `src/main/workflow/video-probe.ts`**

实现：
- `computeXunleiCid(filePath: string): Promise<string | null>`：使用 `fs.promises.open`，`size < 0xF000` 读全文件，否则三段各读 `0x5000` 送入 `crypto.createHash('sha1')`，返回 `.digest('hex').toUpperCase()`。
- `probeExactVideoDuration(filePath: string): Promise<number | null>`：
  - 按扩展名优先解析容器头：
    - `.mp4/.mov/.m4v/.3gp/.f4v`：遍历顶层 box 找 `moov`（注意支持 `size=1` 的 64 位扩展盒长），再找 `mvhd` 解析 v0/v1 `timescale` 与 `duration` 返回 `duration / timescale`；
    - `.mkv/.webm/.mka`：扫描文件前部（如前 2MB，不够再查末尾）定位 EBML `Segment > Info` (`0x1549A966`)，循环跳过 SeekHead 假命中，解析 `TimecodeScale (0x2AD7B1)`（默认 1000000ns）与 `Duration (0x4489)` 4/8 字节浮点返回秒数；
    - `.avi/.divx`：读前 4096 字节定位 `avih`，计算 `usec * frames / 1e6`。
  - 其他格式或容器头解析返回 `null` 时，回退异步调用 `ffprobe -v quiet -print_format json -show_format <filePath>`，返回未取整的 `parseFloat(data.format.duration)`。

- [ ] **Step 4: Run test to verify it passes**

Run: 使用项目内置 `esbuild`（`node_modules/esbuild`）即时转译运行 `node --test tests/video-probe.test.mjs`
Expected: PASS（全部 5 个用例通过）

- [ ] **Step 5: Verify TypeScript check**

Run: `npx tsc --noEmit`
Expected: 退出码 0，无类型错误

---

### Task 2: 安装 `opencc-js` 并实现 5 层纵深筛选与净化漏斗 (`subtitle-filter.ts`)

**Files:**
- Modify: `package.json`（安装 `opencc-js`）
- Create: `src/main/workflow/subtitle-filter.ts`
- Test: `tests/subtitle-filter.test.mjs`

**Interfaces:**
- Consumes: `opencc-js`
- Produces:
  - `ParsedCode = { prefix: string; num: number; raw: string }`
  - `XunleiRawItem = { cid: string; url: string; ext: 'srt' | 'ass'; name: string; durationSec: number | null; languages: string[]; matchType: 'cid' | 'name' }`
  - `SubtitleCue = { startSec: number; endSec: number; text: string }`
  - `FilterResult = { ok: true; score: number; srtContent: string; cueCount: number; removedAdCount: number; convertedTraditional: boolean; durDiffSec: number | null } | { ok: false; reason: string }`
  - `extractExactCode(text: string): ParsedCode | null`
  - `hasSplitPartTag(text: string): boolean`
  - `prefilterCandidate(item: XunleiRawItem, videoCode: string, videoFilename: string, videoDurationSec: number | null): { ok: true } | { ok: false; reason: string }`
  - `evaluateAndCleanSubtitle(rawBuffer: Buffer, item: XunleiRawItem, videoDurationSec: number | null): FilterResult`

- [ ] **Step 1: Install `opencc-js`**

Run: `npm install opencc-js`
Expected: `package.json` dependencies 新增 `opencc-js`，安装无报错

- [ ] **Step 2: Write the failing tests in `tests/subtitle-filter.test.mjs`**

覆盖 Spec 第 1~5 层及 Review Focus 全部关键边界：
1. **番号边界**：`extractExactCode('SSNI-049.srt')` 与 `SSNI-49` 匹配，绝不匹配 `SSNI-497`；`FC2-PPV-123456` 绝不匹配 `FC2-PPV-1234567`；剥离 `hhd800.com@ABP-123.mp4` 正确得出 `ABP-123`。
2. **分卷与 `-C` 后缀区分**：`hasSplitPartTag('SSNI-497-C.srt') === false`、`hasSplitPartTag('SSNI-497-ch.srt') === false`；`hasSplitPartTag('SSNI-497-CD1.srt') === true`、`hasSplitPartTag('SSNI-497_A.srt') === true`；本地非分卷时 `prefilterCandidate` 淘汰 `CD1`、放行 `-C`。
3. **第 1~2A 层初筛**：
   - `matchType='name'` 差 `1.2s` 淘汰、差 `0.8s` 放行、`durationSec=null` 淘汰；
   - `matchType='cid'` 字幕名含不同番号 `ABP-123.srt` 淘汰；`durationSec=null` 放行至正文复核。
4. **第 2B~2D 层（ASS 转 SRT + 末句越界 + 55% 覆盖率）**：
   - ASS 含 `{\p1}` 绘图指令被丢弃、`\N` 转换行；
   - 末句 `endSec > videoDuration + 2.0` 淘汰；
   - 3600s 视频最后一句在 900s（25% < 55%）判定为半截太监版淘汰。
5. **第 3 层（GB18030 解码 + 零乱码 + 广告剥离 + 双语去日文 + 真中文纯度）**：
   - GB18030 字节流正确解码；含 `\uFFFD` 或 `锟斤拷` 淘汰；
   - 含 2 条「澳门首家线上赌场 xxx.com」广告行被自动删除且 `removedAdCount === 2`，整篇 20 条广告（>15）被一票否决；
   - 中日双语字幕自动剥离假名原文行保留中文行并通过；纯日文/韩文/英文字幕淘汰。
6. **第 4 层（Whisper 复读 + 坏轴 + 密度下限）**：
   - 连续 4 条相同台词（≥2 字）淘汰；
   - 闪现轴 `<0.2s` 占 >10% 或僵尸轴 `>20s` 占 >8% 淘汰；
   - 3600s 视频仅 20 条台词（<35 条/小时）淘汰。
7. **第 5 层（繁转简 + PK 评分）**：
   - 繁体字幕输入（如「這樣太舒服了，不要停下來」）输出简体中文且 `convertedTraditional === true`；
   - `matchType='cid'` 得分高于同质量 `name` 命中，无广告得分高于有广告清理。

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/subtitle-filter.test.mjs`
Expected: FAIL（`subtitle-filter.ts` 尚未创建）

- [ ] **Step 4: Implement `src/main/workflow/subtitle-filter.ts`**

严格按 Spec §5.2 第 1~5 层阈值实现：
- `decodeStrictBuffer(buf)`：依次用 `new TextDecoder(enc, { fatal: true })` 尝试 `utf-8`（先检测并剥离 UTF-8/UTF-16 BOM）、`gb18030`、`big5`；检查 `\uFFFD`、非法控制字符、`锟斤拷`/`烫烫烫`/`[\u00C0-\u00FF]{4,}`。
- `parseAssToCues` 与 `parseSrtToCues`：标准化为有序 `SubtitleCue[]`。
- 广告正则集：匹配赌场/博彩/荷官/裸聊/加微信QQ电报/论坛首发/字幕压制宣传/推广域名等；删除命中行并统计 `removedAdCount`，超过 `15` 条或 `15%` 淘汰。
- 双语剥离与中文纯度：多行 `Cue` 剥离假名占比 `>30%` 的日文行；全篇统计含汉字行 `>=60%`、假名/(汉字+假名) `<8%`、韩文/西里尔 `<2%`。
- Whisper 复读与坏轴检验：连续 ≥4 条相同台词（去标点后 ≥2 字）、单句（≥4 字）占比 `>12%`、超长崩溃句（>120 字）>3 条、闪现 `<0.2s` >10%、僵尸 `>20s` >8%、未闭合 `>60s` >2 条、重叠 `>15%`、600s 以上片子 `<35 条/小时` 或总条数 `<15`。
- `opencc-js` 使用 `OpenCC.Converter({ from: 'tw', to: 'cn' })` 进行字级繁转简（通过对比转换前后汉字变化率判断是否繁体），并按 Spec §5.2 第 5 层公式计算 `qualityScore`，输出标准连续编号 UTF-8 SRT。

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/subtitle-filter.test.mjs`
Expected: PASS（全部用例通过）

---

### Task 3: 迅雷双路并发检索与限流下载编排 (`xunlei-sub.ts`)

**Files:**
- Create: `src/main/workflow/xunlei-sub.ts`
- Test: `tests/xunlei-sub.test.mjs`

**Interfaces:**
- Consumes:
  - `computeXunleiCid`, `probeExactVideoDuration` from `./video-probe`
  - `prefilterCandidate`, `evaluateAndCleanSubtitle`, `XunleiRawItem` from `./subtitle-filter`
  - `resolveEffectiveProxy` from `../utils/proxy`
  - `getExpectedSrtPath` from `./yimu-runner`
- Produces:
  - `XunleiPrecheckResult = { hit: true; outputPath: string; matchType: 'cid' | 'name'; durDiffSec: number | null; cueCount: number; removedAdCount: number; convertedTraditional: boolean; summary: string } | { hit: false; reason: string }`
  - `runXunleiSubtitlePrecheck(video: { code: string; file_path: string }, options?: { signal?: AbortSignal; onLog?: (line: string) => void; httpGet?: HttpGetFn }): Promise<XunleiPrecheckResult>`

- [ ] **Step 1: Write the failing test in `tests/xunlei-sub.test.mjs`**

通过注入 mock `httpGet` 测试：
1. 同时发出 `cid` 与 `name` 两条独立查询，同一字幕 `cid` 去重后保留更高优先级 `matchType='cid'`；
2. 最多只下载 5 条初筛通过候选，且收集到 3 条全通关候选时提前停止下载，最终将 `score` 最高的一条写入目标 `.srt`；
3. 当 `signal` 中途触发 `abort()` 时，立即抛出/返回未命中且**绝不写入目标 `.srt`**；
4. 直连抛出网络错误时自动单次回退尝试代理请求。

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/xunlei-sub.test.mjs`
Expected: FAIL（`xunlei-sub.ts` 尚未创建）

- [ ] **Step 3: Implement `src/main/workflow/xunlei-sub.ts`**

实现：
- `httpGetWithDirectFallback(url, timeoutMs, signal)`：优先 `axios.get(url, { responseType: 'arraybuffer', proxy: false, timeout: timeoutMs, maxContentLength: 5 * 1024 * 1024, signal })`；仅在非 `AbortError` 的网络异常时调用 `resolveEffectiveProxy()` 重试一次。
- `runXunleiSubtitlePrecheck`：
  1. 并行计算 `cid = await computeXunleiCid(video.file_path)` 与 `videoDurationSec = await probeExactVideoDuration(video.file_path)`；
  2. `Promise.allSettled` 并发请求 `?gcid=&cid=${cid}&name=`（若有 `cid`）与 `?gcid=&cid=&name=${encodeURIComponent(query)}`（超时 8s）；
  3. 合并去重、逐条过 `prefilterCandidate` 并按初筛优先级排序（`cid` 优先、时长差越小越前）；
  4. 最多取前 5 条下载正文（超时 10s，上限 5MB），过 `evaluateAndCleanSubtitle`，收集到 3 条通过即早停；
  5. 选出 `score` 最高者，确认 `!signal?.aborted` 后先写临时文件再原子 `renameSync` 为 `getExpectedSrtPath(video.file_path)`，返回结构化 `XunleiPrecheckResult`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/xunlei-sub.test.mjs`
Expected: PASS

---

### Task 4: 类型定义、数据库迁移、配置项与 YiMu 原子替换保护

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/main/database/schema.ts`
- Modify: `src/main/database/workflow-db.ts`
- Modify: `src/main/workflow/workflow-config.ts`
- Modify: `src/main/workflow/yimu-runner.ts`

**Interfaces:**
- Produces in `src/shared/types.ts`:
  - `WorkflowOnlineStatus = 'pending' | 'running' | 'hit' | 'missed' | 'skipped'`
  - `WorkflowSubtitleSource = 'xunlei' | 'yimu' | null`
  - `WorkflowStage` 增加 `'searching'`
  - `WorkflowTask` 增加 `online_status: WorkflowOnlineStatus` 与 `subtitle_source: WorkflowSubtitleSource`
  - `WorkflowGeneralConfig` 增加 `enable_xunlei_precheck: boolean`
  - `EnqueueOptions = { forceYiMu?: boolean }`
  - `EnqueueWorkflowResult = { snapshot: WorkflowSnapshot; enqueuedCount: number; skippedExistingCount: number }`
  - `LocalSubtitleStatus = { exists: boolean; path: string; size: number }`
- Produces in `src/main/database/workflow-db.ts`:
  - `enqueueWorkflowTask(videoId: number, onlineStatus: WorkflowOnlineStatus, statusMessage: string, forceReset?: boolean): WorkflowTask | null`
  - `getNextOnlinePrecheckTasks(limit: number): WorkflowTask[]`
  - `getNextGpuQueuedTask(): WorkflowTask | null`

- [ ] **Step 1: Update `src/shared/types.ts`**

添加上述类型定义并扩展 `WorkflowStage`、`WorkflowTask`、`WorkflowGeneralConfig`。

- [ ] **Step 2: Update `src/main/database/schema.ts` and `src/main/database/workflow-db.ts`**

- `schema.ts`：在 `workflow_tasks` 建表后使用 `addColumnIfNotExists` 增量迁移：
  - `addColumnIfNotExists('workflow_tasks', 'online_status', "TEXT NOT NULL DEFAULT 'missed'")`（存量历史排队任务默认 `'missed'` 直接走 GPU，新插入任务显式传入 `'pending'` 或 `'skipped'`）
  - `addColumnIfNotExists('workflow_tasks', 'subtitle_source', 'TEXT')`
- `workflow-db.ts`：
  - `mapRow` 映射 `online_status` 与 `subtitle_source`；
  - `enqueueWorkflowTask` 支持 `onlineStatus`、`statusMessage` 和 `forceReset`（强制重制时可重置已有排队项为 `skipped`）；
  - 新增 `getNextOnlinePrecheckTasks(limit)` 查询 `online_status = 'pending' AND overall_status IN ('queued', 'paused') ORDER BY id ASC LIMIT ?`；
  - 将原 `getNextQueuedTask()` 升级为 `getNextGpuQueuedTask()`，仅拉取 `overall_status = 'queued' AND online_status IN ('missed', 'skipped') ORDER BY id ASC LIMIT 1`；
  - `recoverInterruptedTasks()` 区分处理：`online_status = 'running'` 的中断任务复位 `online_status = 'pending'`、`current_stage = NULL`；`overall_status = 'running'` 的 GPU 中断任务保持原 `online_status` 复位回 `overall_status = 'queued'`。

- [ ] **Step 3: Update `src/main/workflow/workflow-config.ts` and `src/main/workflow/yimu-runner.ts`**

- `workflow-config.ts`：`DEFAULT_GENERAL_CONFIG` 与 `sanitizeGeneralConfig` 增加 `enable_xunlei_precheck: true`。
- `yimu-runner.ts`：在 `startYiMuRunner` 中检测 `existsSync(outputPath)`：若目标 `.srt` 已存在，将传给 `yimu_cli.py` 的 `--output` 指向同目录临时文件 `<stem>.yimu.tmp.srt`；进程正常退出（`code === 0` 且临时文件非空）时用 `renameSync(tempOutputPath, outputPath)` 原子替换；若 `abort` 或异常退出则清理 `tempOutputPath`，原 `.srt` 毫发无损。

- [ ] **Step 4: Run TypeScript build check**

Run: `npx tsc --noEmit`
Expected: 退出码 0（若下游 `workflow-manager.ts` 等签名尚未同步，在 Task 5 中一并更新后全量通过）

---

### Task 5: 快慢双通道调度器与 IPC 接口 (`workflow-manager.ts` & `workflow-handlers.ts`)

**Files:**
- Modify: `src/main/workflow/workflow-manager.ts`
- Modify: `src/main/ipc/workflow-handlers.ts`
- Test: `tests/workflow-dual-channel.test.mjs`

**Interfaces:**
- Consumes:
  - `runXunleiSubtitlePrecheck` from `./xunlei-sub`
  - `getWorkflowGeneralConfig` from `./workflow-config`
  - `getNextOnlinePrecheckTasks`, `getNextGpuQueuedTask`, `enqueueWorkflowTask`, `updateWorkflowTask` from `../database/workflow-db`
  - `getExpectedSrtPath` from `./yimu-runner`
- Produces:
  - `workflowManager.enqueue(videoIds: number[], options?: EnqueueOptions): EnqueueWorkflowResult`
  - `workflowManager.checkLocalSubtitle(filePath: string): LocalSubtitleStatus`
  - IPC `workflow:enqueue(_, videoIds: number[], options?: EnqueueOptions)` → `EnqueueWorkflowResult`
  - IPC `workflow:checkSubtitle(_, filePath: string)` → `LocalSubtitleStatus`

- [ ] **Step 1: Write unit/integration tests for dual-channel scheduling in `tests/workflow-dual-channel.test.mjs`**

验证以下核心调度行为（可通过抽离纯调度协调器或 mock 依赖测试）：
1. 普通入队时本地已存在非空 `.srt` → `skippedExistingCount === 1`，`enqueuedCount === 0`，不覆盖原文件；
2. `forceYiMu: true` 时即使本地已有 `.srt` → 仍入队且 `online_status === 'skipped'`；
3. GPU 队列处于 `paused` 时新入队任务 → 快通道照常运行：命中则直接变 `done` + `subtitle_source: 'xunlei'`；未命中则变为 `online_status: 'missed'` + `overall_status: 'paused'` 且不启动 GPU；
4. 快通道运行中调用 `cancelTask(taskId)` → 对应 `AbortController.abort()` 被触发且任务标为 `cancelled`。

- [ ] **Step 2: Implement dual-channel scheduling in `src/main/workflow/workflow-manager.ts`**

关键实现点：
- 维护 `private fastControllers = new Map<number, AbortController>()`（最大并发 `FAST_CONCURRENCY = 2`）；
- `enqueue(videoIds, options)`：
  - 若 `!options?.forceYiMu`：检查 `checkLocalSubtitle(video.file_path).exists`（存在且 `size > 0`），命中则 `skippedExistingCount++` 并写一条日志后跳过；
  - 根据 `options?.forceYiMu` 与 `getWorkflowGeneralConfig().enable_xunlei_precheck` 决定初始 `online_status`（`'skipped'` 或 `'pending'`）；
  - 唤醒 `this.scheduleFastPrecheck()` 与 `this.scheduleGpuLoop()`，返回 `{ snapshot, enqueuedCount, skippedExistingCount }`。
- `scheduleFastPrecheck()`：循环拉取可用槽位（`FAST_CONCURRENCY - this.fastControllers.size`），不受 `this.paused` 限制；每个任务置 `online_status = 'running'`, `current_stage = 'searching'`（保持 `overall_status` 不抢占顶部 GPU 主槽位），调用 `runXunleiSubtitlePrecheck`：
  - 命中：置 `online_status = 'hit'`, `subtitle_status = 'done'`, `overall_status = 'done'`, `subtitle_source = 'xunlei'`, `progress = 100`, 广播 `workflow:videoUpdated`；
  - 未命中：置 `online_status = 'missed'`, `current_stage = null`，按 `this.paused` 决定 `overall_status` 为 `'paused'` 或 `'queued'`，并唤醒 `scheduleGpuLoop()`；
  - 取消/异常关闭：`cancelTask` / `cancelByVideoId` / `shutdown` 均中止对应 `fastControllers` 的 `AbortController`。
- `processGpuLoop()`：改为消费 `getNextGpuQueuedTask()`，完成后写入 `subtitle_source: 'yimu'`；`hasActiveTasks()` 同时计入 `fastControllers.size > 0`。
- `retryTask(taskId)`：失败任务重试时，若原本 `online_status === 'missed' | 'skipped'` 保持直走 GPU（不再重复搜已失败的迅雷）。

- [ ] **Step 3: Update `src/main/ipc/workflow-handlers.ts`**

- 更新 `workflow:enqueue` 接收 `(_, videoIds: number[], options?: EnqueueOptions)` 并返回 `workflowManager.enqueue(videoIds, options)`；
- 新增 `workflow:checkSubtitle` 接收 `(_, filePath: string)` 并返回 `workflowManager.checkLocalSubtitle(filePath)`。

- [ ] **Step 4: Run tests and TypeScript check**

Run: `node --test tests/workflow-dual-channel.test.mjs` 与 `npx tsc --noEmit`
Expected: 全部 PASS

---

### Task 6: Preload 透传与前端全链路 UI 接入

**Files:**
- Modify: `src/preload/index.ts`
- Modify: `src/renderer/typings/electron.d.ts`
- Modify: `src/renderer/stores/workflowStore.ts`
- Modify: `src/renderer/components/SettingsModal.tsx`
- Modify: `src/renderer/pages/WorkflowPage.tsx`
- Modify: `src/renderer/pages/DetailPage.tsx`
- Modify: `src/renderer/pages/HomePage.tsx`
- Modify: `src/renderer/components/AddVideoModal.tsx`
- Modify: `src/renderer/components/VideoCard.tsx`

**Interfaces:**
- Consumes: Task 4/5 定义的 IPC 与类型

- [ ] **Step 1: Update Preload, Typings & Zustand Store**

- `src/preload/index.ts` & `src/renderer/typings/electron.d.ts`：
  - `enqueueWorkflow: (videoIds: number[], options?: EnqueueOptions) => Promise<EnqueueWorkflowResult>`
  - `checkSubtitle: (filePath: string) => Promise<LocalSubtitleStatus>`
- `src/renderer/stores/workflowStore.ts`：
  - `enqueue: (videoIds: number[], options?: EnqueueOptions) => Promise<EnqueueWorkflowResult>`（内部调用 `applySnapshot(res.snapshot)` 并返回 `res`）。

- [ ] **Step 2: Update `SettingsModal.tsx`（「队列与托盘」Tab）**

在 `activeTab === 'queue'` 面板中新增复选框控制 `wfGeneral.enable_xunlei_precheck`：
- 标题/文案：`生成字幕前优先检索迅雷现成字幕（严苛时长 ≤1s + 5 层质检，命中秒配跳过显卡）`。

- [ ] **Step 3: Update `WorkflowPage.tsx`**

- `STAGE_LABEL` 增加 `searching: '迅雷字幕严苛预检'`；
- 等待列表（`activeList`）中若 `task.online_status === 'running'`，显示动态高亮标签 `⚡ 迅雷预检中...` 及 `status_message`；
- 已完成列表（`finishedList`）中：
  - 根据 `task.subtitle_source` 渲染来源徽标：`xunlei` → `⚡ 迅雷秒配`（青绿系），`yimu` → `🎙️ 喰译精制`（粉紫系）；
  - 若 `task.overall_status === 'done' && task.subtitle_source === 'xunlei'`，在「清除」按钮旁提供「喰译重制」按钮，点击调用 `enqueue([task.video_id], { forceYiMu: true })`。

- [ ] **Step 4: Update `DetailPage.tsx`, `HomePage.tsx`, `AddVideoModal.tsx`, `VideoCard.tsx`**

- `DetailPage.tsx`：
  - 加载视频与收到 `onWorkflowVideoUpdated`（匹配当前 `videoId`）时调用 `window.api.checkSubtitle(v.file_path)` 更新 `hasLocalSubtitle` 状态；
  - 操作栏：若 `!hasLocalSubtitle`，主按钮显示 `生成中文字幕`（点击普通入队）；若 `hasLocalSubtitle`，显示 `已有字幕 · 强制喰译重制` 按钮（点击调用 `enqueueWorkflow([videoId], { forceYiMu: true })` 并提示「已跳过迅雷，加入喰译强制重制队列」）；
  - 进度提示条在 `activeTask.online_status === 'running'` 时显示 `正在迅雷字幕库严苛检索中...`。
- `HomePage.tsx` & `AddVideoModal.tsx`：
  - 消费 `enqueueWorkflow` 返回的 `{ enqueuedCount, skippedExistingCount }`，在提示文案中清晰反馈（例如批量入队时：`已加入 ${enqueuedCount} 部字幕队列` + 若 `skippedExistingCount > 0` 附加 `（跳过 ${skippedExistingCount} 部已有本地字幕）`）。
- `VideoCard.tsx`：
  - 当 `activeTask.online_status === 'running'` 时角标显示 `⚡ 检索字幕...`。

- [ ] **Step 5: Full Build & Test Verification**

Run:
1. `node --test tests/video-probe.test.mjs tests/subtitle-filter.test.mjs tests/xunlei-sub.test.mjs tests/workflow-dual-channel.test.mjs`
2. `npx tsc --noEmit`
3. `npx electron-vite build`

Expected: 全部单元测试 PASS，TypeScript 类型检查 0 错误，`electron-vite build` 主进程/预加载/渲染进程全部构建成功。
