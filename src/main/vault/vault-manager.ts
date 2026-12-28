import { BrowserWindow } from 'electron'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, dirname, extname, isAbsolute, join, parse, relative } from 'path'
import { createHash } from 'crypto'
import { getDb, getSetting, saveDatabase, setSetting } from '../database/schema'
import { queryAll, queryOne } from '../database/db-helpers'
import {
  computeCryptoLayout,
  computeDecryptedXunleiCid,
  decryptManifestJson,
  encryptManifestJson,
  generateMasterKeyHex,
  generateRandomIvHex,
  transformSmallFileInPlace,
  transformVideoInPlace,
  transformVideoToFile
} from './crypto'
import {
  discoverAssociatedSubtitles,
  generateDisguisedSubtitlePath,
  generateDisguisedVideoPath
} from './disguise'
import {
  hideAndLockManifest,
  isNtfsDrive,
  lockDirectory,
  lockFile,
  unlockDirectory,
  unlockFile,
  withUnlockedDirectory
} from './windows-acl'
import { vaultStreamServer, type StreamSubtitleEntry } from './stream-server'
import type {
  VaultBatchProgress,
  VaultConfig,
  VaultOperationResult,
  VaultRecoverResult,
  VaultStats
} from '../../shared/types'

const CONFIG_KEY = 'vault_config'
const MASTER_KEY_SETTING = 'vault_master_key'
const MANIFEST_FILENAME = '.candao_vault_index.dat'
// 用于保护隐藏恢复清单（让软件重装后免密即可识别恢复，同时外部打开为不可读二进制密文）
const MANIFEST_WRAP_KEY = createHash('sha256')
  .update('candao-vault-manifest-recovery-v1::com.candao.app')
  .digest()

export const DEFAULT_VAULT_CONFIG: VaultConfig = {
  enabled: false,
  autoEncryptOnAdd: true,
  vaultRootDir: 'X:\\学习资料',
  aclProtectEnabled: true
}

export interface VideoVaultRecord {
  video_id: number
  encrypted: number
  vault_path: string
  original_path: string
  original_filename: string
  original_ext: string
  file_size: number
  iv_hex: string
  head_size: number
  tail_size: number
  encrypted_at: string
}

export interface VideoSubtitleRecord {
  id: number
  video_id: number
  vault_path: string
  original_filename: string
  original_ext: string
  iv_hex: string
  file_size: number
  is_default: number
  created_at: string
}

interface RecoveryManifestPayload {
  version: 1
  masterKeyHex: string
  updatedAt: string
  vaultRootDir: string
  entries: {
    code: string
    vaultRelPath: string
    originalPath: string
    originalFilename: string
    originalExt: string
    fileSize: number
    ivHex: string
    headSize: number
    tailSize: number
    subtitles: {
      vaultRelPath: string
      originalFilename: string
      originalExt: string
      ivHex: string
      fileSize: number
    }[]
  }[]
}

let currentConfig: VaultConfig = { ...DEFAULT_VAULT_CONFIG }
let masterKeyBuf: Buffer | null = null
let masterKeyHex = ''
let batchState: VaultBatchProgress = {
  running: false,
  action: null,
  total: 0,
  done: 0,
  failed: 0,
  currentCode: '',
  errors: []
}

function isSameDrive(a: string, b: string): boolean {
  return parse(a).root.toLowerCase() === parse(b).root.toLowerCase()
}

function writeVaultJournal(videoId: number, op: 'encrypt' | 'decrypt', filePath: string, ivHex: string, headSize: number, tailSize: number): number {
  const db = getDb()
  db.run(
    `INSERT INTO vault_journal (video_id, op, file_path, iv_hex, head_size, tail_size) VALUES (?, ?, ?, ?, ?, ?)`,
    [videoId, op, filePath, ivHex, headSize, tailSize]
  )
  const row = queryOne<{ id: number }>('SELECT last_insert_rowid() as id')
  saveDatabase(true)
  return row?.id || 0
}

function clearVaultJournal(journalId: number): void {
  if (!journalId) return
  try {
    getDb().run('DELETE FROM vault_journal WHERE id = ?', [journalId])
    saveDatabase(true)
  } catch {}
}

