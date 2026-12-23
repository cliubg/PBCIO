import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FxPage } from './FxPage'
import { ResearchHeader } from './ui'
import { usePageContext } from '@/lib/researchContext'
import {
  appendTaskDecision,
  createTask,
  fetchCompassCompare,
  fetchCompassSnapshots,
  fetchTasks,
  updateTask,
  type ResearchTask,
  type TaskListResponse,
} from './ai-workspace/api'
import { buildInsight, defaultRange } from './ai-workspace/model'
import { TaskSidebar } from './ai-workspace/TaskSidebar'
import { ResultCanvas } from './ai-workspace/ResultCanvas'
import { AssistantPanel, type PanelMessage } from './ai-workspace/AssistantPanel'
import { NewTaskDialog, type NewTaskInput } from './ai-workspace/NewTaskDialog'
import { ConfirmDialog } from './ai-workspace/ConfirmDialog'

const TASKS_KEY = ['ai-workspace', 'tasks'] as const
const SNAPSHOTS_KEY = ['ai-workspace', 'snapshots'] as const
const CHAT_PREFIX = 'pbcio.aiWorkspace.chat.'

function chatKey(taskId: string) {
  return CHAT_PREFIX + taskId
}

function loadConversations(): Record<string, PanelMessage[]> {
  const output: Record<string, PanelMessage[]> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(CHAT_PREFIX)) continue
      const parsed = JSON.parse(localStorage.getItem(key) || 'null') as unknown
      if (Array.isArray(parsed)) output[key.slice(CHAT_PREFIX.length)] = parsed as PanelMessage[]
    }
  } catch { /* 本地会话损坏时从空记录开始 */ }
  return output
}

