# 迅雷现成字幕快慢双通道前置检索与 5 层质检设计文档

- **日期**：2026-12-26
- **状态**：待用户审批
- **关联模块**：`src/main/workflow/`、`src/main/database/`、`src/shared/types.ts`、`src/renderer/pages/WorkflowPage.tsx`、`src/renderer/pages/DetailPage.tsx`、`src/renderer/components/SettingsModal.tsx`

---

## 1. 背景与意图 (Intent & Why)

当前 CanDao 生成中文字幕完全依赖本地「喰译（YiMu）」流水线（`WhisperJAV 双通高精听写 + DeepSeek 角色分析 + Sakura-14B 本土化精翻`），单部视频需要独占 GPU 运行 15~30 分钟。

与此同时，迅雷公开字幕库中已沉淀了大量现成中文字幕，接口响应仅需 `0.2~1 秒` 且零显存开销。但野生字幕库直接检索存在两大核心痛点：
1. **同番号候选泛滥且良莠不齐**：单次常返回 15~30 条结果，混杂不同压制片源、分段版、乱码损坏文件、日文原字、早期劣质 Whisper 复读废稿及论坛/赌场牛皮癣广告。
2. **秒数差即错位**：实战经验表明，本地视频与字幕源之间基本不存在“仅差固定片头广告”的情况——**只要视频总时长存在秒数差（>1 秒），大概率就是不同压制/剪辑源，从第一句台词起就会发生偏移**。

因此，本功能的意图是：**在任务进入重度 GPU 语音转写队列前，通过零显存的快通道去迅雷字幕库做一次「宁缺毋滥」的严苛捞取与净化清洗**——只有物理文件同源或时间轴严丝合缝（≤1.0 秒）且通过全套正文体检的高质量字幕才直接落盘并跳过本地 AI；任何一环存疑则立刻淘汰，无缝交由本地喰译引擎兜底精制。

---

## 2. 目标、非目标与反目标 (Goals, Non-Goals & Anti-Goals)

### 目标 (Goals)
- **快慢双通道不阻塞**：入库自动入队、主页批量入队或详情页点击生成字幕时，任务先进入轻量并发的迅雷预检快通道（0 显存、秒级完成），不阻塞在正在跑 GPU 的慢任务之后；即使慢通道处于「暂停释放显卡」状态，快通道仍可照常秒配现成字幕。
- **双路检索（物理哈希 + 番号）**：同时利用本地视频 60KB 抽样哈希（迅雷 `cid`）与清洗后的标准番号查询迅雷公开接口，准确区分「同物理文件关联命中」与「番号名称命中」。
- **5 层纵深一票否决漏斗**：彻底拦截串台错版、时长偏移（>1.0s）、末句越界、半截太监版、乱码损坏、日/韩/英外语冒充、Whisper 复读机幻觉与闪现/僵尸坏轴。
- **自动净化与繁转简**：对质量达标但首尾带零星论坛/赌场推广的字幕自动手术刀剔除广告行；对繁体中文字幕自动执行字级繁转简，最终统一输出标准 UTF-8（无 BOM）`.srt` 文件。
- **可追溯与一键推翻重制**：队列与详情页清晰标注字幕来源（`迅雷秒配` vs `喰译精制`），并在详情页与队列已完成列表提供「强制喰译重制」入口，允许用户随时跳过迅雷、用本地 AI 覆盖重做。

### 非目标 (Non-Goals)
- **不做多字幕站爬虫聚合**：不接入 SubtitleCat、SubHD、zimuku 等需绕过 Cloudflare 或国内高延迟的网页源，仅对接迅雷公开字幕 JSON 接口（`api-shoulei-ssl.xunlei.com`）。
- **不做人工挑选候选列表弹窗**：走全自动前置拦截，不打断用户批量归档心流。
- **不做音频波形自动调轴**：既然秒数不符即代表不同剪辑源，直接淘汰交给本地喰译，不尝试平移/拉伸时间轴。