/** 启动时检测上次进程崩溃遗留的同盘原地加解密事务日志并对称回滚 */
function recoverVaultJournal(): void {
  if (!masterKeyBuf) return
  const rows = queryAll<{
    id: number
    video_id: number
    op: string
    file_path: string
    iv_hex: string
    head_size: number
    tail_size: number
  }>('SELECT * FROM vault_journal ORDER BY id DESC')
  for (const row of rows) {
    try {
      if (row.file_path && existsSync(row.file_path)) {
        unlockFile(row.file_path)
        transformVideoInPlace(
          row.file_path,
          masterKeyBuf,
          Buffer.from(row.iv_hex, 'hex'),
          row.head_size,
          row.tail_size
        )
        console.warn(`[Vault] 已从崩溃事务日志对称回滚文件: ${row.file_path}`)
      }
    } catch (err) {
      console.error('[Vault] 回滚事务日志失败:', row.id, err)
    } finally {
      clearVaultJournal(row.id)
    }
  }
}

function normalizeConfig(raw: Partial<VaultConfig> | null | undefined): VaultConfig {
  const src = raw || {}
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_VAULT_CONFIG.enabled,
    autoEncryptOnAdd:
      typeof src.autoEncryptOnAdd === 'boolean'
        ? src.autoEncryptOnAdd
        : DEFAULT_VAULT_CONFIG.autoEncryptOnAdd,
    vaultRootDir:
      typeof src.vaultRootDir === 'string' && src.vaultRootDir.trim()
        ? src.vaultRootDir.trim()
        : DEFAULT_VAULT_CONFIG.vaultRootDir,
    aclProtectEnabled:
      typeof src.aclProtectEnabled === 'boolean'
        ? src.aclProtectEnabled
        : DEFAULT_VAULT_CONFIG.aclProtectEnabled
  }
}

function broadcastBatchProgress(): void {
  const snapshot: VaultBatchProgress = { ...batchState, errors: [...batchState.errors] }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('vault:batchProgress', snapshot)
    }
  }
}

function ensureDirChain(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true })
  }
}

/**
 * 移动文件：同盘直接 renameSync（毫秒级零拷贝），跨盘则复制后删除源文件
 */
function moveFileFast(srcPath: string, destPath: string): void {
  ensureDirChain(dirname(destPath))
  const srcRoot = parse(srcPath).root.toLowerCase()
  const destRoot = parse(destPath).root.toLowerCase()
  if (srcRoot === destRoot) {
    renameSync(srcPath, destPath)
    return
  }
  copyFileSync(srcPath, destPath)
  unlinkSync(srcPath)
}

/**
 * 若伪装子目录已空，向上清理空子目录（严格路径边界，绝不逃逸或删除 vaultRootDir 本身）
 */
function cleanupEmptyVaultDirs(startDir: string, vaultRootDir: string): void {
  const rootNorm = vaultRootDir.replace(/[\\/]+$/, '').toLowerCase()
  let cur = startDir
  for (let depth = 0; depth < 5; depth++) {
    const rel = relative(vaultRootDir, cur)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) break
    if (!existsSync(cur)) break
    try {
      const items = readdirSync(cur)
      if (items.length > 0) break
      const parent = dirname(cur)
      unlockDirectory(parent)
      unlockDirectory(cur)
      rmdirSync(cur)
      if (currentConfig.aclProtectEnabled && parent.replace(/[\\/]+$/, '').toLowerCase() !== rootNorm) {
        lockDirectory(parent, true)
      }
      cur = parent
    } catch {
      break
    }
  }
}

/**
 * 同步写入隐藏恢复清单到保险库根目录（重装系统免密恢复保障）
 */
function syncRecoveryManifest(): void {
  const rootDir = currentConfig.vaultRootDir
  if (!rootDir || !masterKeyHex) return

  try {
    ensureDirChain(rootDir)
    const rows = queryAll<VideoVaultRecord & { code: string }>(
      `SELECT vv.*, v.code FROM video_vault vv
       JOIN videos v ON v.id = vv.video_id
       WHERE vv.encrypted = 1
       ORDER BY vv.video_id ASC`
    )

    const entries = rows.map((row) => {
      const subs = getVaultSubtitles(row.video_id)
      return {
        code: row.code,
        vaultRelPath: relative(rootDir, row.vault_path),
        originalPath: row.original_path,
        originalFilename: row.original_filename,
        originalExt: row.original_ext,
        fileSize: row.file_size,
        ivHex: row.iv_hex,
        headSize: row.head_size,
        tailSize: row.tail_size,
        subtitles: subs.map((s) => ({
          vaultRelPath: relative(rootDir, s.vault_path),
          originalFilename: s.original_filename,
          originalExt: s.original_ext,
          ivHex: s.iv_hex,
          fileSize: s.file_size
        }))
      }
    })

    const payload: RecoveryManifestPayload = {
      version: 1,
      masterKeyHex,
      updatedAt: new Date().toISOString(),
      vaultRootDir: rootDir,
      entries
    }

    const manifestPath = join(rootDir, MANIFEST_FILENAME)
    const enableAcl = currentConfig.aclProtectEnabled && isNtfsDrive(rootDir)
    if (existsSync(manifestPath)) {
      unlockFile(manifestPath)
    }
    const blob = encryptManifestJson(payload, MANIFEST_WRAP_KEY)
    writeFileSync(manifestPath, blob)
    hideAndLockManifest(manifestPath, enableAcl)
  } catch (err: any) {
    console.warn('[Vault] 同步隐藏恢复清单失败:', err?.message || err)
  }
}

