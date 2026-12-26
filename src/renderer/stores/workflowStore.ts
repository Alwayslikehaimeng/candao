import { create } from 'zustand'
import type { EnqueueOptions, EnqueueWorkflowResult, WorkflowSnapshot, WorkflowTask } from '../../shared/types'

interface WorkflowStoreState {
  paused: boolean
  activeTaskId: number | null
  tasks: WorkflowTask[]
  logs: string[]
  initialized: boolean
  init: () => void
  applySnapshot: (snapshot: WorkflowSnapshot) => void
  enqueue: (videoIds: number[], options?: EnqueueOptions) => Promise<EnqueueWorkflowResult>
  pause: () => Promise<void>
  resume: () => Promise<void>
  cancelTask: (taskId: number) => Promise<void>
  retryTask: (taskId: number) => Promise<void>
  clearFinished: () => Promise<void>
  clearLogs: () => Promise<void>
}

let unsubUpdate: (() => void) | null = null

export const useWorkflowStore = create<WorkflowStoreState>((set, get) => ({
  paused: false,
  activeTaskId: null,
  tasks: [],
  logs: [],
  initialized: false,

  init: () => {
    if (get().initialized) return
    set({ initialized: true })
    window.api.getWorkflowSnapshot().then((snap) => get().applySnapshot(snap)).catch(() => {})
    if (unsubUpdate) unsubUpdate()
    unsubUpdate = window.api.onWorkflowUpdated((snap) => {
      get().applySnapshot(snap)
    })
  },

  applySnapshot: (snapshot) => {
    set({
      paused: snapshot.paused,
      activeTaskId: snapshot.activeTaskId,
      tasks: snapshot.tasks,
      logs: snapshot.logs
    })
  },

  enqueue: async (videoIds, options) => {
    const res = await window.api.enqueueWorkflow(videoIds, options)
    get().applySnapshot(res.snapshot)
    return res
  },

  pause: async () => {
    const snap = await window.api.pauseWorkflow()
    get().applySnapshot(snap)
  },

  resume: async () => {
    const snap = await window.api.resumeWorkflow()
    get().applySnapshot(snap)
  },

  cancelTask: async (taskId) => {
    const snap = await window.api.cancelWorkflowTask(taskId)
    get().applySnapshot(snap)
  },

  retryTask: async (taskId) => {
    const snap = await window.api.retryWorkflowTask(taskId)
    get().applySnapshot(snap)
  },

  clearFinished: async () => {
    const snap = await window.api.clearFinishedWorkflowTasks()
    get().applySnapshot(snap)
  },

  clearLogs: async () => {
    const snap = await window.api.clearWorkflowLogs()
    get().applySnapshot(snap)
  }
}))

/** 查询某视频当前未完成（排队/加工中/暂停/失败）的最新任务，用于海报卡片极简动态角标 */
export function selectActiveTaskForVideo(tasks: WorkflowTask[], videoId: number): WorkflowTask | undefined {
  return tasks.find(
    (t) =>
      t.video_id === videoId &&
      (t.overall_status === 'running' ||
        t.overall_status === 'queued' ||
        t.overall_status === 'paused' ||
        t.overall_status === 'failed')
  )
}
