import { create } from 'zustand'
import { message } from 'antd'
import { useWorkflowStore } from './workflowStore'

export type AddQueueTaskStatus = 'queued' | 'running' | 'done' | 'failed'

export interface AddQueueTaskInput {
  category: 'av' | 'fc2' | 'other'
  code: string
  filePath: string
  sourceUrl?: string
  skipFetch?: boolean
  title?: string
  actors?: string[]
  tags?: string[]
  autoSubtitle?: boolean
}

export interface AddQueueTask {
  id: string
  category: 'av' | 'fc2' | 'other'
  code: string
  filePath: string
  sourceUrl: string
  skipFetch: boolean
  title: string
  actors: string[]
  tags: string[]
  autoSubtitle: boolean
  status: AddQueueTaskStatus
  stage: string
  error?: string
  needsFallback?: boolean
  createdAt: number
}

interface AddQueueStore {
  tasks: AddQueueTask[]
  processing: boolean
  collapsed: boolean
  onVideoAdded: (() => void) | null
  setOnVideoAdded: (cb: (() => void) | null) => void
  setCollapsed: (collapsed: boolean) => void
  enqueue: (input: AddQueueTaskInput) => boolean
  retryTask: (taskId: string) => void
  removeTask: (taskId: string) => void
  clearFinished: () => void
  processQueue: () => Promise<void>
}

let autoClearTimer: ReturnType<typeof setTimeout> | null = null

function clearAutoHideTimer(): void {
  if (autoClearTimer) {
    clearTimeout(autoClearTimer)
    autoClearTimer = null
  }
}