export async function initVault(): Promise<void> {
  // 1. 加载配置
  const savedCfg = getSetting(CONFIG_KEY)
  if (savedCfg) {
    try {
      currentConfig = normalizeConfig(JSON.parse(savedCfg))
    } catch {
      currentConfig = { ...DEFAULT_VAULT_CONFIG }
    }
  } else {
    currentConfig = { ...DEFAULT_VAULT_CONFIG }
  }

  // 2. 加载或自动生成随机主密钥（免密日常使用）
  let keyHex = getSetting(MASTER_KEY_SETTING) || ''
  if (!/^[a-f0-9]{64}$/i.test(keyHex)) {
    keyHex = generateMasterKeyHex()
    setSetting(MASTER_KEY_SETTING, keyHex)
  }
  masterKeyHex = keyHex
  masterKeyBuf = Buffer.from(keyHex, 'hex')

  // 3. 绑定主密钥并检查上次崩溃事务日志；流服务按需懒启动（有加密视频时才起端口）
  vaultStreamServer.setMasterKey(masterKeyBuf)
  recoverVaultJournal()
  const encRow = queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM video_vault WHERE encrypted = 1')
  if ((encRow?.cnt || 0) > 0) {
    try {
      await vaultStreamServer.start()
    } catch (err) {
      console.error('[Vault] 启动本地解密流服务失败:', err)
    }
  }
}

export async function ensureVaultStreamStarted(): Promise<number | null> {
  if (vaultStreamServer.getPort() !== null) return vaultStreamServer.getPort()
  if (!masterKeyBuf) return null
  vaultStreamServer.setMasterKey(masterKeyBuf)
  return vaultStreamServer.start()
}

export function shutdownVault(): void {
  vaultStreamServer.stop()
}

export function getVaultConfig(): VaultConfig {
  return { ...currentConfig }
}

export function saveVaultConfig(patch: Partial<VaultConfig>): VaultConfig {
  currentConfig = normalizeConfig({ ...currentConfig, ...patch })
  setSetting(CONFIG_KEY, JSON.stringify(currentConfig))
  return { ...currentConfig }
}

export function getVaultRecord(videoId: number): VideoVaultRecord | null {
  return queryOne<VideoVaultRecord>(
    'SELECT * FROM video_vault WHERE video_id = ? AND encrypted = 1',
    [videoId]
  )
}

export function getVaultRecordByPath(filePath: string): VideoVaultRecord | null {
  if (!filePath) return null
  return queryOne<VideoVaultRecord>(
    'SELECT * FROM video_vault WHERE vault_path = ? AND encrypted = 1',
    [filePath]
  )
}

export function getVaultSubtitles(videoId: number): VideoSubtitleRecord[] {
  return queryAll<VideoSubtitleRecord>(
    'SELECT * FROM video_subtitles WHERE video_id = ? ORDER BY is_default DESC, id ASC',
    [videoId]
  )
}

export function getVaultStats(): VaultStats {
  const totalRow = queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM videos')
  const encRow = queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM video_vault WHERE encrypted = 1')
  const subRow = queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM video_subtitles')
  const totalVideos = totalRow?.cnt || 0
  const encryptedVideos = encRow?.cnt || 0
  return {
    totalVideos,
    encryptedVideos,
    plainVideos: Math.max(0, totalVideos - encryptedVideos),
    encryptedSubtitles: subRow?.cnt || 0,
    ntfsSupported: isNtfsDrive(currentConfig.vaultRootDir),
    streamPort: vaultStreamServer.getPort()
  }
}

export function getVaultBatchProgress(): VaultBatchProgress {
  return { ...batchState, errors: [...batchState.errors] }
}

/**
 * 为已加密视频签发本地 HTTP 流会话（供 MPV 播放 / ffprobe / ffmpeg 雪碧图使用）
 */
