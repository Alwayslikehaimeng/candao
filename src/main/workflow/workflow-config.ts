import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { getSetting, setSetting } from '../database/schema'
import type {
  WorkflowGeneralConfig,
  YiMuConfig,
  YiMuCapabilities
} from '../../shared/types'

const execFileAsync = promisify(execFile)

export const DEFAULT_GENERAL_CONFIG: WorkflowGeneralConfig = {
  yimu_dir: 'A:\\ai\\YiMu-Subtitle-Translator',
  yimu_python_path: 'A:\\ai\\YiMu-Subtitle-Translator\\.venv\\Scripts\\python.exe',
  default_check_subtitle: true,
  close_to_tray_when_busy: true,
  enable_xunlei_precheck: true
}

export const DEFAULT_YIMU_CONFIG: YiMuConfig = {
  analysis_api_key: 'ollama',
  analysis_base_url: 'http://127.0.0.1:11434/v1',
  analysis_model: 'deepseek-flash',
  analysis_extra_headers: '{}',
  analysis_extra_body: '{}',
  translation_api_key: 'ollama',
  translation_base_url: 'http://127.0.0.1:11434/v1',
  translation_model: 'sakura-14b-qwen3-v2.0beta1:q4km',
  translation_extra_headers: '{}',
  translation_extra_body: '{}',
  source_language: 'ja',
  target_language: 'zh-Hans',
  batch_size: 20,
  parallel_batches: 1,
  context_window: 5,
  enable_content_analysis: true,
  sakura_mode: 'auto',
  ollama_auto_manage: true,
  ollama_idle_timeout: 60,
  ollama_exe: '',
  whisper_model: 'large-v2',
  whisper_device: 'cuda',
  whisper_engine: 'whisperjav',
  whisperjav_exe: 'L:\\WhisperJAV\\repo\\.venv\\Scripts\\whisperjav.exe',
  whisperjav_preset: 'ensemble_max',
  whisperjav_use_cache: true,
  whisperjav_cache_dir: 'L:\\WhisperJAV\\cache',
  whisperjav_temp_dir: 'L:\\WhisperJAV\\temp',
  whisper_language: 'ja',
  whisper_vad_filter: true,
  whisper_vad_threshold: 0.35,
  whisper_min_silence_ms: 300,
  whisper_word_timestamps: false,
  whisper_beam_size: 5,
  whisper_ff_mdx_kim2: false,
  whisper_condition_on_prev: false,
  whisper_prompt: '',
  whisper_cli_exe: '',
  whisper_cli_model_dir: '',
  default_prompt: `这是日语视频的语音转文字字幕，可能存在口音、吞音或同音字导致的识别错误，请找出明显的误识别词语。
视频内容是：【复制粘贴视频的标题和简介】`,
  translation_prompt: `你是一个专业的日语成人影视（AV）与对话字幕本土化翻译专家。请将输入的日文字幕翻译为自然、地道、富有情绪张力的简体中文。

必须严格遵守以下规则：
1. 严禁恋爱脑/绿茶味：不要随意使用“人家”、“妹子”等腻歪撒娇称谓（除非剧情明确要求）。
2. 第一人称：大多直接省略主语，必要时根据人设使用“我”、“姐姐”等。
3. 第二人称：根据上下文与人物关系选用“你”、“哥哥”、“大叔”、“主人”、“老师”等，或直接省略。
4. 拟声词与喘息：禁止使用括号注释（如（喘息）），直接转化为自然的中文语气词（如“啊…哈啊…嗯…”）。
5. 地道俚语与尺度标尺（举一反三，拒绝出戏的直译/委婉译）：
   - イク / イっちゃう → 要去了 / 要高潮了 / 要坏掉了
   - 気持ちいい → 好舒服 / 爽死了 / 要化掉了
   - ダメ / やめて（情动语境） → 不行了 / 别这样 / 受不了了
   - 奥まで → 顶到最里面了 / 插得好深
   - 中出し / 出して → 射在里面 / 射进来
   - 舐めて / しゃぶって → 舔我 / 含住
   - もっと / 激しく → 再用力点 / 再激烈点 / 还要
   - 恥ずかしい → 好害羞 / 别看那里
   - 我慢できない → 忍不住了
   - すごい / やばい → 好厉害 / 要不行了 / 太爽了
6. 保持口语紧凑节奏，不添加多余解释、问候或句末标点。`,
  custom_glossary: '',
  merge_enabled: true,
  merge_max_chars: 4,
  enable_auto_asr_correction: true,
  export_mode: 'zh_only',
  min_chinese_chars: 5,
  min_duration: 0.5,
  dedup_min_overlap: 8
}