export const useAddQueueStore = create<AddQueueStore>((set, get) => ({
  tasks: [],
  processing: false,
  collapsed: false,
  onVideoAdded: null,

  setOnVideoAdded: (cb) => set({ onVideoAdded: cb }),
  setCollapsed: (collapsed) => set({ collapsed }),

  enqueue: (input) => {
    const code = input.code.trim()
    const filePath = input.filePath.trim()
    const existing = get().tasks.find(
      (t) =>
        (t.status === 'queued' || t.status === 'running') &&
        t.filePath.toLowerCase() === filePath.toLowerCase()
    )
    if (existing) {
      message.info(`${existing.code} 已在后台入库队列中`)
      return false
    }

    clearAutoHideTimer()
    const task: AddQueueTask = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      category: input.category,
      code,
      filePath,
      sourceUrl: (input.sourceUrl || '').trim(),
      skipFetch: Boolean(input.skipFetch),
      title: (input.title || '').trim(),
      actors: input.actors || [],
      tags: input.tags || [],
      autoSubtitle: Boolean(input.autoSubtitle),
      status: 'queued',
      stage: '排队等待中',
      createdAt: Date.now()
    }

    set((state) => ({ tasks: [...state.tasks, task] }))
    void get().processQueue()
    return true
  },

  retryTask: (taskId) => {
    clearAutoHideTimer()
    set((state) => ({
      tasks: state.tasks.map((t) =>
        t.id === taskId
          ? { ...t, status: 'queued', stage: '排队重试中', error: undefined, needsFallback: false }
          : t
      )
    }))
    void get().processQueue()
  },

  removeTask: (taskId) => {
    set((state) => ({
      tasks: state.tasks.filter((t) => t.id !== taskId)
    }))
  },

  clearFinished: () => {
    clearAutoHideTimer()
    set((state) => ({
      tasks: state.tasks.filter((t) => t.status === 'queued' || t.status === 'running')
    }))
  },

  processQueue: async () => {
    if (get().processing) return
    set({ processing: true })

    const updateTask = (taskId: string, patch: Partial<AddQueueTask>) => {
      set((state) => ({
        tasks: state.tasks.map((t) => (t.id === taskId ? { ...t, ...patch } : t))
      }))
    }

    try {
      while (true) {
        const next = get().tasks.find((t) => t.status === 'queued')
        if (!next) break

        updateTask(next.id, { status: 'running', stage: '探测视频信息...', error: undefined })

        try {
          let videoInfo: any = {}
          try {
            const probe = await window.api.probeVideo(next.filePath)
            if (probe.success && probe.data) videoInfo = probe.data
          } catch {
            // 探测失败不阻塞入库
          }

          let crawled: any = null
          if (next.category !== 'other' && !next.skipFetch) {
            updateTask(next.id, { stage: next.sourceUrl ? '从指定网址抓取...' : '抓取元数据...' })
            let result: any
            if (next.sourceUrl) {
              result = await window.api.fetchFromUrl(next.sourceUrl)
            } else if (next.category === 'fc2') {
              result = await window.api.fetchFc2(next.code)
            } else {
              result = await window.api.fetchAv(next.code)
              // AV 自动抓取失败时，后台自动尝试 JavBus 兜底
              if (!result?.success || !result?.data) {
                updateTask(next.id, { stage: '主源未命中，尝试 JavBus 兜底...' })
                try {
                  const jbRes = await window.api.fetchJavbus(next.code)
                  if (jbRes?.success && jbRes?.data) {
                    result = jbRes
                  }
                } catch {
                  // 忽略兜底异常，沿用失败分支
                }
              }
            }

            if (result?.success && result?.data) {
              crawled = result.data
            } else {
              const errMsg = result?.error || '自动抓取未找到匹配信息'
              updateTask(next.id, {
                status: 'failed',
                stage: '抓取失败，待手动补录',
                error: errMsg,
                needsFallback: true
              })
              message.warning(`${next.code} 自动抓取失败，可在右下角队列点击「补录」`)
              continue
            }
          }

          updateTask(next.id, { stage: '写入媒体库...' })
          const video = crawled
            ? await window.api.createVideo({
                code: next.code,
                category: next.category,
                file_path: next.filePath,
                title: crawled.title || next.title || next.code,
                rating: crawled.rating,
                release_date: crawled.release_date,
                duration: crawled.duration || videoInfo.duration,
                resolution: videoInfo.resolution,
                maker: crawled.maker,
                director: crawled.director,
                series: crawled.series,
                label: crawled.label,
                video_type: crawled.video_type,
                product_code: crawled.product_code,
                description: crawled.description,
                fanza_url: crawled.fanza_url,
                actors: crawled.actors?.length > 0 ? crawled.actors : next.actors,
                tags: crawled.tags?.length > 0 ? crawled.tags : next.tags,
                file_size: videoInfo.file_size,
                frame_rate: videoInfo.frame_rate
              })
            : await window.api.createVideo({
                code: next.code,
                category: next.category,
                file_path: next.filePath,
                title: next.title || next.code,
                duration: videoInfo.duration,
                resolution: videoInfo.resolution,
                actors: next.actors,
                tags: next.tags,
                file_size: videoInfo.file_size,
                frame_rate: videoInfo.frame_rate
              })

          if (crawled?.cover_url) {
            updateTask(next.id, { stage: '下载封面与预览图...' })
            try {
              await window.api.downloadImages(video.id, crawled.cover_url, crawled.sample_image_urls || [])
            } catch (imgErr: any) {
              console.warn(`[AddQueue] 下载图片失败 (${next.code}):`, imgErr?.message || imgErr)
            }
          }

          let subMsg = ''
          if (next.autoSubtitle) {
            updateTask(next.id, { stage: '加入字幕队列...' })
            try {
              const enq = await useWorkflowStore.getState().enqueue([video.id])
              subMsg = enq.skippedExistingCount > 0 ? '（已有本地字幕，已跳过）' : '，已加入字幕队列'
            } catch (subErr: any) {
              console.warn(`[AddQueue] 加入字幕队列失败 (${next.code}):`, subErr?.message || subErr)
            }
          }

          updateTask(next.id, { status: 'done', stage: `入库完成${subMsg}` })
          get().onVideoAdded?.()
          message.success(`${next.code} 添加成功${subMsg}`)
        } catch (err: any) {
          const errMsg = err?.message || String(err)
          updateTask(next.id, {
            status: 'failed',
            stage: '入库失败',
            error: errMsg,
            needsFallback: false
          })
          message.error(`${next.code} 添加失败: ${errMsg}`)
        }
      }
    } finally {
      set({ processing: false })
      // 若所有任务均已完成且无失败项，4 秒后自动收起并清空
      const current = get().tasks
      if (current.length > 0 && current.every((t) => t.status === 'done')) {
        clearAutoHideTimer()
        autoClearTimer = setTimeout(() => {
          const latest = get().tasks
          if (latest.every((t) => t.status === 'done')) {
            set({ tasks: [] })
          }
        }, 4000)
      }
    }
  }
}))