export function issueVaultStreamForVideo(videoId: number): {
  videoUrl: string
  subtitleUrls: string[]
  originalFilename: string
  vaultRecord: VideoVaultRecord
} | null {
  const rec = getVaultRecord(videoId)
  if (!rec || !existsSync(rec.vault_path)) return null

  const subs: StreamSubtitleEntry[] = getVaultSubtitles(videoId)
    .filter((s) => existsSync(s.vault_path))
    .map((s) => ({
      id: s.id,
      vaultPath: s.vault_path,
      originalFilename: s.original_filename,
      originalExt: s.original_ext,
      ivHex: s.iv_hex
    }))

  const issued = vaultStreamServer.issueSession({
    videoId,
    vaultPath: rec.vault_path,
    originalFilename: rec.original_filename,
    originalExt: rec.original_ext,
    fileSize: rec.file_size,
    ivHex: rec.iv_hex,
    headSize: rec.head_size,
    tailSize: rec.tail_size,
    subtitles: subs
  })

  return {
    videoUrl: issued.videoUrl,
    subtitleUrls: issued.subtitleUrls,
    originalFilename: rec.original_filename,
    vaultRecord: rec
  }
}

/**
 * 计算已加密视频的原始明文迅雷 CID（供喰译在线预检使用）
 */
export function computeVaultVideoXunleiCid(videoId: number): string | null {
  if (!masterKeyBuf) return null
  const rec = getVaultRecord(videoId)
  if (!rec || !existsSync(rec.vault_path)) return null
  return computeDecryptedXunleiCid(rec.vault_path, masterKeyBuf, Buffer.from(rec.iv_hex, 'hex'), {
    fileSize: rec.file_size,
    headSize: rec.head_size,
    tailSize: rec.tail_size
  })
}

/**
 * 将一份新生成的明文字幕文件（如迅雷下载或 YiMu 生成的 .srt）自动加密伪装并关联到已加密视频
 */
