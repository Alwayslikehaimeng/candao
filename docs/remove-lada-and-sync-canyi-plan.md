# 喰导 (CanDao) 升级实施计划：彻底移除 Lada 去码代码并无缝对齐新版「喰译」

> **执行说明**：本计划已对 `A:\ai\candao\src` 全库做完 100% 引用扫描。目标是**连根删除所有 Lada 视频去码相关文件、类型、数据库字段、IPC 通道与前端 UI**，将原先繁琐的“字幕+去码双步工作流”彻底瘦身为纯粹高效的**「喰译 (WhisperJAV + Sakura-14B) 后台字幕队列」**，同时修复喰导设置面板尚未识别 `whisper_engine: "whisperjav"` 的覆盖隐患。

---

## 一、全库影响面盘点（共 2 个删除文件 + 15 个精简改造文件）

### 1. 直接物理删除的文件 (`[DELETE]`)
- `A:\ai\candao\src\main\workflow\lada-runner.ts`（Lada CLI 子进程调度、进度解析与原片替换逻辑）
- `A:\ai\candao\src\renderer\components\settings\LadaSettingsPanel.tsx`（设置弹窗中的 Lada 独立设置页）

### 2. 核心防坑与顺手对齐要点
1. **SQLite 存量数据库平滑迁移（防 `NOT NULL` 报错与脏任务残留）**：
   - 用户本地 `%APPDATA%\candao\candao.db` 已存在旧版 `workflow_tasks` 表。在 `schema.ts` 启动时做幂等清理：
     - 删除废弃设置项：`DELETE FROM settings WHERE key = 'lada_config'`；
     - 清理历史上「仅去码（`run_subtitle = 0`）」的无效残留任务：`DELETE FROM workflow_tasks WHERE run_subtitle = 0`；
     - 尝试执行 `ALTER TABLE workflow_tasks DROP COLUMN run_lada` 与 `DROP COLUMN lada_status`（`sql.js` SQLite 3.35+ 支持 `DROP COLUMN`，外包 `try/catch` 幂等保护）。
2. **保护新版「喰译」`config.json` 不被喰导旧设置面板覆盖**：
   - 喰导的 `YiMuSettingsPanel.tsx` 直接读写 `A:\ai\YiMu-Subtitle-Translator\config.json`，但旧代码里 `whisper_engine` 下拉框只有 `auto | cli | py`。必须同步补上 **`whisperjav`（默认首项）** 以及三档预设 `whisperjav_preset`（`ensemble_max` / `anime_single` / `fidelity_single`）与 `whisperjav_use_cache` 开关，并在环境检测条中优先展示 `WhisperJAV 双通引擎: 可用/未找到` 与 `Sakura-14B` 状态。
3. **交互极简化（去掉多余的三选一下拉菜单）**：
   - 移除 Lada 后，详情页（`DetailPage.tsx`）和主页批量工具栏（`HomePage.tsx`）不再需要展开三选一 `Dropdown`（全套 / 仅字幕 / 仅去码），直接变为**一键点击「生成中文字幕（喰译）」**；添加视频弹窗（`AddVideoModal.tsx`）也只保留单一清爽的「自动生成中文字幕（喰译）」复选框。

---

## 二、分模块详细改造清单 (Proposed Changes)

### 阶段一：共享类型与 SQLite 数据层瘦身

#### 1. [MODIFY] `src/shared/types.ts`
- **删除**：`LadaConfig`、`LadaCapabilities` 接口；
- **精简 `WorkflowStage`**：移除 `'restoring' | 'verifying'`，仅保留字幕六阶段 `'transcribing' | 'merging' | 'analyzing' | 'translating' | 'checking' | 'fixing' | null`；
- **精简 `WorkflowTask`**：移除 `run_lada`、`lada_status`、`speed_or_eta`（以及不再需要的 `run_subtitle`，所有队列任务即字幕任务，`subtitle_status` 可精简或直接由 `overall_status` + `current_stage` 表达；为最小化改动风险可保留 `subtitle_status` 或直接统一为单任务状态）；
- **精简 `WorkflowGeneralConfig`**：移除 `default_check_lada`；
- **升级 `YiMuConfig` 与 `YiMuCapabilities`（对齐新版喰译）**：
  - `whisper_engine`: `'whisperjav' | 'auto' | 'cli' | 'py'`
  - 新增可选字段：`whisperjav_exe?: string`、`whisperjav_preset?: 'ensemble_max' | 'anime_single' | 'fidelity_single'`、`whisperjav_use_cache?: boolean`、`whisperjav_cache_dir?: string`、`whisperjav_temp_dir?: string`
  - `YiMuCapabilities` 新增：`whisperjav_available?: boolean`、`whisperjav_exe?: string`

