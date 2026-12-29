import {
  SyncOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  ClockCircleOutlined,
  DownOutlined,
  UpOutlined,
  CloseOutlined,
  ReloadOutlined,
  EditOutlined
} from '@ant-design/icons'
import { useAddQueueStore, type AddQueueTask } from '../stores/addQueueStore'

interface Props {
  onManualFallback: (task: AddQueueTask) => void
}

export default function AddQueueToast({ onManualFallback }: Props) {
  const tasks = useAddQueueStore((s) => s.tasks)
  const collapsed = useAddQueueStore((s) => s.collapsed)
  const setCollapsed = useAddQueueStore((s) => s.setCollapsed)
  const retryTask = useAddQueueStore((s) => s.retryTask)
  const removeTask = useAddQueueStore((s) => s.removeTask)
  const clearFinished = useAddQueueStore((s) => s.clearFinished)

  if (tasks.length === 0) return null

  const runningTask = tasks.find((t) => t.status === 'running')
  const queuedCount = tasks.filter((t) => t.status === 'queued').length
  const failedCount = tasks.filter((t) => t.status === 'failed').length
  const doneCount = tasks.filter((t) => t.status === 'done').length
  const activeCount = (runningTask ? 1 : 0) + queuedCount

  const headerText = runningTask
    ? `后台入库中 · ${runningTask.code}${queuedCount > 0 ? `（排队 ${queuedCount}）` : ''}`
    : failedCount > 0
      ? `后台入库：${failedCount} 项失败待处理`
      : `后台入库完成（${doneCount} 项）`

  return (
    <div
      style={{
        position: 'fixed',
        right: 20,
        bottom: 20,
        zIndex: 1100,
        width: 340,
        maxWidth: 'calc(100vw - 40px)',
        borderRadius: 12,
        background: 'rgba(26, 26, 46, 0.94)',
        border: failedCount > 0
          ? '1px solid rgba(255, 107, 157, 0.55)'
          : '1px solid rgba(155, 89, 182, 0.42)',
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
        backdropFilter: 'blur(12px)',
        color: '#f3f4f6',
        overflow: 'hidden',
        fontSize: 12.5
      }}
    >
      {/* 头部胶囊条 */}
      <div
        onClick={() => setCollapsed(!collapsed)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 12px',
          cursor: 'pointer',
          background: 'linear-gradient(90deg, rgba(255, 107, 157, 0.14), rgba(155, 89, 182, 0.14))'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          {runningTask ? (
            <SyncOutlined spin style={{ color: '#FF6B9D', fontSize: 14, flexShrink: 0 }} />
          ) : failedCount > 0 ? (
            <ExclamationCircleOutlined style={{ color: '#f59e0b', fontSize: 14, flexShrink: 0 }} />
          ) : (
            <CheckCircleOutlined style={{ color: '#22c55e', fontSize: 14, flexShrink: 0 }} />
          )}
          <span
            style={{
              fontWeight: 600,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis'
            }}
            title={headerText}
          >
            {headerText}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {activeCount === 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                clearFinished()
              }}
              title="关闭提示"
              style={{
                border: 'none',
                background: 'transparent',
                color: '#9ca3af',
                cursor: 'pointer',
                padding: 2,
                display: 'flex'
              }}
            >
              <CloseOutlined style={{ fontSize: 11 }} />
            </button>
          )}
          <span style={{ color: '#9ca3af', fontSize: 11 }}>
            {collapsed ? <UpOutlined /> : <DownOutlined />}
          </span>
        </div>
      </div>

      {/* 展开的任务列表 */}
      {!collapsed && (
        <div
          style={{
            maxHeight: 240,
            overflowY: 'auto',
            padding: '6px 10px 8px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          {tasks.map((task) => (
            <div
              key={task.id}
              style={{
                padding: '7px 9px',
                borderRadius: 8,
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(255, 255, 255, 0.07)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  {task.status === 'running' && <SyncOutlined spin style={{ color: '#FF6B9D', fontSize: 12 }} />}
                  {task.status === 'queued' && <ClockCircleOutlined style={{ color: '#9ca3af', fontSize: 12 }} />}
                  {task.status === 'done' && <CheckCircleOutlined style={{ color: '#22c55e', fontSize: 12 }} />}
                  {task.status === 'failed' && <ExclamationCircleOutlined style={{ color: '#f59e0b', fontSize: 12 }} />}
                  <span
                    style={{
                      fontWeight: 600,
                      color: '#f9fafb',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }}
                  >
                    {task.code}
                  </span>
                </div>

                {task.status === 'failed' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => onManualFallback(task)}
                      style={{
                        border: '1px solid rgba(255, 107, 157, 0.5)',
                        background: 'rgba(255, 107, 157, 0.16)',
                        color: '#FF6B9D',
                        borderRadius: 6,
                        padding: '1px 7px',
                        fontSize: 11,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3
                      }}
                    >
                      <EditOutlined style={{ fontSize: 10 }} />
                      补录
                    </button>
                    <button
                      type="button"
                      onClick={() => retryTask(task.id)}
                      title="重新排队尝试"
                      style={{
                        border: '1px solid rgba(255, 255, 255, 0.16)',
                        background: 'transparent',
                        color: '#d1d5db',
                        borderRadius: 6,
                        padding: '1px 6px',
                        fontSize: 11,
                        cursor: 'pointer'
                      }}
                    >
                      <ReloadOutlined style={{ fontSize: 10 }} />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTask(task.id)}
                      title="移除"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#9ca3af',
                        cursor: 'pointer',
                        padding: '1px 3px'
                      }}
                    >
                      <CloseOutlined style={{ fontSize: 10 }} />
                    </button>
                  </div>
                )}
              </div>

              <div
                style={{
                  fontSize: 11.5,
                  color: task.status === 'failed' ? '#fbbf24' : '#9ca3af',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
                title={task.error || task.stage}
              >
                {task.error ? `${task.stage}：${task.error}` : task.stage}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