export function attachAndEncryptSubtitle(videoId: number, plainSubtitlePath: string): boolean {
  if (!masterKeyBuf || !existsSync(plainSubtitlePath)) return false
  const rec = getVaultRecord(videoId)
  if (!rec) return false

  const enableAcl = currentConfig.aclProtectEnabled && isNtfsDrive(currentConfig.vaultRootDir)
  const targetSubDir = dirname(rec.vault_path)
  const existingCount = getVaultSubtitles(videoId).length
  const disguisedSubPath = generateDisguisedSubtitlePath(rec.vault_path, existingCount)
  const subIvHex = generateRandomIvHex()
  const originalFilename = basename(plainSubtitlePath)
  const originalExt = extname(plainSubtitlePath).toLowerCase() || '.srt'

  withUnlockedDirectory(targetSubDir, enableAcl, () => {
    const fileSize = transformSmallFileInPlace(
      plainSubtitlePath,
      masterKeyBuf!,
      Buffer.from(subIvHex, 'hex')
    )
    moveFileFast(plainSubtitlePath, disguisedSubPath)
    lockFile(disguisedSubPath, enableAcl)

    const db = getDb()
    db.run(
      `INSERT INTO video_subtitles (video_id, vault_path, original_filename, original_ext, iv_hex, file_size, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [videoId, disguisedSubPath, originalFilename, originalExt, subIvHex, fileSize, existingCount === 0 ? 1 : 0]
    )
    saveDatabase()
  })

  syncRecoveryManifest()
  return true
}

/**
 * 加密单个视频及其关联外挂字幕并移入学习资料伪装目录
 */
export function encryptVideo(videoId: number, skipManifestSync = false): VaultOperationResult {
  if (!masterKeyBuf) {
    return { success: false, error: '保险库主密钥尚未初始化' }
  }

  const existingVault = getVaultRecord(videoId)
  if (existingVault) {
    return { success: true, message: '视频已在保险库中' }
  }

  const video = queryOne<{ id: number; code: string; file_path: string }>(
    'SELECT id, code, file_path FROM videos WHERE id = ?',
    [videoId]
  )
  if (!video || !video.file_path) {
    return { success: false, error: '未找到视频记录' }
  }
  if (!existsSync(video.file_path)) {
    return { success: false, error: `视频文件不存在: ${video.file_path}` }
  }

  const rootDir = currentConfig.vaultRootDir
  if (!rootDir) {
    return { success: false, error: '请先在设置中指定保险库目录' }
  }

  try {
    ensureDirChain(rootDir)
    const enableAcl = currentConfig.aclProtectEnabled && isNtfsDrive(rootDir)
    const originalPath = video.file_path
    const originalFilename = basename(originalPath)
    const originalExt = extname(originalPath).toLowerCase() || '.mp4'

    // 1. 先扫描同目录关联字幕（必须在移动视频之前）
    const assocSubPaths = discoverAssociatedSubtitles(originalPath, video.code)

    // 2. 生成目标伪装路径并确保多级学习资料子目录存在
    const disguisedVideoPath = generateDisguisedVideoPath(rootDir)
    const targetSubDir = dirname(disguisedVideoPath)
    const targetParentDir = dirname(targetSubDir)
    ensureDirChain(targetSubDir)

    // 3. 计算头尾加密区间并安全执行加/密移动（同盘 WAL+对称回滚；跨盘流式直写目标 .part 绝不损毁源文件）
    const stat = statSync(originalPath)
    const layout = computeCryptoLayout(stat.size)
    const ivHex = generateRandomIvHex()
    const ivBuf = Buffer.from(ivHex, 'hex')

    unlockFile(originalPath)
    let crossDriveMoved = false
    if (isSameDrive(originalPath, disguisedVideoPath)) {
      const journalId = writeVaultJournal(videoId, 'encrypt', originalPath, ivHex, layout.headSize, layout.tailSize)
      let transformedInPlace = false
      try {
        transformVideoInPlace(originalPath, masterKeyBuf, ivBuf, layout.headSize, layout.tailSize)
        transformedInPlace = true
        withUnlockedDirectory(targetSubDir, enableAcl, () => {
          renameSync(originalPath, disguisedVideoPath)
          lockFile(disguisedVideoPath, enableAcl)
        })
        clearVaultJournal(journalId)
      } catch (moveErr) {
        if (transformedInPlace && existsSync(originalPath)) {
          try {
            transformVideoInPlace(originalPath, masterKeyBuf, ivBuf, layout.headSize, layout.tailSize)
          } catch {}
        }
        clearVaultJournal(journalId)
        throw moveErr
      }
    } else {
      withUnlockedDirectory(targetSubDir, enableAcl, () => {
        transformVideoToFile(originalPath, disguisedVideoPath, masterKeyBuf!, ivBuf, layout)
        lockFile(disguisedVideoPath, enableAcl)
      })
      crossDriveMoved = true
    }

    // 5. 加密并移入所有关联字幕
    const encryptedSubs: {
      vaultPath: string
      originalFilename: string
      originalExt: string
      ivHex: string
      fileSize: number
      isDefault: number
    }[] = []

    for (let i = 0; i < assocSubPaths.length; i++) {
      const subPath = assocSubPaths[i]
      if (!existsSync(subPath)) continue
      try {
        unlockFile(subPath)
        const subIvHex = generateRandomIvHex()
        const subFileSize = transformSmallFileInPlace(
          subPath,
          masterKeyBuf,
          Buffer.from(subIvHex, 'hex')
        )
        const disguisedSubPath = generateDisguisedSubtitlePath(disguisedVideoPath, i)
        withUnlockedDirectory(targetSubDir, enableAcl, () => {
          moveFileFast(subPath, disguisedSubPath)
          lockFile(disguisedSubPath, enableAcl)
        })
        encryptedSubs.push({
          vaultPath: disguisedSubPath,
          originalFilename: basename(subPath),
          originalExt: extname(subPath).toLowerCase() || '.srt',
          ivHex: subIvHex,
          fileSize: subFileSize,
          isDefault: i === 0 ? 1 : 0
        })
      } catch (subErr: any) {
        console.warn('[Vault] 关联字幕加密失败，已跳过:', subPath, subErr?.message)
      }
    }

    // 锁定多级学习资料子目录本身（防整个文件夹被删）
    if (enableAcl) {
      lockDirectory(targetSubDir, true)
      if (targetParentDir.toLowerCase() !== rootDir.replace(/[\\/]+$/, '').toLowerCase()) {
        lockDirectory(targetParentDir, true)
      }
    }

    // 6. 写入数据库
    const db = getDb()
    db.run(
      `INSERT OR REPLACE INTO video_vault
       (video_id, encrypted, vault_path, original_path, original_filename, original_ext, file_size, iv_hex, head_size, tail_size, encrypted_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))`,
      [
        videoId,
        disguisedVideoPath,
        originalPath,
        originalFilename,
        originalExt,
        layout.fileSize,
        ivHex,
        layout.headSize,
        layout.tailSize
      ]
    )
    db.run('DELETE FROM video_subtitles WHERE video_id = ?', [videoId])
    for (const s of encryptedSubs) {
      db.run(
        `INSERT INTO video_subtitles (video_id, vault_path, original_filename, original_ext, iv_hex, file_size, is_default)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [videoId, s.vaultPath, s.originalFilename, s.originalExt, s.ivHex, s.fileSize, s.isDefault]
      )
    }
    db.run(
      "UPDATE videos SET file_path = ?, file_size = ?, updated_at = datetime('now', 'localtime') WHERE id = ?",
      [disguisedVideoPath, layout.fileSize, videoId]
    )
    saveDatabase(true)

    // 跨盘流式加密在数据库持久化成功后再删除源文件，确保中途任何故障源文件 100% 完好
    if (crossDriveMoved && existsSync(originalPath)) {
      try { unlinkSync(originalPath) } catch {}
    }

    // 首次产生加密视频时按需启动本地流服务
    ensureVaultStreamStarted().catch(() => {})

    if (!skipManifestSync) {
      syncRecoveryManifest()
    }

    return {
      success: true,
      subtitleCount: encryptedSubs.length,
      message: `已加密保护（含 ${encryptedSubs.length} 个关联字幕）`
    }
  } catch (err: any) {
    console.error('[Vault] 加密视频失败:', videoId, err)
    return { success: false, error: err?.message || String(err) }
  }
}