### 反目标 / 失败红线 (Anti-Goals)
- **绝不凑合放行偏轴或残次字幕**：宁可漏掉 10 条临界字幕让本地 GPU 跑，也绝不能把一条时间轴错位、半截没翻完或满屏复读乱码的坏字幕当成“已完成”写盘。
- **绝不拖垮磁盘或阻塞主进程 UI**：不得为了算全文件 `gcid` 去通读十几 GB 的视频文件（尤其在机械盘或局域网盘上会卡顿数十秒），只做 60KB 定点抽样计算 `cid`。

---

## 3. 约束条件 (Constraints)

- **技术栈与打包约束**：Electron 32 + TypeScript 主进程原生实现，不依赖外部 Python 环境或额外二进制 `.exe`，保证 `npx electron-vite build` 与 `electron-builder` 打包即用。
- **网络与代理约束**：迅雷接口（`api-shoulei-ssl.xunlei.com`）与字幕 CDN（`subtitle.v.geilijiasu.com` 等）均为国内服务。用户常为抓取 FANZA 开启日本代理，因此迅雷请求必须**优先直连（绕过代理）**，仅在直连网络异常时回退使用 `resolveEffectiveProxy()`。
- **数据库兼容约束**：CanDao 使用 `sql.js`（SQLite），新增表字段必须通过 `schema.ts` 的 `addColumnIfNotExists` 平滑幂等迁移，不能破坏存量 `candao.db`。
- **字幕落盘规范**：输出路径与现有 `getExpectedSrtPath(video.file_path)` 完全一致（视频同目录同名 `.srt`），编码统一为 UTF-8。

---

## 4. 方案权衡与选定架构 (Approaches)

在方案讨论阶段对比了以下路径，用户已拍板选择 **方案一**：

| 方案 | 做法简述 | 权衡取舍 | 结论 |
|---|---|---|---|
| **方案一：主进程原生 TS + 快慢双通道并发预检** | Electron 主进程原生实现迅雷检索与 5 层清洗；任务入队先走并发度为 2 的零显存快通道，命中即直接落盘完成，未命中才排入单通道 GPU 慢队列；GPU 暂停时快通道仍可工作。 | 批量入队 20 部视频时几秒内即可把现成字幕全部下完，无需干等第 1 部跑完 25 分钟显卡；需在 `WorkflowManager` 增加快通道状态流转。 | **已选定** |
| **方案二：主进程原生 TS + 单通道串行第 0 步** | 不拆通道，在现有单通道队列拉起 `startYiMuRunner` 前串行查迅雷。 | 代码改动最少，但批量入队时后续视频被前面慢速 GPU 任务堵死，暂停释放显卡时也无法下现成字幕。 | 放弃 |
| **方案三：塞入外部 YiMu Python 脚本** | 在外部 Python 仓库或独立 CLI exe 中实现。 | 跨仓库耦合、每次冷启动 Python 开销大，且未配置 Python/显卡时无法独立使用。 | 放弃 |

---

## 5. 核心详细设计 (Detailed Design)

### 5.1 本地视频 CID 计算与双路并发检索 (`src/main/workflow/xunlei-Cid.ts` / `xunlei-sub.ts`)

1. **迅雷 60KB 采样 CID 算法（异步非阻塞文件句柄 `fs.promises.open`）**：
   - 获取视频文件字节大小 `size`。
   - 若 `size < 0xF000`（61,440 字节）：读取全部字节计算 SHA1。
   - 若 `size >= 0xF000`：分别读取偏移量 `0`、`Math.floor(size / 3)`、`size - 0x5000` 处各 `0x5000`（20,480 字节）共 60KB 数据，按顺序送入 SHA1，输出 40 位大写 Hex 字符串即为 `cid`。
2. **番号关键词清洗**：
   - 优先使用数据库中已归一化的 `video.code`；同时支持从视频文件名剥离扩展名、`[...] / 【...】` 括号前缀、`xxx.com@` 域名水印与 `_1080p / -4k / -C` 等后缀提取标准番号。
