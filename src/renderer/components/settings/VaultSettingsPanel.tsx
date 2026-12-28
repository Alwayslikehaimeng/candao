import { useEffect, useState } from 'react'
import { Modal, message } from 'antd'
import {
  LockOutlined,
  UnlockOutlined,
  FolderOpenOutlined,
  SafetyCertificateOutlined,
  ReloadOutlined
} from '@ant-design/icons'
import type { VaultBatchProgress, VaultConfig, VaultStats } from '../../../shared/types'

interface Props {
  config: VaultConfig
  onChange: (next: VaultConfig) => void
  onLibraryChanged?: () => void
}

export default function VaultSettingsPanel({ config, onChange, onLibraryChanged }: Props) {
  const [stats, setStats] = useState<VaultStats | null>(null)
  const [progress, setProgress] = useState<VaultBatchProgress>({
    running: false,
    action: null,
    total: 0,
    done: 0,
    failed: 0,
    currentCode: '',
    errors: []
  })
  const [recovering, setRecovering] = useState(false)

  const refreshStats = async () => {
    try {
      const [s, p] = await Promise.all([
        window.api.getVaultStats(),
        window.api.getVaultBatchProgress()
      ])
      setStats(s)
      setProgress(p)
    } catch {}
  }

  useEffect(() => {
    refreshStats()
    const unsub = window.api.onVaultBatchProgress((p) => {
      setProgress(p)
      if (!p.running) {
        refreshStats()
        onLibraryChanged?.()
      }
    })
    return () => unsub()
  }, [])

  const handleChooseRootDir = async () => {
    const dir = await window.api.openFolderDialog()
    if (!dir) return
    const next = { ...config, vaultRootDir: dir }
    onChange(next)
    await window.api.saveVaultConfig({ vaultRootDir: dir })
    refreshStats()
  }

  const handleEncryptAll = async () => {
    if (!config.vaultRootDir?.trim()) {
      message.warning('请先选择保险库根目录')
      return
    }
    Modal.confirm({
      title: '一键加密全部未加密影片',
      content: (
        <div style={{ fontSize: 13, lineHeight: 1.7 }}>
          <div>将把当前库中所有未加密的影片及关联字幕：</div>
          <ul style={{ paddingLeft: 18, margin: '6px 0' }}>
            <li>采用 AES-256-CTR 极速加密头尾关键块（原地改写，毫秒级完成）</li>
            <li>移动到 <code>{config.vaultRootDir}</code> 下的多级「学习资料」伪装目录并改名</li>
            <li>自动添加 NTFS 防删除锁定（外部无法删除、双击报文件损坏）</li>
          </ul>
          <div style={{ color: '#6b7280', fontSize: 12 }}>
            提示：加密后请通过喰导内置的 MPV 播放器播放，软件免密随时可看可还原。
          </div>
        </div>
      ),
      okText: '立即加密',
      cancelText: '取消',
      onOk: async () => {
        await window.api.saveVaultConfig({ ...config, enabled: true })
        onChange({ ...config, enabled: true })
        const res = await window.api.encryptAllVideos()
        if (res.failed === 0) {
          message.success(`全部加密完成！共保护 ${res.done} 部影片`)
        } else {
          message.warning(`加密完成：成功 ${res.done} 部，失败 ${res.failed} 部`)
        }
        refreshStats()
        onLibraryChanged?.()
      }
    })
  }

  const handleDecryptAll = async () => {
    Modal.confirm({
      title: '一键全部解密还原',
      content: '是否将保险库中所有已加密影片及关联字幕全部解密并恢复原始文件名？你可以直接还原到原目录，或先在下一步选择新的还原文件夹。',
      okText: '还原到原目录',
      cancelText: '取消',
      onOk: async () => {
        const res = await window.api.decryptAllVideos()
        if (res.failed === 0) {
          message.success(`已全部解密还原（共 ${res.done} 部影片）`)
        } else {
          message.warning(`解密还原完成：成功 ${res.done} 部，失败 ${res.failed} 部`)
        }
        refreshStats()
        onLibraryChanged?.()
      }
    })
  }

  const handleDecryptAllToFolder = async () => {
    const dir = await window.api.openFolderDialog()
    if (!dir) return
    const res = await window.api.decryptAllVideos(dir)
    if (res.failed === 0) {
      message.success(`已全部解密还原至 ${dir}（共 ${res.done} 部）`)
    } else {
      message.warning(`还原完成：成功 ${res.done} 部，失败 ${res.failed} 部`)
    }
    refreshStats()
    onLibraryChanged?.()
  }

  const handleRecover = async () => {
    const vaultDir = await window.api.openFolderDialog()
    if (!vaultDir) return
    message.info('请选择解密还原后的输出目录')
    const outDir = await window.api.openFolderDialog()
    if (!outDir) return
    setRecovering(true)
    try {
      const res = await window.api.recoverVaultFromDir(vaultDir, outDir)
      if (res.success) {
        message.success(`灾难恢复成功：还原 ${res.recoveredVideos} 部视频、${res.recoveredSubtitles} 个字幕`)
      } else {
        message.error(res.errors[0] || '灾难恢复失败')
      }
    } finally {
      setRecovering(false)
    }
  }

  const percent =
    progress.total > 0 ? Math.round(((progress.done + progress.failed) / progress.total) * 100) : 0

  return (
    <div>
      <div className="settings-section-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <SafetyCertificateOutlined style={{ color: 'var(--candao-pink)' }} />
        <span>媒体保险库（学习资料伪装 + 防删锁定）</span>
      </div>

      {/* 状态概览卡片 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 10,
          marginBottom: 18
        }}
      >
        {[
          { label: '已加密保护', value: stats?.encryptedVideos ?? '-', color: '#16a34a' },
          { label: '未加密存量', value: stats?.plainVideos ?? '-', color: '#d97706' },
          { label: '已保护字幕', value: stats?.encryptedSubtitles ?? '-', color: '#2563eb' },
          {
            label: 'NTFS 防删',
            value: stats ? (stats.ntfsSupported ? '支持' : '不支持') : '-',
            color: stats?.ntfsSupported ? '#16a34a' : '#dc2626'
          }
        ].map((card) => (
          <div
            key={card.label}
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid #e5e7eb',
              background: 'rgba(249,250,251,0.7)',
              textAlign: 'center'
            }}
          >
            <div style={{ fontSize: 18, fontWeight: 700, color: card.color }}>{card.value}</div>
            <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>{card.label}</div>
          </div>
        ))}
      </div>

      {/* 核心开关 */}
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={config.enabled}
          onChange={(e) => onChange({ ...config, enabled: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <div>
          <span style={{ fontWeight: 500 }}>启用媒体保险库</span>
          <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>
            将视频与字幕极速加密并伪装成多级「学习资料」文档/压缩包，外部双击报文件错误、无法删除，软件内免密通过 MPV 秒开播放
          </div>
        </div>
      </label>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={config.autoEncryptOnAdd}
          onChange={(e) => onChange({ ...config, autoEncryptOnAdd: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <span>新影片添加到软件时自动加密入库</span>
      </label>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 16, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={config.aclProtectEnabled}
          onChange={(e) => onChange({ ...config, aclProtectEnabled: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <div>
          <span>启用 Windows NTFS 防删除权限锁（Deny Delete + 只读属性）</span>
          <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>
            资源管理器中 Delete / Shift+Delete / 剪切均会被系统拒绝；在喰导内删除或还原时会自动临时解锁，无需管理员弹窗
          </div>
        </div>
      </label>

      {/* 保险库根目录 */}
      <div style={{ marginBottom: 18 }}>
        <label className="form-label">伪装根目录（建议与视频同盘以实现瞬间零拷贝迁移）</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="form-input"
            value={config.vaultRootDir}
            onChange={(e) => onChange({ ...config, vaultRootDir: e.target.value })}
            placeholder="例如 X:\学习资料"
            style={{ flex: 1 }}
          />
          <button
            type="button"
            className="btn-succubus btn-succubus-ghost"
            onClick={handleChooseRootDir}
            style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <FolderOpenOutlined /> 选择目录
          </button>
        </div>
      </div>

      <div className="settings-divider" />

      {/* 批量操作区 */}
      <div className="settings-section-title">批量操作与灾难恢复</div>

      {progress.running && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(255,143,177,0.1)',
            border: '1px solid rgba(255,143,177,0.3)'
          }}
        >
          <div style={{ fontSize: 12, marginBottom: 4, display: 'flex', justifyContent: 'space-between' }}>
            <span>
              正在{progress.action === 'encrypt' ? '加密伪装' : '解密还原'}：{progress.currentCode || '...'}
            </span>
            <span>
              {progress.done + progress.failed} / {progress.total}
            </span>
          </div>
          <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,143,177,0.18)', overflow: 'hidden' }}>
            <div style={{ width: `${percent}%`, height: '100%', background: '#ff8fb1', transition: 'width 0.2s ease' }} />
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <button
          type="button"
          className="btn-succubus btn-succubus-primary"
          disabled={progress.running || (stats?.plainVideos ?? 0) === 0}
          onClick={handleEncryptAll}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <LockOutlined /> 一键加密全部存量 ({stats?.plainVideos ?? 0})
        </button>

        <button
          type="button"
          className="btn-succubus btn-succubus-ghost"
          disabled={progress.running || (stats?.encryptedVideos ?? 0) === 0}
          onClick={handleDecryptAll}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <UnlockOutlined /> 一键还原到原目录 ({stats?.encryptedVideos ?? 0})
        </button>

        <button
          type="button"
          className="btn-succubus btn-succubus-ghost"
          disabled={progress.running || (stats?.encryptedVideos ?? 0) === 0}
          onClick={handleDecryptAllToFolder}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <FolderOpenOutlined /> 全部导出解密到指定目录
        </button>

        <button
          type="button"
          className="btn-succubus btn-succubus-ghost"
          disabled={progress.running || recovering}
          onClick={handleRecover}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          title="重装系统或数据库丢失后，选择保险库根目录即可根据隐藏清单一键恢复全部明文影片"
        >
          <ReloadOutlined spin={recovering} /> 灾难恢复
        </button>
      </div>

      {progress.errors.length > 0 && (
        <div
          style={{
            marginTop: 8,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(239,68,68,0.08)',
            border: '1px solid rgba(239,68,68,0.25)',
            fontSize: 12,
            color: '#b91c1c',
            maxHeight: 100,
            overflowY: 'auto'
          }}
        >
          {progress.errors.map((e, i) => (
            <div key={i}>{e}</div>
          ))}
        </div>
      )}
    </div>
  )
}