/**
 * 解密并还原单个视频及其关联字幕到指定目录（未指定则还原到加密前的原始目录）
 */
export function decryptAndRestoreVideo(
  videoId: number,
  targetDir?: string,
  skipManifestSync = false
): VaultOperationResult {
  if (!masterKeyBuf) {
    return { success: false, error: '保险库主密钥尚未初始化' }
  }

  const rec = getVaultRecord(videoId)
  if (!rec) {
    return { success: false, error: '该视频未加密' }
  }
  if (!existsSync(rec.vault_path)) {
    return { success: false, error: `加密文件不存在: ${rec.vault_path}` }
  }

  try {
    vaultStreamServer.revokeVideoSessions(videoId)

    const restoreBaseDir =
      targetDir && targetDir.trim() ? targetDir.trim() : dirname(rec.original_path)
    ensureDirChain(restoreBaseDir)

    let destVideoPath = join(restoreBaseDir, rec.original_filename)
    if (existsSync(destVideoPath)) {
      const stem = basename(rec.original_filename, rec.original_ext)
      destVideoPath = join(restoreBaseDir, `${stem}_restored_${Date.now()}${rec.original_ext}`)
    }

    const vaultSubDir = dirname(rec.vault_path)
    const enableAcl = currentConfig.aclProtectEnabled && isNtfsDrive(currentConfig.vaultRootDir)

    // 1. 解锁文件与父目录 → 安全解密并移回还原路径（跨盘流式直写不破坏库内密文，同盘 WAL 防崩溃）
    const ivBuf = Buffer.from(rec.iv_hex, 'hex')
    const decLayout = { fileSize: rec.file_size, headSize: rec.head_size, tailSize: rec.tail_size }
    if (isSameDrive(rec.vault_path, destVideoPath)) {
      const journalId = writeVaultJournal(videoId, 'decrypt', rec.vault_path, rec.iv_hex, rec.head_size, rec.tail_size)
      let transformedInPlace = false
      try {
        withUnlockedDirectory(vaultSubDir, enableAcl, () => {
          unlockFile(rec.vault_path)
          transformVideoInPlace(rec.vault_path, masterKeyBuf!, ivBuf, rec.head_size, rec.tail_size)
          transformedInPlace = true
          renameSync(rec.vault_path, destVideoPath)
        })
        clearVaultJournal(journalId)
      } catch (decErr) {
        if (transformedInPlace && existsSync(rec.vault_path)) {
          try {
            transformVideoInPlace(rec.vault_path, masterKeyBuf!, ivBuf, rec.head_size, rec.tail_size)
          } catch {}
        }
        clearVaultJournal(journalId)
        throw decErr
      }
    } else {
      transformVideoToFile(rec.vault_path, destVideoPath, masterKeyBuf!, ivBuf, decLayout)
      withUnlockedDirectory(vaultSubDir, enableAcl, () => {
        unlockFile(rec.vault_path)
        unlinkSync(rec.vault_path)
      })
    }

    // 2. 解密还原所有关联字幕
    const subs = getVaultSubtitles(videoId)
    let restoredSubs = 0
    for (const sub of subs) {
      if (!existsSync(sub.vault_path)) continue
      try {
        const subVaultDir = dirname(sub.vault_path)
        let destSubPath = join(restoreBaseDir, sub.original_filename)
        if (existsSync(destSubPath)) {
          const sStem = basename(sub.original_filename, sub.original_ext)
          destSubPath = join(restoreBaseDir, `${sStem}_restored_${Date.now()}${sub.original_ext}`)
        }
        withUnlockedDirectory(subVaultDir, enableAcl, () => {
          unlockFile(sub.vault_path)
          transformSmallFileInPlace(sub.vault_path, masterKeyBuf!, Buffer.from(sub.iv_hex, 'hex'))
          moveFileFast(sub.vault_path, destSubPath)
        })
        restoredSubs++
      } catch (subErr: any) {
        console.warn('[Vault] 字幕解密还原失败:', sub.vault_path, subErr?.message)
      }
    }

    // 3. 清理空伪装子目录
    cleanupEmptyVaultDirs(vaultSubDir, currentConfig.vaultRootDir)

    // 4. 更新数据库
    const db = getDb()
    db.run('DELETE FROM video_subtitles WHERE video_id = ?', [videoId])
    db.run('DELETE FROM video_vault WHERE video_id = ?', [videoId])
    db.run(
      "UPDATE videos SET file_path = ?, updated_at = datetime('now', 'localtime') WHERE id = ?",
      [destVideoPath, videoId]
    )
    saveDatabase()

    if (!skipManifestSync) {
      syncRecoveryManifest()
    }

    return {
      success: true,
      restoredPath: destVideoPath,
      subtitleCount: restoredSubs,
      message: `已解密还原至 ${destVideoPath}`
    }
  } catch (err: any) {
    console.error('[Vault] 解密还原视频失败:', videoId, err)
    return { success: false, error: err?.message || String(err) }
  }
}

