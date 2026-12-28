import { useEffect, useRef, useState } from 'react'
import { message } from 'antd'
import {
  PauseCircleOutlined,
  PlayCircleOutlined,
  DeleteOutlined,
  ReloadOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  ThunderboltOutlined,
  CheckCircleOutlined,
  StopOutlined
} from '@ant-design/icons'
import { toFileUrl } from '../utils/format'
import { useWorkflowStore } from '../stores/workflowStore'
import type { WorkflowTask } from '../../shared/types'

interface Props {
  onOpenVideo: (videoId: number) => void
}

const STAGE_LABEL: Record<string, string> = {
  searching: '迅雷字幕严苛预检',
  transcribing: 'WhisperJAV 语音精听',
  merging: '短句合并',
  analyzing: '术语与剧情分析',
  translating: 'Sakura / AI 字幕翻译',
  checking: '漏翻与假名质检',
  fixing: 'AI 智能补译'
}

const STEP_BADGE: Record<string, { text: string; color: string }> = {
  pending: { text: '待执行', color: '#8c8c8c' },
  running: { text: '进行中', color: '#FF8FB1' },
  done: { text: '已完成', color: '#52c41a' },
  failed: { text: '失败', color: '#ff4d4f' }
}

export default function WorkflowPage({ onOpenVideo }: Props) {
  const {
    paused,
    tasks,
    logs,
    enqueue,
    pause,
    resume,
    cancelTask,
    retryTask,
    clearFinished,
    clearLogs
  } = useWorkflowStore()

  const [showLogs, setShowLogs] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (showLogs && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [logs, showLogs])

  const runningTask = tasks.find((t) => t.overall_status === 'running')
  const activeList = tasks.filter(
    (t) => t.overall_status === 'queued' || t.overall_status === 'paused' || t.overall_status === 'failed'
  )
  const finishedList = tasks.filter((t) => t.overall_status === 'done' || t.overall_status === 'cancelled')

  const renderStepTag = (label: string, status: WorkflowTask['subtitle_status']) => {
    const info = STEP_BADGE[status] || STEP_BADGE.pending
    return (
      <span
        style={{
          fontSize: 11,
          padding: '2px 8px',
          borderRadius: 6,
          background: `${info.color}22`,
          color: info.color,
          border: `1px solid ${info.color}44`
        }}
      >
        {label}: {info.text}
      </span>
    )
  }

  return (
    <div style={{ padding: '38px 28px 24px', height: '100%', overflowY: 'auto' }}>
      {/* 顶部控制栏 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22, color: 'var(--candao-text)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <ThunderboltOutlined style={{ color: 'var(--candao-pink)' }} /> 后台字幕队列
          </h2>
          <div style={{ fontSize: 12, color: 'var(--candao-text-muted)', marginTop: 4 }}>
            快慢双通道调度：0 显存迅雷严苛预检秒配（≤1s + 5 层质检）→ 未命中自动转入单通道 GPU 喰译精制
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {paused ? (
            <button className="btn-succubus btn-succubus-primary" onClick={resume}>
              <PlayCircleOutlined /> 恢复队列
            </button>
          ) : (
            <button className="btn-succubus btn-succubus-secondary" onClick={pause}>
              <PauseCircleOutlined /> 暂停队列（释放显卡）
            </button>
          )}
          <button className="btn-succubus btn-succubus-ghost" onClick={() => setShowLogs(!showLogs)}>
            <CodeOutlined /> {showLogs ? '隐藏日志' : `运行日志 (${logs.length})`}
          </button>
          {finishedList.length > 0 && (
            <button className="btn-succubus btn-succubus-ghost" onClick={clearFinished}>
              <DeleteOutlined /> 清理已完成
            </button>
          )}
        </div>
      </div>

      {/* 暂停提示条 */}
      {paused && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 12,
            marginBottom: 16,
            background: 'rgba(250,173,20,0.12)',
            border: '1px solid rgba(250,173,20,0.35)',
            color: '#faad14',
            fontSize: 13
          }}
        >
          <PauseCircleOutlined style={{ marginRight: 6 }} />
          队列已暂停，后台 WhisperJAV / Ollama 进程已全部释放显卡显存。现在可以放心打游戏，随时点右上角「恢复队列」从断点继续。
        </div>
      )}

      {/* 当前正在运行的任务大卡片 */}
      {runningTask && (
        <div
          style={{
            padding: 20,
            borderRadius: 16,
            marginBottom: 20,
            background: 'var(--candao-bg-card)',
            border: '1px solid rgba(255,143,177,0.35)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              {runningTask.cover_path && (
                <img
                  src={toFileUrl(runningTask.cover_path)}
                  alt=""
                  style={{ width: 64, height: 42, objectFit: 'cover', borderRadius: 6, flexShrink: 0, cursor: 'pointer' }}
                  onClick={() => onOpenVideo(runningTask.video_id)}
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div
                  style={{ fontWeight: 700, fontSize: 15, color: 'var(--candao-text)', cursor: 'pointer' }}
                  onClick={() => onOpenVideo(runningTask.video_id)}
                >
                  {runningTask.video_code}{' '}
                  <span style={{ fontWeight: 400, fontSize: 13, color: 'var(--candao-text-muted)' }}>
                    {runningTask.video_title}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {renderStepTag('中文字幕', runningTask.subtitle_status)}
                  {runningTask.current_stage && (
                    <span style={{ fontSize: 12, color: 'var(--candao-pink)' }}>
                      当前：{STAGE_LABEL[runningTask.current_stage] || runningTask.current_stage}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button
                className="btn-succubus btn-succubus-ghost"
                style={{ fontSize: 12, color: '#ff7875' }}
                onClick={() => cancelTask(runningTask.id)}
              >
                <CloseCircleOutlined /> 取消
              </button>
            </div>
          </div>

          {/* 进度条 */}
          <div style={{ height: 10, borderRadius: 6, background: 'var(--candao-border)', overflow: 'hidden', marginBottom: 8 }}>
            <div
              style={{
                width: `${runningTask.progress}%`,
                height: '100%',
                background: 'linear-gradient(90deg, #FF8FB1, #ff5c8d)',
                transition: 'width 0.3s ease'
              }}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--candao-text-muted)' }}>
            <span>{runningTask.status_message || '处理中...'}</span>
            <span>
              <strong style={{ color: 'var(--candao-pink)' }}>{runningTask.progress}%</strong>
            </span>
          </div>
        </div>
      )}

      {/* 实时控制台日志 */}
      {showLogs && (
        <div
          style={{
            marginBottom: 20,
            borderRadius: 12,
            border: '1px solid rgba(255,255,255,0.1)',
            background: '#111218',
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '8px 14px',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              fontSize: 12,
              color: '#aaa'
            }}
          >
            <span>喰译引擎实时输出日志</span>
            <button
              onClick={clearLogs}
              style={{ border: 'none', background: 'transparent', color: '#888', cursor: 'pointer', fontSize: 12 }}
            >
              清空日志
            </button>
          </div>
          <div
            ref={logRef}
            style={{
              maxHeight: 240,
              overflowY: 'auto',
              padding: '10px 14px',
              fontFamily: 'Consolas, monospace',
              fontSize: 12,
              lineHeight: 1.6,
              color: '#d0d4dc',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all'
            }}
          >
            {logs.length > 0 ? logs.join('\n') : '暂无日志输出'}
          </div>
        </div>
      )}

      {/* 排队 / 暂停 / 失败列表 */}
      {activeList.length > 0 && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--candao-text-muted)', marginBottom: 10 }}>
            等待中 / 异常 ({activeList.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {activeList.map((task) => (
              <div
                key={task.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '12px 16px',
                  borderRadius: 12,
                  background: 'var(--candao-bg-card)',
                  border:
                    task.overall_status === 'failed'
                      ? '1px solid rgba(255,77,79,0.35)'
                      : '1px solid var(--candao-border)'
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{ fontWeight: 600, fontSize: 14, color: 'var(--candao-text)', cursor: 'pointer' }}
                    onClick={() => onOpenVideo(task.video_id)}
                  >
                    {task.video_code}{' '}
                    <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--candao-text-muted)' }}>
                      {task.video_title}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {renderStepTag('中文字幕', task.subtitle_status)}
                    {task.online_status === 'running' && (
                      <span
                        style={{
                          fontSize: 11,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'rgba(19,194,194,0.16)',
                          color: '#36cfc9',
                          border: '1px solid rgba(19,194,194,0.38)'
                        }}
                      >
                        ⚡ 迅雷严苛预检中...
                      </span>
                    )}
                    {task.status_message && !task.error_message && (
                      <span style={{ fontSize: 12, color: 'var(--candao-text-muted)' }}>{task.status_message}</span>
                    )}
                    {task.error_message && (
                      <span style={{ fontSize: 12, color: '#ff7875' }}><CloseCircleOutlined /> {task.error_message}</span>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  {task.overall_status === 'failed' && (
                    <button className="btn-succubus btn-succubus-secondary" style={{ fontSize: 12 }} onClick={() => retryTask(task.id)}>
                      <ReloadOutlined /> 重试
                    </button>
                  )}
                  <button
                    className="btn-succubus btn-succubus-ghost"
                    style={{ fontSize: 12, color: '#ff7875' }}
                    onClick={() => cancelTask(task.id)}
                  >
                    移除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 已完成列表 */}
      {finishedList.length > 0 && (
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--candao-text-muted)', marginBottom: 10 }}>
            已完成 / 已取消 ({finishedList.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {finishedList.map((task) => (
              <div
                key={task.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.02)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  opacity: 0.85
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span>
                    {task.overall_status === 'done'
                      ? <CheckCircleOutlined style={{ color: '#52c41a' }} />
                      : <StopOutlined style={{ color: 'var(--candao-text-muted)' }} />}
                  </span>
                  <span
                    style={{ fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                    onClick={() => onOpenVideo(task.video_id)}
                  >
                    {task.video_code}
                  </span>
                  {renderStepTag('中文字幕', task.subtitle_status)}
                  {task.overall_status === 'done' && task.subtitle_source === 'xunlei' && (
                    <span
                      style={{
                        fontSize: 11,
                        padding: '2px 8px',
                        borderRadius: 6,
                        background: 'rgba(19,194,194,0.16)',
                        color: '#36cfc9',
                        border: '1px solid rgba(19,194,194,0.38)',
                        flexShrink: 0
                      }}
                    >
                      ⚡ 迅雷秒配
                    </span>
                  )}
                  {task.overall_status === 'done' && task.subtitle_source === 'yimu' && (
                    <span
                      style={{
                        fontSize: 11,
                        padding: '2px 8px',
                        borderRadius: 6,
                        background: 'rgba(255,143,177,0.16)',
                        color: '#FF8FB1',
                        border: '1px solid rgba(255,143,177,0.38)',
                        flexShrink: 0
                      }}
                    >
                      🎙️ 喰译精制
                    </span>
                  )}
                  <span style={{ fontSize: 12, color: 'var(--candao-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {task.status_message}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {task.overall_status === 'done' && task.subtitle_source === 'xunlei' && (
                    <button
                      className="btn-succubus btn-succubus-secondary"
                      style={{ fontSize: 12 }}
                      onClick={async () => {
                        try {
                          await enqueue([task.video_id], { forceYiMu: true })
                          message.success(`已将 ${task.video_code} 加入喰译强制重制队列`)
                        } catch (e: any) {
                          message.error('加入重制队列失败: ' + (e?.message || e))
                        }
                      }}
                    >
                      <ReloadOutlined /> 喰译重制
                    </button>
                  )}
                  <button
                    className="btn-succubus btn-succubus-ghost"
                    style={{ fontSize: 12 }}
                    onClick={() => cancelTask(task.id)}
                  >
                    清除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 空状态 */}
      {!runningTask && activeList.length === 0 && finishedList.length === 0 && (
        <div
          style={{
            textAlign: 'center',
            padding: '72px 24px',
            color: 'var(--candao-text-muted)',
            fontSize: 14
          }}
        >
          <div style={{ fontSize: 42, marginBottom: 12, color: 'var(--candao-pink)', opacity: 0.7 }}><ThunderboltOutlined /></div>
          <div>当前没有字幕任务</div>
          <div style={{ fontSize: 12, marginTop: 6 }}>添加新视频时默认自动生成中文字幕，也可以在视频详情页或主页批量模式一键加入喰译队列</div>
        </div>
      )}
    </div>
  )
}