function sanitizeGeneralConfig(rawObj: Record<string, any>): WorkflowGeneralConfig {
  return {
    yimu_dir: typeof rawObj.yimu_dir === 'string' && rawObj.yimu_dir ? rawObj.yimu_dir : DEFAULT_GENERAL_CONFIG.yimu_dir,
    yimu_python_path:
      typeof rawObj.yimu_python_path === 'string' && rawObj.yimu_python_path
        ? rawObj.yimu_python_path
        : DEFAULT_GENERAL_CONFIG.yimu_python_path,
    default_check_subtitle:
      typeof rawObj.default_check_subtitle === 'boolean'
        ? rawObj.default_check_subtitle
        : DEFAULT_GENERAL_CONFIG.default_check_subtitle,
    close_to_tray_when_busy:
      typeof rawObj.close_to_tray_when_busy === 'boolean'
        ? rawObj.close_to_tray_when_busy
        : DEFAULT_GENERAL_CONFIG.close_to_tray_when_busy,
    enable_xunlei_precheck:
      typeof rawObj.enable_xunlei_precheck === 'boolean'
        ? rawObj.enable_xunlei_precheck
        : DEFAULT_GENERAL_CONFIG.enable_xunlei_precheck
  }
}

export function getWorkflowGeneralConfig(): WorkflowGeneralConfig {
  const raw = getSetting('workflow_general_config')
  if (!raw) return { ...DEFAULT_GENERAL_CONFIG }
  try {
    return sanitizeGeneralConfig(JSON.parse(raw) || {})
  } catch {
    return { ...DEFAULT_GENERAL_CONFIG }
  }
}

export function saveWorkflowGeneralConfig(cfg: Partial<WorkflowGeneralConfig>): WorkflowGeneralConfig {
  const merged = sanitizeGeneralConfig({ ...getWorkflowGeneralConfig(), ...cfg })
  setSetting('workflow_general_config', JSON.stringify(merged))
  return merged
}

export function getYiMuConfigPath(dirOverride?: string): string {
  const dir = dirOverride || getWorkflowGeneralConfig().yimu_dir
  return join(dir, 'config.json')
}

export function getYiMuConfig(): YiMuConfig {
  const configPath = getYiMuConfigPath()
  if (!existsSync(configPath)) {
    return { ...DEFAULT_YIMU_CONFIG }
  }
  try {
    const raw = readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '')
    const saved = JSON.parse(raw)
    const merged: YiMuConfig = { ...DEFAULT_YIMU_CONFIG, ...saved }
    for (const k of [
      'analysis_extra_headers',
      'analysis_extra_body',
      'translation_extra_headers',
      'translation_extra_body'
    ] as const) {
      if (typeof merged[k] === 'object' && merged[k] !== null) {
        merged[k] = JSON.stringify(merged[k], null, 2)
      }
    }
    return merged
  } catch (e) {
    console.error('[YiMuConfig] 读取 config.json 失败:', e)
    return { ...DEFAULT_YIMU_CONFIG }
  }
}

export function saveYiMuConfig(patch: Partial<YiMuConfig>): YiMuConfig {
  const configPath = getYiMuConfigPath()
  let existing: Record<string, any> = {}
  if (existsSync(configPath)) {
    try {
      existing = JSON.parse(readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, ''))
    } catch {}
  }
  const merged: YiMuConfig = { ...DEFAULT_YIMU_CONFIG, ...existing, ...patch }
  writeFileSync(configPath, JSON.stringify(merged, null, 2), 'utf-8')
  return merged
}

export async function probeYiMuCapabilities(
  dirOverride?: string,
  pythonOverride?: string
): Promise<YiMuCapabilities> {
  const general = getWorkflowGeneralConfig()
  const yimuDir = dirOverride || general.yimu_dir
  const pythonExe = pythonOverride || general.yimu_python_path
  const cliScript = join(yimuDir, 'yimu_cli.py')

  if (!existsSync(pythonExe)) {
    return {
      whisperjav_available: false,
      whisperjav_exe: '',
      cli_available: false,
      cli_exe: '',
      cli_model_dir: '',
      cli_models: [],
      ffmpeg_available: false,
      python_available: false,
      cuda_available: false,
      ollama_models: [],
      error: `未找到 Python 解释器: ${pythonExe}`
    }
  }
  if (!existsSync(cliScript)) {
    return {
      whisperjav_available: false,
      whisperjav_exe: '',
      cli_available: false,
      cli_exe: '',
      cli_model_dir: '',
      cli_models: [],
      ffmpeg_available: false,
      python_available: false,
      cuda_available: false,
      ollama_models: [],
      error: `未找到 yimu_cli.py: ${cliScript}`
    }
  }

  try {
    const { stdout } = await execFileAsync(pythonExe, [cliScript, '--check-capabilities'], {
      cwd: yimuDir,
      timeout: 25000,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    })
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('{') && l.endsWith('}'))
    const jsonLine = lines[lines.length - 1]
    if (!jsonLine) {
      throw new Error('未能从 yimu_cli.py 解析能力 JSON')
    }
    return JSON.parse(jsonLine) as YiMuCapabilities
  } catch (e: any) {
    return {
      whisperjav_available: false,
      whisperjav_exe: '',
      cli_available: false,
      cli_exe: '',
      cli_model_dir: '',
      cli_models: [],
      ffmpeg_available: false,
      python_available: false,
      cuda_available: false,
      ollama_models: [],
      error: e?.message || String(e)
    }
  }
}
