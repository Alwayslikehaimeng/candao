import { useState } from 'react'
import { Modal, Radio, message } from 'antd'
import { DeleteOutlined, FolderOpenOutlined, UnlockOutlined } from '@ant-design/icons'
import type { DeleteVideoMode, Video } from '../../shared/types'

interface Props {
  video: Video | null
  open: boolean
  onCancel: () => void
  onDeleted: () => void
}

export default function DeleteVideoModal({ video, open, onCancel, onDeleted }: Props) {
  const isEncrypted = Boolean(video?.is_encrypted)
  const [mode, setMode] = useState<DeleteVideoMode>(isEncrypted ? 'delete_files' : 'db_only')
  const [restoreDir, setRestoreDir] = useState('')
  const [loading, setLoading] = useState(false)

  // 当切换目标视频时重置默认选项
  const effectiveMode: DeleteVideoMode = isEncrypted
    ? mode === 'db_only'
      ? 'delete_files'
      : mode
    : mode === 'decrypt_restore'
      ? 'db_only'
      : mode

  const handlePickDir = async () => {
    const dir = await window.api.openFolderDialog()
    if (dir) setRestoreDir(dir)
  }

  const handleConfirm = async () => {
    if (!video) return
    setLoading(true)
    try {
      await window.api.deleteVideo(video.id, {
        mode: effectiveMode,
        restoreDir: effectiveMode === 'decrypt_restore' && restoreDir.trim() ? restoreDir.trim() : undefined
      })
      if (effectiveMode === 'delete_files') {
        message.success('已彻底删除本地文件并移出媒体库')
      } else if (effectiveMode === 'decrypt_restore') {
        message.success('已解密还原并移出媒体库')
      } else {
        message.success('已从媒体库移除')
      }
      onDeleted()
    } catch (err: any) {
      message.error('操作失败: ' + (err?.message || err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      open={open && Boolean(video)}
      title={isEncrypted ? '删除已加密保护的影片' : '确认删除影片'}
      onCancel={onCancel}
      onOk={handleConfirm}
      confirmLoading={loading}
      okText={
        effectiveMode === 'delete_files'
          ? '彻底永久删除'
          : effectiveMode === 'decrypt_restore'
            ? '解密还原并移出'
            : '确认移除'
      }
      cancelText="取消"
      okButtonProps={{ danger: effectiveMode === 'delete_files' }}
      destroyOnClose
    >
      {video && (
        <div style={{ fontSize: 13, lineHeight: 1.7 }}>
          <div style={{ marginBottom: 12 }}>
            目标影片：<strong>{video.code}</strong>
            {video.title ? ` — ${video.title}` : ''}
          </div>

          {isEncrypted ? (
            <Radio.Group
              value={effectiveMode}
              onChange={(e) => setMode(e.target.value)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12, width: '100%' }}
            >
              <Radio value="delete_files" style={{ alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#dc2626' }}>
                    <DeleteOutlined /> 彻底删除本地文件（含关联加密字幕）
                  </div>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>
                    自动解除 NTFS 防删锁并永久删除硬盘上的加密视频与字幕，释放磁盘空间，不可恢复。
                  </div>
                </div>
              </Radio>

              <Radio value="decrypt_restore" style={{ alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#2563eb' }}>
                    <UnlockOutlined /> 解密还原到指定目录后移出软件库
                  </div>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>
                    将视频和关联字幕解密并恢复为原始文件名（{video.original_filename || video.code}），再从喰导中移除记录。
                  </div>
                </div>
              </Radio>
            </Radio.Group>
          ) : (
            <Radio.Group
              value={effectiveMode}
              onChange={(e) => setMode(e.target.value)}
              style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}
            >
              <Radio value="db_only">仅从喰导媒体库移除记录（保留硬盘上的原视频文件）</Radio>
              <Radio value="delete_files">
                <span style={{ color: '#dc2626' }}>同时永久删除硬盘上的本地视频文件</span>
              </Radio>
            </Radio.Group>
          )}

          {isEncrypted && effectiveMode === 'decrypt_restore' && (
            <div style={{ marginTop: 14, paddingLeft: 24 }}>
              <div style={{ fontSize: 12, color: '#4b5563', marginBottom: 6 }}>
                还原目标目录（留空则还原回加密前的原始文件夹）：
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="form-input"
                  value={restoreDir}
                  onChange={(e) => setRestoreDir(e.target.value)}
                  placeholder="留空 = 还原到原文件夹"
                  style={{ flex: 1, height: 32, fontSize: 12 }}
                />
                <button
                  type="button"
                  className="btn-succubus btn-succubus-ghost"
                  onClick={handlePickDir}
                  style={{ height: 32, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}
                >
                  <FolderOpenOutlined /> 选择
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
