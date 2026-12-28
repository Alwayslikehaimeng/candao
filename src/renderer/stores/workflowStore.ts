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
let liveEventReceived = false

function tasksFingerprint(tasks: WorkflowTask[]): string {
  return tasks
    .map((t) => `${t.id}:${t.overall_status}:${t.online_status}:${t.subtitle_status}:${t.progress}:${t.current_stage || ''}`)
    .join('|')
}

export const useWorkflowStore = create<WorkflowStoreState>((set, get) => ({
  paused: false,
  activeTaskId: null,
  tasks: [],
  logs: [],
  initialized: false,

  init: () => {
    if (get().initialized) return
    set({ initialized: true })
    liveEventReceived = false
    if (unsubUpdate) unsubUpdate()
    unsubUpdate = window.api.onWorkflowUpdated((snap) => {
      liveEventReceived = true
      get().applySnapshot(snap)
    })
    window.api
      .getWorkflowSnapshot()
      .then((snap) => {
        if (!liveEventReceived) get().applySnapshot(snap)
      })
      .catch(() => {})
  },

  applySnapshot: (snapshot) => {
    const prev = get()
    // 若仅追加日志而任务列表状态未变，保留原 tasks 引用，彻底避免惊群唤醒全部 VideoCard
    const sameTasks = tasksFingerprint(prev.tasks) === tasksFingerprint(snapshot.tasks)
    set({
      paused: snapshot.paused,
      activeTaskId: snapshot.activeTaskId,
      tasks: sameTasks ? prev.tasks : snapshot.tasks,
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