3. **双路独立请求以保留命中来源（`Promise.allSettled`）**：
   - 接口地址：`https://api-shoulei-ssl.xunlei.com/oracle/subtitle`
   - **请求 A（物理同源查询）**：`?gcid=&cid=${cid}&name=` → 返回条目打标 `matchType = 'cid'`。
   - **请求 B（番号关键词查询）**：`?gcid=&cid=&name=${encodeURIComponent(cleanQuery)}` → 返回条目打标 `matchType = 'name'`。
   - 合并结果时以字幕 `scid/cid`（即迅雷返回项中的 `cid` 字段或 `url`）去重；若同一条字幕同时在请求 A 和 B 出现，保留更高优先级的 `matchType = 'cid'`。
   - 只保留 `url` 以 `http://` 或 `https://` 开头且 `ext` 为 `srt`、`ass`、`ssa` 的条目。
4. **本地视频基准时长获取（`[工程决策]` 严禁依赖数据库 `video.duration`）**：
   - 经代码审查确认，现有数据库 `videos.duration` 在入库与爬虫重抓时优先存入了网页标称整分钟数（`分钟 × 60`），且 `src/main/ffprobe/probe.ts` 对时长做了整数 `Math.round`，无法满足 `≤ 1.0s` 的严苛对齐要求。
   - 因此，迅雷预检模块**完全忽略数据库 `video.duration`**（同时不改动现有爬虫/详情页的时长展示逻辑），始终**直接探测本地物理视频文件的毫秒级浮点秒数**：
     1. 优先通过内置轻量二进制容器头解析器（异步读取几 KB 头部信息，耗时 `< 2ms`，零外部依赖）直接解析 `MP4/MOV/M4V`（`moov > mvhd`）、`MKV/WebM`（`EBML Info > TimecodeScale & Duration`）、`AVI`（`avih`）的精确浮点时长；
     2. 对 `.ts / .m2ts / .wmv / .flv` 等其他封装格式，回退调用 `ffprobe` 读取未取整的 `parseFloat(format.duration)`（支持检测系统 `PATH` 及 `YiMu` 目录关联的 `ffprobe`）。
   - 若文件无法读取或均未能测出物理浮点时长，则仅允许 `matchType === 'cid'` 的候选进入后续流程，纯 `name` 搜索直接放弃（防止无时长基准盲猜偏轴）。

---

### 5.2 五层纵深筛选与净化漏斗 (`src/main/workflow/subtitle-filter.ts`)

候选列表先通过 **元数据初筛（第 1~2A 层）** 过滤并按初筛优先级排序，随后最多取前 **5 条** 下载正文（单文件上限 5MB，超时 10s），逐条过 **正文深筛（第 2B~4 层）**，所有通关候选再进入 **第 5 层同台 PK 择优**（最多收集到 3 条全通关优质候选即可提前停止下载，节省网络请求）。

#### 第 1 层：身份与防串台关（元数据级）
- **番号边界精确解析**：编写标准番号提取器，将文件名中的番号解析为 `{ prefix: 'SSNI', num: 497 }`（数字去除前导零比较，杜绝 `SSNI-49` 匹配 `SSNI-497` 或 `IPX-123` 匹配 `IPX-1234`）。
  - 对于 `FC2-PPV-1234567` 类型，提取 `FC2` + 数字编号精确比对。
- **CID 命中防挂错校验**：即使 `matchType === 'cid'`，若字幕 `name` 中能解析出明确的番号，且与当前视频番号不一致（例如看 A 片挂错了 B 片字幕），**一票否决**。
- **Name 命中强制番号一致**：若 `matchType === 'name'`，字幕 `name` 中必须包含与当前视频完全一致的番号（字母前缀 + 数值完全相等），否则（如哈希乱码名 `306F339D...srt` 或其他番号）**一票否决**。
- **分段/分卷标记拦截**：检测字幕 `name` 是否含分卷后缀（如 `CD1/CD2`、`Part1/Part2`、`Disk1`、`[A]/[B]`、`-A.srt/-B.srt`、`_1.srt/_2.srt` 等——注意排除 `-C` / `-ch` 等中文字幕常规标记）。除非本地视频原文件名本身也带有对应分卷标记，否则**一票否决**。