/**
 * 彻底删除磁盘上的视频与关联字幕文件（自动解除 NTFS 防删 ACL）
 */
export function secureDeleteVideoFiles(videoId: number): VaultOperationResult {
  try {
    vaultStreamServer.revokeVideoSessions(videoId)
    const rec = getVaultRecord(videoId)
    const enableAcl = currentConfig.aclProtectEnabled && isNtfsDrive(currentConfig.vaultRootDir)

    if (rec) {
      const vaultSubDir = dirname(rec.vault_path)
      const subs = getVaultSubtitles(videoId)

      withUnlockedDirectory(vaultSubDir, enableAcl, () => {
        if (existsSync(rec.vault_path)) {
          unlockFile(rec.vault_path)
          unlinkSync(rec.vault_path)
        }
        for (const sub of subs) {
          if (existsSync(sub.vault_path)) {
            const subDir = dirname(sub.vault_path)
            if (subDir !== vaultSubDir) {
              withUnlockedDirectory(subDir, enableAcl, () => {
                unlockFile(sub.vault_path)
                unlinkSync(sub.vault_path)
              })
            } else {
              unlockFile(sub.vault_path)
              unlinkSync(sub.vault_path)
            }
          }
        }
      })

      cleanupEmptyVaultDirs(vaultSubDir, currentConfig.vaultRootDir)

      const db = getDb()
      db.run('DELETE FROM video_subtitles WHERE video_id = ?', [videoId])
      db.run('DELETE FROM video_vault WHERE video_id = ?', [videoId])
      saveDatabase()
      syncRecoveryManifest()
      return { success: true, message: '已彻底删除加密视频与关联字幕' }
    }

    // 未加密视频若用户也选择连同本地文件删除
    const video = queryOne<{ file_path: string }>('SELECT file_path FROM videos WHERE id = ?', [videoId])
    if (video?.file_path && existsSync(video.file_path)) {
      unlockFile(video.file_path)
      unlinkSync(video.file_path)
    }
    return { success: true, message: '已删除本地视频文件' }
  } catch (err: any) {
    console.error('[Vault] 彻底删除文件失败:', videoId, err)
    return { success: false, error: err?.message || String(err) }
  }
}

/**
 * 批量一键加密所有未加密的存量视频
 */
export async function encryptAllUnencrypted(): Promise<VaultBatchProgress> {
  if (batchState.running) return getVaultBatchProgress()

  const rows = queryAll<{ id: number; code: string }>(
    `SELECT v.id, v.code FROM videos v
     LEFT JOIN video_vault vv ON vv.video_id = v.id AND vv.encrypted = 1
     WHERE vv.video_id IS NULL
     ORDER BY v.id ASC`
  )

  batchState = {
    running: true,
    action: 'encrypt',
    total: rows.length,
    done: 0,
    failed: 0,
    currentCode: '',
    errors: []
  }
  broadcastBatchProgress()

  try {
    for (const row of rows) {
      batchState.currentCode = row.code
      broadcastBatchProgress()
      // 让出事件循环以保证前端进度条流畅刷新
      await new Promise((r) => setImmediate(r))
      const res = encryptVideo(row.id, true)
      if (res.success) {
        batchState.done++
      } else {
        batchState.failed++
        batchState.errors.push(`${row.code}: ${res.error || '加密失败'}`)
      }
      broadcastBatchProgress()
    }
    syncRecoveryManifest()
  } finally {
    batchState.running = false
    batchState.currentCode = ''
    broadcastBatchProgress()
  }

  return getVaultBatchProgress()
}