export function AiWorkspace() {
  const queryClient = useQueryClient()
  const location = useLocation()
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogSeed, setDialogSeed] = useState<{ from?: string; to?: string; goal?: string; contextLabel?: string; pageId?: string }>({})
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [confirmKind, setConfirmKind] = useState<'save' | 'decision' | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<string | null>(null)
  const [rangeBusy, setRangeBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [chatFocus, setChatFocus] = useState(0)
  const [conversations, setConversations] = useState<Record<string, PanelMessage[]>>(loadConversations)
  const broughtRef = useRef(false)

  const tasksQuery = useQuery({ queryKey: TASKS_KEY, queryFn: fetchTasks, staleTime: 5_000 })
  const snapshotsQuery = useQuery({ queryKey: SNAPSHOTS_KEY, queryFn: fetchCompassSnapshots, staleTime: 300_000 })
  const tasks = tasksQuery.data?.tasks ?? []
  const snapshots = snapshotsQuery.data
  const activeTask = useMemo(
    () => tasks.find(task => task.id === activeTaskId) ?? null,
    [tasks, activeTaskId],
  )

  useEffect(() => {
    if (!tasks.length) {
      setActiveTaskId(null)
      return
    }
    if (activeTaskId && tasks.some(task => task.id === activeTaskId)) return
    setActiveTaskId(tasks[0].id)
  }, [tasks, activeTaskId])

  const dates = snapshots?.dates ?? []
  const range = useMemo(() => {
    const from = activeTask?.params?.from_date
    const to = activeTask?.params?.to_date
    return defaultRange(dates, typeof to === 'string' ? to : undefined, typeof from === 'string' ? from : undefined)
  }, [activeTask, dates])

  const compareQuery = useQuery({
    queryKey: ['ai-workspace', 'compare', range.from, range.to],
    queryFn: () => fetchCompassCompare(range.from, range.to),
    enabled: Boolean(activeTask && range.from && range.to),
    retry: false,
    staleTime: 30_000,
  })

  const activeMessages = activeTaskId ? conversations[activeTaskId] ?? [] : []
  const activeTaskIdRef = useRef(activeTaskId)
  activeTaskIdRef.current = activeTaskId

  const setMessages = useCallback<Dispatch<SetStateAction<PanelMessage[]>>>((updater) => {
    const id = activeTaskIdRef.current
    if (!id) return
    setConversations(prev => {
      const current = prev[id] ?? []
      const next = typeof updater === 'function' ? (updater as (value: PanelMessage[]) => PanelMessage[])(current) : updater
      return { ...prev, [id]: next.slice(-120) }
    })
  }, [])

  useEffect(() => {
    if (!activeTaskId) return
    try {
      localStorage.setItem(chatKey(activeTaskId), JSON.stringify(activeMessages.slice(-120)))
    } catch { /* 本地存储不可用时仅保留内存态 */ }
  }, [activeMessages, activeTaskId])

  useEffect(() => {
    if (!snapshots || broughtRef.current) return
    const params = new URLSearchParams(location.search)
    const hasContext = ['from_page', 'from_page_id', 'from_symbol', 'snap', 'from_date', 'to_date', 'goal'].some(key => params.get(key))
    if (!hasContext) return
    broughtRef.current = true
    const label = params.get('from_page') || undefined
    const snap = params.get('snap') || undefined
    const from = params.get('from_date') || undefined
    const to = params.get('to_date') || snap || undefined
    const goal = params.get('goal') || (label ? `基于${label}当前页面发起研究，先对比最近两期资产罗盘变化并解释主要驱动。` : undefined)
    setDialogSeed({ from, to, goal, contextLabel: label, pageId: params.get('from_page_id') || undefined })
    setDialogOpen(true)
  }, [snapshots, location.search])

  const updateTaskCache = useCallback((task: ResearchTask) => {
    queryClient.setQueryData<TaskListResponse>(TASKS_KEY, previous => {
      if (!previous) return previous
      if (!previous.tasks.some(item => item.id === task.id)) return { tasks: [task, ...previous.tasks] }
      return { tasks: previous.tasks.map(item => item.id === task.id ? task : item) }
    })
  }, [queryClient])

  const insight = compareQuery.data ? buildInsight(compareQuery.data) : null

  const handleCreate = async (input: NewTaskInput) => {
    if (!snapshots) return
    setCreating(true)
    setDialogError(null)
    try {
      const res = await createTask({
        title: '资产罗盘跨期对比',
        goal: input.goal,
        page_id: dialogSeed.pageId || 'ai.workspace',
        method: 'asset_compass',
        method_version: snapshots.method_version,
        params: { from_date: input.fromDate, to_date: input.toDate },
        data_cutoff: snapshots.data_cutoff || input.toDate,
        snapshot_ref: input.toDate,
        status: 'active',
      })
      queryClient.setQueryData<TaskListResponse>(TASKS_KEY, previous => ({
        tasks: [res.task, ...(previous?.tasks ?? []).filter(task => task.id !== res.task.id)],
      }))
      setActiveTaskId(res.task.id)
      setDialogOpen(false)
      setDialogSeed({})
      setReceipt(null)
      setActionError(null)
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(false)
    }
  }

  const handleRangeChange = async (nextFrom: string, nextTo: string) => {
    if (!activeTask || rangeBusy || !nextFrom || !nextTo) return
    if (nextFrom === range.from && nextTo === range.to) return
    const previousTask = activeTask
    const nextParams = { ...(activeTask.params ?? {}), from_date: nextFrom, to_date: nextTo }
    updateTaskCache({ ...activeTask, params: nextParams, snapshot_ref: nextTo })
    setRangeBusy(true)
    setActionError(null)
    setReceipt(null)
    try {
      const res = await updateTask(activeTask.id, { params: nextParams, snapshot_ref: nextTo })
      updateTaskCache(res.task)
    } catch (error) {
      updateTaskCache(previousTask)
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setRangeBusy(false)
    }
  }

  const openConfirm = (kind: 'save' | 'decision') => {
    if (!compareQuery.data || !insight) return
    setConfirmError(null)
    setConfirmKind(kind)
  }

  const handleConfirmSave = async () => {
    if (!activeTask || !insight || !compareQuery.data) return
    const conclusion = `${insight.title}。${insight.summary}`
    setSaving(true)
    setConfirmError(null)
    try {
      const res = await appendTaskDecision(activeTask.id, {
        note: conclusion,
        conclusion,
        result_summary: insight.summary,
        goal: activeTask.goal,
      })
      updateTaskCache(res.task)
      setConfirmKind(null)
      setReceipt('已保存到研究任务，并记入决策日志。')
    } catch (error) {
      setConfirmError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const pageContext = useMemo(() => ({
    page: 'AI 工作台',
    page_id: 'ai.workspace',
    action_ids: ['compass_save_decision'],
    domain: 'AI 工作台',
    dataset: 'research_tasks',
    filters: {
      ...(activeTask ? { task_id: activeTask.id } : {}),
      ...(range.from ? { from_date: range.from } : {}),
      ...(range.to ? { to_date: range.to } : {}),
    },
  }), [activeTask, range.from, range.to])
  usePageContext(pageContext, true, 1)

  const compareLoading = Boolean(activeTask && (snapshotsQuery.isLoading || (range.from && range.to && compareQuery.isLoading)))
  const compareError = compareQuery.error ?? (activeTask && snapshotsQuery.error && !snapshots ? snapshotsQuery.error : tasksQuery.error)
  const tasksLoading = tasksQuery.isLoading

  return (
    <FxPage>
      <ResearchHeader
        title="AI 工作台"
        path="总览：AI 工作台"
        context={{ page: 'AI 工作台', page_id: 'ai.workspace', action_ids: ['compass_save_decision'], domain: 'AI 工作台', dataset: 'research_tasks' }}
        titleExtra={<span className="pb-aw-badge">已发布数据</span>}
      />
      <div className="pbcio-body pb-aw-body">
        <div className="pb-aw-grid">
          <TaskSidebar
            tasks={tasks}
            loading={tasksLoading}
            error={activeTask ? null : tasksQuery.error}
            activeTaskId={activeTaskId}
            onSelect={taskId => { setActiveTaskId(taskId); setReceipt(null); setActionError(null) }}
            onNew={() => { setDialogSeed({}); setDialogError(null); setDialogOpen(true) }}
          />
          <ResultCanvas
            task={activeTask}
            snapshots={snapshots}
            compare={compareQuery.data}
            range={range}
            loading={compareLoading || !!tasksLoading && !activeTask}
            error={activeTask ? compareError : (tasksQuery.error && !tasksLoading ? tasksQuery.error : null)}
            rangeBusy={rangeBusy}
            actionError={actionError}
            receipt={receipt}
            onRangeChange={(from, to) => { void handleRangeChange(from, to) }}
            onRetry={() => { void snapshotsQuery.refetch(); if (activeTask) void compareQuery.refetch(); else void tasksQuery.refetch() }}
            onAction={openConfirm}
            onFollowUp={() => setChatFocus(value => value + 1)}
            onNew={() => { setDialogSeed({}); setDialogError(null); setDialogOpen(true) }}
          />
          <AssistantPanel
            task={activeTask}
            compare={compareQuery.data}
            range={range}
            messages={activeMessages}
            setMessages={setMessages}
            focusSignal={chatFocus}
            onTaskRefresh={() => { void tasksQuery.refetch() }}
          />
        </div>
      </div>
      <NewTaskDialog
        open={dialogOpen}
        dates={dates}
        initialFrom={dialogSeed.from}
        initialTo={dialogSeed.to}
        initialGoal={dialogSeed.goal}
        contextLabel={dialogSeed.contextLabel}
        busy={creating}
        error={dialogError}
        onClose={() => { if (!creating) { setDialogOpen(false); setDialogSeed({}); setDialogError(null) } }}
        onSubmit={input => { void handleCreate(input) }}
      />
      <ConfirmDialog
        open={confirmKind !== null}
        title="确认保存？"
        description={`将把本次结论写入研究任务「${activeTask?.title ?? ''}」，并记入决策日志。确认后立即执行，可在任务列表查看。`}
        busy={saving}
        error={confirmError}
        onCancel={() => { if (!saving) { setConfirmKind(null); setConfirmError(null) } }}
        onConfirm={() => { void handleConfirmSave() }}
      />
    </FxPage>
  )
}