#### 第 2 层：时间轴物理对齐与防“太监版”（元数据 + 正文级）
- **2A. 接口时长严卡 `≤ 1.0 秒`**：
  - 迅雷返回 `subDuration = item.duration / 1000`（秒）。
  - 若 `matchType === 'name'`：`subDuration <= 0` 或 `Math.abs(videoDuration - subDuration) > 1.0` → **一票否决**。
  - 若 `matchType === 'cid'`：若 `subDuration > 0` 且 `Math.abs(videoDuration - subDuration) > 2.0`（说明同 CID 下关联了异常剪辑轴）→ **一票否决**；若 `subDuration === 0` 允许进入正文时间轴复核。
- **2B. 正文解析与格式归一化**：
  - 若源格式为 `ass` / `ssa`：仅提取 `[Events]` 下 `Dialogue:` 行，丢弃含矢量绘图指令 `{\...\p1...}` 的图形特效行，剥离 `{...}` ASS 样式标签，`\N`/`\n` 转为换行，转换时间戳为 SRT 标准毫秒。
  - 统一解析出结构化条目数组 `Cue[] = { startSec, endSec, text }`（过滤空文本与 `endSec <= startSec` 的无效行，按 `startSec` 稳定排序）。
- **2C. 末句越界一票否决**：
  - 若存在本地视频时长 `videoDuration > 0`，检查有效台词最后一句：`lastCue.endSec > videoDuration + 2.0`（允许片尾黑屏最多 2s 容差，超出说明实际是更长片源的时间轴）→ **一票否决**。
- **2D. 防“半截太监版”覆盖率检查**：
  - 若 `videoDuration >= 300`（5 分钟以上正片），要求最后一条有效中文台词的 `endSec >= videoDuration * 0.55`（至少覆盖到全片 55% 以后，拦截只翻了开头十几分钟剧情就弃坑的半成品）→ 否则**一票否决**。

#### 第 3 层：编码零损坏、广告剥离与真·中文纯度关（正文级）
- **3A. 严格编码探测与零乱码容忍**：
  - 按顺序尝试严格解码（`fatal: true`）：`UTF-8 (去 BOM)` → `UTF-16LE / UTF-16BE (按 BOM)` → `GB18030` → `Big5`。全部无法无损解码则淘汰。
  - 解码后文本若包含 Unicode 替换符 `\uFFFD`、控制乱码字符（除 `\r\n\t` 外的 `0x00-0x1F`），或命中典型二次错码词特征（如 `锟斤拷`、`烫烫烫`、连续 4 个以上拉丁扩展乱码字符 `[\u00C0-\u00FF]{4,}`）→ **一票否决**。
- **3B. 牛皮癣广告行手术刀剥离（用户已确认：自动删除广告行留用正文）**：
  - 识别常见野生字幕植入广告行正则特征（如：`澳门.*赌场`、`威尼斯人`、`太阳城`、`新葡京`、`博彩`、`荷官`、`裸聊`、`加微信/QQ/TG/电报`、`首发.*论坛`、`字幕由.*整理/压制/提供`、含常见推广域名后缀 `[a-z0-9-]+\.(com|net|org|cc|tv|me|xyz|vip|top|club|pw|la|info)\b` 的宣传行等）。
  - 命中的单条 `Cue` 直接删除并记录 `removedAdCount`。
  - **防重度广告刷屏盘**：若单份字幕被剥离的广告条目 `removedAdCount > 15` 或占原总条数 `> 15%`（说明整篇被恶意刷屏篡改），**一票否决**。