/**
 * 批量一键解密还原所有已加密视频
 */
export async function decryptAllEncrypted(targetDir?: string): Promise<VaultBatchProgress> {
  if (batchState.running) return getVaultBatchProgress()

  const rows = queryAll<{ id: number; code: string }>(
    `SELECT v.id, v.code FROM videos v
     JOIN video_vault vv ON vv.video_id = v.id AND vv.encrypted = 1
     ORDER BY v.id ASC`
  )

  batchState = {
    running: true,
    action: 'decrypt',
    total: rows.length,
    done: 0,
    failed: 0,
    currentCode: '',
    errors: []
  }
  broadcastBatchProgress()

  try {
    for (const row of rows) {
      batchState.currentCode = row.code
      broadcastBatchProgress()
      await new Promise((r) => setImmediate(r))
      const res = decryptAndRestoreVideo(row.id, targetDir, true)
      if (res.success) {
        batchState.done++
      } else {
        batchState.failed++
        batchState.errors.push(`${row.code}: ${res.error || '解密失败'}`)
      }
      broadcastBatchProgress()
    }
    syncRecoveryManifest()
  } finally {
    batchState.running = false
    batchState.currentCode = ''
    broadcastBatchProgress()
  }

  return getVaultBatchProgress()
}

/**
 * 灾难恢复：当 candao.db 丢失或重装系统后，从保险库目录的隐藏清单解密还原全部文件到指定输出目录
 */
export async function recoverFromVaultDir(
  vaultRootDir: string,
  outputDir: string
): Promise<VaultRecoverResult> {
  const result: VaultRecoverResult = {
    success: false,
    recoveredVideos: 0,
    recoveredSubtitles: 0,
    failed: 0,
    errors: []
  }

  const manifestPath = join(vaultRootDir, MANIFEST_FILENAME)
  if (!existsSync(manifestPath)) {
    result.errors.push(`未在所选目录找到恢复清单文件 (${MANIFEST_FILENAME})`)
    return result
  }

  const blob = readFileSync(manifestPath)
  const payload = decryptManifestJson<RecoveryManifestPayload>(blob, MANIFEST_WRAP_KEY)
  if (!payload || !payload.masterKeyHex || !Array.isArray(payload.entries)) {
    result.errors.push('恢复清单解析失败或文件已损坏')
    return result
  }

  const keyBuf = Buffer.from(payload.masterKeyHex, 'hex')
  ensureDirChain(outputDir)

  for (const entry of payload.entries) {
    const srcPath = join(vaultRootDir, entry.vaultRelPath)
    if (!existsSync(srcPath)) {
      result.failed++
      result.errors.push(`${entry.code}: 加密文件缺失 (${entry.vaultRelPath})`)
      continue
    }

    try {
      const subDir = dirname(srcPath)
      unlockDirectory(subDir)
      unlockFile(srcPath)
      transformVideoInPlace(
        srcPath,
        keyBuf,
        Buffer.from(entry.ivHex, 'hex'),
        entry.headSize,
        entry.tailSize
      )
      const destPath = join(outputDir, entry.originalFilename)
      moveFileFast(srcPath, destPath)
      result.recoveredVideos++

      for (const sub of entry.subtitles || []) {
        const subSrc = join(vaultRootDir, sub.vaultRelPath)
        if (!existsSync(subSrc)) continue
        try {
          unlockDirectory(dirname(subSrc))
          unlockFile(subSrc)
          transformSmallFileInPlace(subSrc, keyBuf, Buffer.from(sub.ivHex, 'hex'))
          moveFileFast(subSrc, join(outputDir, sub.originalFilename))
          result.recoveredSubtitles++
        } catch (subErr: any) {
          result.errors.push(`${entry.code} 字幕还原失败: ${subErr?.message}`)
        }
      }
    } catch (err: any) {
      result.failed++
      result.errors.push(`${entry.code}: ${err?.message || String(err)}`)
    }
  }

  result.success = result.recoveredVideos > 0 || result.failed === 0
  return result
}