#### 2. [MODIFY] `src/main/database/schema.ts`
- 更新 `CREATE TABLE IF NOT EXISTS workflow_tasks` DDL，去掉 `run_lada`、`lada_status`、`speed_or_eta`；
- 在表创建后追加幂等迁移块：
  ```ts
  try { db.run("DELETE FROM settings WHERE key = 'lada_config'") } catch {}
  try { db.run('DELETE FROM workflow_tasks WHERE run_subtitle = 0') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN run_lada') } catch {}
  try { db.run('ALTER TABLE workflow_tasks DROP COLUMN lada_status') } catch {}
  ```

#### 3. [MODIFY] `src/main/database/workflow-db.ts`
- 移除 `mapRow`、`enqueueWorkflowTask`、`updateWorkflowTask`、`recoverInterruptedTasks` 中所有 `run_lada` / `lada_status` / `speed_or_eta` 读写逻辑；
- `enqueueWorkflowTask(videoId: number)` 简化为单参数：若视频已在队列（`queued` / `paused` / `running`）则直接返回现存任务防重，否则直接插入字幕任务。

---

### 阶段二：主进程工作流引擎、配置探测与 IPC 清理

#### 4. [DELETE] `src/main/workflow/lada-runner.ts`
- 彻底删除该文件。

#### 5. [MODIFY] `src/main/workflow/workflow-config.ts`
- **删除**：`DEFAULT_LADA_CONFIG`、`getLadaConfig`、`saveLadaConfig`、`parseLadaTable`、`probeLadaCapabilities` 及 `LadaConfig`/`LadaCapabilities` 导入；
- `DEFAULT_GENERAL_CONFIG` 移除 `default_check_lada`；
- `DEFAULT_YIMU_CONFIG` 默认值对齐新版喰译（`whisper_engine: 'whisperjav'`, `whisperjav_preset: 'ensemble_max'`, `whisperjav_use_cache: true`, `translation_model: 'sakura-14b-qwen2.5-v1.0:q4km'`, `analysis_model: 'deepseek-flash'`）；
- `probeYiMuCapabilities` 错误兜底返回中补齐 `whisperjav_available: false, whisperjav_exe: ''`。

#### 6. [MODIFY] `src/main/workflow/workflow-manager.ts`
- 移除 `startLadaRunner`、`regeneratePreviewSprite`（原先去码替换视频后才需要重生成雪碧图，纯生成外挂 `.srt` 不改动原视频流无需重抽帧）、`existsSync`/`statSync` 等无用导入；
- `enqueue(videoIds: number[])` 去掉 `options` 参数；
- **删除 `skipStep` 方法**（单步字幕任务只需「取消」和「暂停」，不再有“跳过字幕去跑去码”或“跳过去码”的多步概念）；
- `processLoop()` 彻底删除「阶段 2：Lada 视频去码」整段代码：字幕生成完毕直接将任务进度置为 `100%`、`overall_status: 'done'`、`status_message: '中文字幕生成完成'`，并广播 `workflow:videoUpdated`。
- （可选加分项）新增轻量方法或在 `workflow-handlers.ts` 提供 `workflow:openInCanYi(videoPath?: string)`：一键拉起 `A:\ai\YiMu-Subtitle-Translator\喰译.exe` 方便手动精修字幕。

#### 7. [MODIFY] `src/main/ipc/workflow-handlers.ts` & `src/main/index.ts`
- `workflow-handlers.ts`：
  - 删除 `workflow:getLadaConfig`、`workflow:saveLadaConfig`、`workflow:probeLada`、`workflow:skipStep` 四个 IPC handler；
  - `workflow:enqueue` 签名简化为 `(_, videoIds: number[]) => workflowManager.enqueue(videoIds)`。
- `src/main/index.ts`：
  - 系统托盘气泡提示文案从 `'字幕/去码任务仍在运行...'` 更新为 `'喰译后台字幕任务仍在运行，已最小化到右下角系统托盘。右键托盘可暂停释放显卡或彻底退出。'`

---

### 阶段三：Preload 桥接层与 Zustand 状态库精简

#### 8. [MODIFY] `src/preload/index.ts` & `src/renderer/typings/electron.d.ts`
- 同步删除 `getLadaConfig`、`saveLadaConfig`、`probeLada`、`skipWorkflowStep` 暴露项及 `LadaConfig`/`LadaCapabilities` 类型引用；
- `enqueueWorkflow(videoIds: number[])` 简化为单参数。

#### 9. [MODIFY] `src/renderer/stores/workflowStore.ts`
- 删除 `skipStep` 方法；
- `enqueue: (videoIds: number[]) => Promise<void>` 简化为单参数。

---

### 阶段四：前端页面、卡片角标与设置面板全面焕新

#### 10. [DELETE] `src/renderer/components/settings/LadaSettingsPanel.tsx`
- 彻底删除该文件。

#### 11. [MODIFY] `src/renderer/components/SettingsModal.tsx`
- `SettingsTab` 类型移除 `'lada'`（变为 `'basic' | 'pace' | 'yimu' | 'queue'`）；
- 删除 `LadaSettingsPanel` 导入、`ladaCfg`/`ladaCaps`/`probingLada` 状态、`getLadaConfig()`/`saveLadaConfig()`/`handleProbeLada` 调用以及顶栏「Lada 去码」Tab 按钮与面板渲染；
- 将原「译幕 (YiMu)」Tab 标题更新为 **「喰译字幕」**；
- 「队列与托盘」Tab 中删除「添加视频弹窗默认勾选自动视频去码（Lada）」复选框，并将提示文案中的“译幕 (YiMu) / 去码进度”更新为“喰译 (WhisperJAV + Sakura-14B) 字幕进度”。