- **3C. 双语剥离与真·中文纯度硬门槛**：
  - 若单条 `Cue` 为多行文本（如中日双语字幕：一行中文 + 一行纯日文假名句），自动剥离其中**含日文假名且假名占比 > 30%** 的原文行，保留中文译文行。
  - 对全篇清理后的台词统计字符与行分布：
    - **含中文汉字（`\u4E00-\u9FFF`）的台词条数占比**必须 `>= 60%`（允许少量纯数字/拟声标点短句，但主体必须是汉字句）；
    - **日文平片假名（`\u3040-\u30FF`）总字数 / (汉字总字数 + 假名总字数)** 必须 `< 8%`（彻底拦住纯日文字幕或漏翻一半的半日文字幕）；
    - **韩文谚文（`\uAC00-\uD7AF`）或西里尔字母（`\u0400-\u04FF`）占总有效字符比**必须 `< 2%`。
    - 任一不满足 → **一票否决**。

#### 第 4 层：野生劣质 AI 幻觉与坏轴拦截关（正文级）
- **4A. 拦截 Whisper 复读机幻觉**：
  - 将每条台词去除标点空白后归一化比对：若出现**连续 4 条及以上完全相同且字数 ≥ 2 的台词**（排除常见单字语气词如“啊”“嗯”，重点抓“谢谢观看”“请订阅”“好舒服好舒服”连续刷屏死循环），或某一条相同台词（≥ 4 字）在全片重复占总条数 `> 12%` → **一票否决**。
  - 单条台词长度异常（单条 `> 120` 字符未断句的崩溃长文本超过 3 条）→ **一票否决**。
- **4B. 拦截闪现轴、僵尸轴与时间轴错乱**：
  - 统计每条 `Cue` 的持续时间 `dur = endSec - startSec`：
    - 闪现轴（`dur < 0.2s`）占比 `> 10%` → **一票否决**；
    - 僵尸长轴（`dur > 20.0s`）占比 `> 8%` 或单条出现 `> 60.0s` 的未闭合坏轴（超过 2 条）→ **一票否决**；
    - 时间轴重叠（下一条 `startSec < 上一条 endSec - 0.5s` 的非双语对话冲突）占比 `> 15%` → **一票否决**。
- **4C. 有效台词密度下限**：
  - 若 `videoDuration >= 600`（10 分钟以上）：折算每小时有效中文台词数 `cuesPerHour = validCues.length / (videoDuration / 3600)`。
  - 若 `cuesPerHour < 35`（例如 2 小时视频不到 70 句词，远低于正常作品台词量，极可能是漏翻严重的残次稿）或总条数 `< 15` → **一票否决**，交由本地喰译双通精听。

#### 第 5 层：多候选同台 PK 择优与繁转简落盘
- 对所有通过第 1~4 层的候选计算综合质量分 `qualityScore`：
  1. **来源权重**：`matchType === 'cid'` (`+100`) > `matchType === 'name'` (`+0`)；
  2. **时长贴合度**：`10 - Math.abs(videoDuration - subDuration) * 10`（差 0.0s 得 `+10`，差 1.0s 得 `0`）；
  3. **原生简繁偏好**：繁体字特征率低（原生简体）得 `+15`（避免不必要的繁转简轻微误差）；
  4. **阅读舒适度**：单句时长落在 `[0.8s, 5.5s]` 黄金阅读区间的条目占比 `× 30`（最高 `+30`）；
  5. **完整度与纯净度**：按全片 10 等分时间桶统计有台词覆盖的桶数量 `× 3`（首尾中段分布越均匀分越高，最高 `+30`），每剥离 1 条广告扣 `-2` 分。
- 选出最高分冠军候选后：
  - **自动繁转简（用户已确认）**：引入纯 JS 依赖 `opencc-js`，使用字级/港台转简体转换器（`Converter({ from: 'tw', to: 'cn' })`）将繁体字统一转换为自然简体中文（若原本已是简体则无损通过）。
  - 重新按 `1..N` 连续编号格式化为标准 SRT（时间戳格式 `HH:MM:SS,mmm --> HH:MM:SS,mmm`），以 UTF-8 写入 `<视频同目录>/<视频同名>.srt`。

