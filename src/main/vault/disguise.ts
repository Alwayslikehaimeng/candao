import { existsSync, readdirSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { codesMatch, extractExactCode } from '../workflow/subtitle-filter'

// 多级逼真的学习资料子目录池
const STUDY_SUBDIRS: string[] = [
  join('2026考研公共课', '高等数学基础精讲'),
  join('2026考研公共课', '线性代数强化冲刺'),
  join('2026考研公共课', '考研英语一真题解析'),
  join('2026考研公共课', '考研政治核心考点'),
  join('计算机专业课', '数据结构与算法分析'),
  join('计算机专业课', '操作系统原理与实验'),
  join('计算机专业课', 'Python数据分析实战'),
  join('计算机专业课', '计算机网络精讲笔记'),
  join('综合素质与考证', '大学物理实验报告'),
  join('综合素质与考证', '雅思听力与阅读精练')
]

// 逼真的大型文件伪装模板（用于视频本体）
const VIDEO_TITLE_PREFIXES = [
  '2026考研数学一_基础强化班',
  '高等数学上册_同济第七版高清扫描',
  '线性代数辅导讲义_全套录播合集',
  '概率论与数理统计_真题精讲包',
  '考研英语一_历年真题逐句精解',
  '数据结构与算法_408统考核心课程',
  '操作系统原理_内核实验环境镜像',
  'Python数据分析与可视化_工程数据集',
  '计算机组成原理_体系结构课件合集',
  '大学物理下册_电磁学专题精讲',
  'C++现代编程实战_项目源码备份',
  '离散数学与图论_期末冲刺复习包',
  '深度学习与神经网络_训练样本归档',
  '数据库系统概论_SQL调优实训资料',
  '软件工程与设计模式_案例汇编'
]

const VIDEO_CHAPTER_LABELS = [
  '第01讲_极限与连续',
  '第02讲_导数与微分',
  '第03讲_中值定理应用',
  '第04讲_不定积分技巧',
  '第05讲_定积分几何应用',
  '第06讲_多元函数微分',
  '第07讲_二重积分计算',
  '第08讲_无穷级数判别',
  '第09讲_矩阵初等变换',
  '第10讲_特征值与特征向量',
  '第11讲_二次型标准化',
  '第12讲_进程同步与死锁',
  '第13讲_虚拟内存管理',
  '第14讲_树与二叉树遍历',
  '第15讲_图的最短路径算法',
  '第16讲_长难句语法拆解',
  '专题一_历年高频错题精编',
  '专题二_冲刺模拟卷全套解析',
  '综合实验_完整工程归档',
  '阶段测评_高清课件整合版'
]

// 视频伪装扩展名（双击会由压缩软件/PDF/Office/系统直接报格式错误或文件损坏）
const VIDEO_DISGUISE_EXTS = ['.zip', '.rar', '.7z', '.pdf', '.docx', '.pptx', '.iso']

// 逼真的小型文档伪装模板（用于关联字幕文件）
const SUBTITLE_PREFIXES = [
  '随堂笔记与公式汇总',
  '课后习题参考答案',
  '高频考点思维导图',
  '重点难点错题整理',
  '章节知识框架梳理',
  '实验报告撰写模板',
  '核心词汇与短语背诵表',
  '真题演练评分标准',
  '阶段复盘学习清单',
  '考前速记口袋讲义'
]

const SUBTITLE_DISGUISE_EXTS = ['.pdf', '.docx', '.pptx', '.xlsx']

const SUBTITLE_FILE_EXTS = new Set(['.srt', '.ass', '.ssa', '.vtt'])

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

/**
 * 为视频生成一个不冲突的「学习资料」多级伪装完整路径
 */
export function generateDisguisedVideoPath(vaultRootDir: string): string {
  const subdir = pickRandom(STUDY_SUBDIRS)
  const dirPath = join(vaultRootDir, subdir)

  for (let attempt = 0; attempt < 50; attempt++) {
    const prefix = pickRandom(VIDEO_TITLE_PREFIXES)
    const chapter = pickRandom(VIDEO_CHAPTER_LABELS)
    const ext = pickRandom(VIDEO_DISGUISE_EXTS)
    const suffix = attempt === 0 ? '' : `_修订v${attempt + 1}`
    const candidate = join(dirPath, `${prefix}_${chapter}${suffix}${ext}`)
    if (!existsSync(candidate)) {
      return candidate
    }
  }

  // 极端兜底
  const fallbackName = `2026综合复习资料归档_${Date.now().toString(36)}.zip`
  return join(dirPath, fallbackName)
}

/**
 * 为关联字幕生成一个放在同一学习资料子目录下的小型文档伪装路径
 */
export function generateDisguisedSubtitlePath(videoVaultPath: string, index = 0): string {
  const dirPath = dirname(videoVaultPath)

  for (let attempt = 0; attempt < 50; attempt++) {
    const prefix = pickRandom(SUBTITLE_PREFIXES)
    const ext = pickRandom(SUBTITLE_DISGUISE_EXTS)
    const seq = index > 0 ? `_${index + 1}` : ''
    const suffix = attempt === 0 ? '' : `_v${attempt + 1}`
    const candidate = join(dirPath, `${prefix}${seq}${suffix}${ext}`)
    if (!existsSync(candidate)) {
      return candidate
    }
  }

  return join(dirPath, `补充学习讲义_${Date.now().toString(36)}.docx`)
}

/**
 * 发现与目标视频同目录的关联外挂字幕文件（.srt / .ass / .ssa / .vtt）
 * 匹配规则：
 * 1. 字幕文件名以视频 stem 开头（不区分大小写，如 SDMM-181_translated.srt、SDMM-181.srt）
 * 2. 若提供了番号 code，则匹配以 code 开头或包含 code 的同目录字幕文件（例如河北彩花SSIS-560...mp4 匹配 SSIS-560.srt）
 */
export function discoverAssociatedSubtitles(videoFilePath: string, code?: string): string[] {
  const dir = dirname(videoFilePath)
  if (!existsSync(dir)) return []

  const videoStem = basename(videoFilePath, extname(videoFilePath)).trim().toLowerCase()
  const targetParsed = extractExactCode(code || '') || extractExactCode(videoStem)

  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const matched: string[] = []
  for (const name of entries) {
    const ext = extname(name).toLowerCase()
    if (!SUBTITLE_FILE_EXTS.has(ext)) continue
    const stem = basename(name, ext).trim().toLowerCase()

    let isMatch = false
    if (videoStem) {
      if (stem === videoStem) {
        isMatch = true
      } else if (stem.startsWith(videoStem)) {
        // 严格词边界：紧跟字符不能是数字或 ASCII 字母，防止 ABC-1.mp4 误吞 ABC-10.srt
        const nextCh = stem[videoStem.length]
        if (nextCh && !/[a-z0-9]/i.test(nextCh)) {
          isMatch = true
        }
      }
    }
    if (!isMatch && targetParsed) {
      const subParsed = extractExactCode(name)
      if (subParsed && codesMatch(targetParsed, subParsed)) {
        isMatch = true
      }
    }

    if (isMatch) {
      matched.push(join(dir, name))
    }
  }

  // 排序：优先把 translated / final / 精确同名放前面作为默认字幕
  matched.sort((a, b) => {
    const score = (p: string) => {
      const l = basename(p).toLowerCase()
      if (l.includes('translated') || l.includes('zh') || l.includes('final')) return 0
      if (basename(p, extname(p)).toLowerCase() === videoStem) return 1
      return 2
    }
    return score(a) - score(b)
  })

  return matched
}