#### 12. [MODIFY] `src/renderer/components/settings/YiMuSettingsPanel.tsx`
- 标题与说明更新为 **「喰译 (CanYi) 引擎设置（实时同步 config.json）」**；
- 顶部环境检测状态条优先展示：`WhisperJAV 双通引擎: 可用/未找到` ｜ `CUDA: 可用` ｜ `本机 Ollama: N 个模型`；
- 「01 / 语音转录参数」：
  - `转录引擎` 下拉框新增首项 `<option value="whisperjav">WhisperJAV（双通高精 + 强制对齐，推荐）</option>`；
  - 当 `cfg.whisper_engine === 'whisperjav'` 时，折叠通用 Faster-Whisper 滑块，展示简洁的 **WhisperJAV 质量档位**（`双通旗舰 Qwen3+Anime+强制对齐` / `单通精听 Anime-Whisper` / `单通深挖 Fidelity`）与 **启用日文原稿断点缓存** 开关；切回 `cli` / `py` 时仍展示原有参数；
  - 本地 Ollama 预设默认模型名更新为 `sakura-14b-qwen2.5-v1.0:q4km`。

#### 13. [MODIFY] `src/renderer/pages/WorkflowPage.tsx`
- 页面副标题更新为：`单通道 GPU 串行调度：WhisperJAV 双通高精听写 + DeepSeek 角色分析 + Sakura-14B 本土化精翻`；
- `STAGE_LABEL` 移除 `restoring` / `verifying`，并将 `transcribing` 文案更新为 `'WhisperJAV 语音精听'`；
- 暂停黄条文案移除 `Lada`，更新为 `队列已暂停，后台 WhisperJAV / Ollama 进程已全部释放显卡显存...`；
- 运行中卡片、等待列表、已完成列表全部移除 `Lada 去码` 状态标签、`跳过去码`/`跳过字幕` 按钮及 `speed_or_eta` 显示，界面更加干净紧凑。

#### 14. [MODIFY] `src/renderer/components/AddVideoModal.tsx`、`VideoCard.tsx`、`DetailPage.tsx`、`HomePage.tsx`
- `AddVideoModal.tsx`：删除 `autoLada` 状态与「视频去码 (Lada)」复选框，仅保留「自动生成中文字幕（喰译）」，入库时若勾选则直接调用 `enqueueWorkflow([video.id])`。
- `VideoCard.tsx`：第 323 行海报动态角标去掉 `activeTask.lada_status === 'running'` 分支，运行中统一简洁显示 `<ThunderboltOutlined /> 字幕 {activeTask.progress}%`。
- `DetailPage.tsx`：将原先三选一 `Dropdown` 简化为直接点击按钮 `<ThunderboltOutlined /> 生成中文字幕（喰译）`（点击即 `enqueueWorkflow([videoId])`）。
- `HomePage.tsx`：将批量操作栏的三选一 `Dropdown` 简化为直接点击按钮 `<ThunderboltOutlined /> 批量生成字幕（喰译）`（点击即 `enqueueWorkflow(Array.from(selectedIds))`），并清理不再使用的 `VideoCameraOutlined` / `Dropdown` 导入。

---

## 三、验证与验收计划 (Verification Plan)

1. **全库残留零容忍扫描**：
   - 运行 `Select-String -Path "A:\ai\candao\src\**\*" -Pattern "lada" -CaseSensitive:$false`，确认除数据库迁移里那两句幂等清理旧表数据的 SQL 字符串外，**全库业务代码与类型中 `lada` 出现次数为 0**。
2. **TypeScript 类型检查与构建验证**：
   - 在 `A:\ai\candao` 下运行 `npm run typecheck`（或 `npx tsc --noEmit`）与 `npm run build`（`electron-vite build`），确认主进程、Preload、Renderer 三端 **0 warning / 0 error** 编译通过。
3. **功能与联动手工验收**：
   - 启动喰导，验证存量 `candao.db` 平滑加载无报错；
   - 打开「设置」确认已无 Lada 页签，「喰译字幕」页签点击「检测环境」能正确绿灯显示 `WhisperJAV 双通引擎: 可用` 与 `sakura-14b-qwen2.5-v1.0:q4km`，保存设置不会冲掉 `whisper_engine: "whisperjav"`；
   - 在视频详情页与主页批量模式点击「生成中文字幕（喰译）」，以及在添加视频弹窗勾选自动生成字幕，确认任务正常进入「后台加工队列」、实时回显 WhisperJAV 与 Sakura 进度、点「暂停队列」立即释放显存、完成后进度 100% 且原视频旁生成高质量中文 `.srt`。