---

### 5.3 快慢双通道队列调度与状态模型 (`workflow-db.ts` & `workflow-manager.ts`)

#### 数据库 Schema 增量迁移 (`src/main/database/schema.ts`)
在 `workflow_tasks` 表通过 `addColumnIfNotExists` 新增 2 列：
- `online_status TEXT NOT NULL DEFAULT 'pending'`
  - 取值：`'pending'`（待迅雷预检） | `'running'`（迅雷预检中） | `'hit'`（迅雷命中完成） | `'missed'`（未命中转入 GPU 队列） | `'skipped'`（跳过预检直走 GPU）
- `subtitle_source TEXT`
  - 取值：`NULL` | `'xunlei'` | `'yimu'`

同时扩展 `WorkflowStage` 类型增加 `'searching'`（`迅雷字幕严苛预检`）。

#### 双通道并发流转规则 (`WorkflowManager`)
1. **入队方法签名扩展与既有 `.srt` 保护**：`enqueue(videoIds: number[], options?: { forceYiMu?: boolean })`
   - **既有本地 `.srt` 默认保护（用户已确认）**：在普通入队（`!options?.forceYiMu`，含入库自动入队、主页批量入队）时，前置检查 `getExpectedSrtPath(video.file_path)` 是否已存在且非空（`size > 0`）。若已存在，**默认直接跳过入队**，保护原盘自带外挂字幕或此前已生成的精制字幕不被误覆盖（返回或日志记录跳过信息供前端提示，如“已入队 X 部，跳过 Y 部已有本地字幕视频”）。
   - 普通入队（本地尚无 `.srt` 时）：
     - 若全局配置 `enable_xunlei_precheck === true`：`online_status = 'pending'`，`status_message = '等待迅雷字幕预检...'`。
     - 若全局配置 `enable_xunlei_precheck === false`：`online_status = 'skipped'`，`status_message = '等待排队中...'`。
   - **强制喰译重制（`forceYiMu: true`）与原子替换保护（`[工程决策]`）**：
     - 忽略既有 `.srt` 跳过规则，直接创建（或重置现有排队项为）`online_status = 'skipped'`、`overall_status = 'queued'`、`subtitle_status = 'pending'`、`status_message = '已指定强制喰译重制，等待 GPU 队列...'`，直奔慢通道。
     - `[工程决策]` `startYiMuRunner` 执行时若目标 `<stem>.srt` 已存在，先将输出路径指向同目录临时文件 `<stem>.yimu.tmp.srt`，待 `YiMu` 进程正常完成（`code === 0` 且文件非空）后再原子替换 `<stem>.srt`；若中途被暂停或取消则仅清理临时文件，确保重制未完成前旧字幕不会丢失。
2. **快通道（`fastPrecheckLoop`，最大并发 = 2）**：
   - 独立于 `this.paused`（GPU 暂停开关不会冻结快通道！）。
   - 扫描 `online_status = 'pending' AND overall_status IN ('queued', 'paused')` 的任务。
   - 执行预检时：保持 `overall_status` 不抢占慢通道唯一的 `'running'` 主槽位（避免顶掉顶部正在跑 GPU 的大进度卡片），将 `online_status = 'running'`、`current_stage = 'searching'`、`status_message = '正在迅雷字幕库检索与 5 层质检...'` 并广播快照。
   - **若命中并落盘 `.srt`**：
     - 更新 `online_status = 'hit'`、`subtitle_status = 'done'`、`overall_status = 'done'`、`subtitle_source = 'xunlei'`、`current_stage = null`、`progress = 100`、`status_message = '迅雷严苛匹配命中（已净化落盘）'`；
     - 输出详细日志（如 `[迅雷预检] SSNI-497 命中同源/精确时长字幕 (误差 0.1s, 682 条台词, 剔除 1 条广告)，已跳过 GPU 生成`）；
     - 触发 `workflow:videoUpdated` 通知渲染进程刷新详情页字幕状态。
   - **若未命中（无结果或全部被 5 层漏斗淘汰）**：
     - 更新 `online_status = 'missed'`、`current_stage = null`；
     - 若当前 GPU 队列已暂停（`this.paused === true`）：设为 `overall_status = 'paused'`，`status_message = '迅雷未命中达标字幕，队列已暂停（恢复后自动喰译）'`；
     - 若当前 GPU 队列未暂停：设为 `overall_status = 'queued'`，`status_message = '迅雷未命中达标字幕，排队等待喰译 GPU 生成...'`，并唤醒慢通道 `scheduleGpuLoop()`。
   - **取消支持**：每个快通道任务绑定 `AbortController`，用户在队列页点「移除/取消」时立即中止网络请求且不写文件。
3. **慢通道（`processGpuLoop`，最大并发 = 1，受 `this.paused` 控制）**：
   - 仅拉取 `overall_status = 'queued' AND online_status IN ('missed', 'skipped')` 的任务启动 `startYiMuRunner`。
   - 完成后标记 `subtitle_source = 'yimu'`。
4. **异常中断恢复（`recoverInterruptedTasks`）**：
   - 软件重启时，若存在 `online_status = 'running'` 的中断预检任务，自动重置回 `online_status = 'pending'` 重新走快通道；若 `online_status` 已是 `'missed' | 'skipped'` 的中断 GPU 任务，保持 `online_status` 不变直接回 `'queued'` 等慢通道，避免重复请求迅雷。

---

### 5.4 前端 UI 与配置交互变更

1. **通用配置开关 (`WorkflowGeneralConfig` & `SettingsModal.tsx`「队列与托盘」Tab)**：
   - 新增 `enable_xunlei_precheck: boolean`（默认 `true`）：
     - 文案：`生成字幕前优先检索迅雷现成字幕（严苛时长 ≤1s + 5 层质检，命中直接秒配跳过显卡）`。
2. **后台字幕队列页 (`WorkflowPage.tsx`)**：
   - 等待列表中 `online_status === 'running'` 的任务显示动态提示标签 `⚡ 迅雷严苛预检中...`。
   - 已完成列表中根据 `subtitle_source` 渲染来源徽标：`⚡ 迅雷秒配` 或 `🎙️ 喰译精制`。
   - 对 `subtitle_source === 'xunlei'` 的已完成任务，在「清除」按钮旁提供 **「喰译重制」** 按钮（点击调用 `enqueue([task.video_id], { forceYiMu: true })`）。
3. **视频详情页 (`DetailPage.tsx`) & 海报卡片 (`VideoCard.tsx`)**：
   - 主进程新增轻量接口 `video:checkSubtitle(filePath)`（或随详情返回本地同名 `.srt` 是否存在及条数概览）。
   - 详情页操作栏：
     - 当本地尚无 `.srt` 时：显示 `生成中文字幕`（默认走“先迅雷预检、未中转喰译”）；
     - 当本地已有 `.srt` 时：显示状态标识（如 `已有本地字幕`）并提供 **「强制喰译重制」** 按钮（`forceYiMu: true`，二次确认或直接入队覆盖重制，防止满意现成字幕时误触，若用户主动点重制则跳过迅雷直接进 GPU 队列）。
   - 海报卡片角标（`VideoCard.tsx`）：当任务处于快通道 `online_status === 'running'` 时显示 `⚡ 检索字幕...`。

---

## 6. 留给实施阶段自行决定的细节 (Left to the Builder)

- 广告词黑名单正则表达式的具体词条组织与单元测试样本集构造。
- `opencc-js` 具体导入子模块（如 `opencc-js/cn2t` / `t2cn` 按需引入以减小打包体积）的写法。
- HTTP 请求超时与重试细节（建议迅雷 API 查询超时 8s，字幕文件下载超时 10s，直连失败时单次回退系统代理）。
- UI 徽标的具体配色微调（遵循现有 `candao.css` 魅魔粉主题色系）。
