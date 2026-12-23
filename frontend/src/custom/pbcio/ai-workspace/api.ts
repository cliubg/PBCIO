/** AI 工作台 API 客户端：研究任务、资产罗盘快照与确认保存。 */

export type Quad = 'M1' | 'M2' | 'M3' | 'M4'

export interface CompassScore {
  name: string
  display_name: string
  胜率: number
  赔率: number
  动量: number
  基本面: number
  流动性: number
  反转: number
  便宜: number
  quad: Quad
  quad_name: string
  quad_action: string
}

export interface CompassCompareRow {
  name: string
  display_name: string
  from: CompassScore
  to: CompassScore
  win_change: number | null
  odds_change: number | null
  quad_changed: boolean
}

export interface CompassCompare {
  from_date: string
  to_date: string
  assets: CompassCompareRow[]
  changed_groups: Array<{
    name: string
    display_name: string
    from: Quad
    to: Quad
    from_name: string
    to_name: string
  }>
  method_id: string
  method_version: string
  data_cutoff?: string
  note?: string
}

export interface CompassSnapshots {
  dates: string[]
  latest: string | null
  method_id: string
  method_version: string
  data_cutoff?: string
  snapshot_count?: number
  sources?: string[]
}

export interface TaskDecision {
  note?: string
  created_at?: string
  [key: string]: unknown
}

export interface ResearchTask {
  id: string
  title: string
  goal?: string
  page_id?: string
  method?: string
  method_version?: string
  params?: { from_date?: string; to_date?: string; [key: string]: unknown }
  data_cutoff?: string
  snapshot_ref?: string
  result_summary?: string
  conclusion?: string
  status?: string
  decisions?: TaskDecision[]
  created_at?: string
  updated_at?: string
}

export interface TaskListResponse {
  tasks: ResearchTask[]
}

export interface TaskResponse {
  task: ResearchTask
  ok: boolean
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    let detail = ''
    try {
      const body = await res.json() as { detail?: unknown; message?: unknown }
      const raw = body.detail ?? body.message
      detail = typeof raw === 'string' ? raw : raw == null ? '' : JSON.stringify(raw)
    } catch { /* 非 JSON 或空响应走状态码文案 */ }
    throw new Error(detail || `请求失败：${res.status}`)
  }
  return res.json() as Promise<T>
}

export function fetchCompassSnapshots(): Promise<CompassSnapshots> {
  return requestJson<CompassSnapshots>('/api/custom/pbcio/compass/snapshots')
}

export function fetchCompassCompare(fromDate: string, toDate: string): Promise<CompassCompare> {
  const query = new URLSearchParams({ from_date: fromDate, to_date: toDate })
  return requestJson<CompassCompare>(`/api/custom/pbcio/compass/compare?${query.toString()}`)
}

export function fetchTasks(): Promise<TaskListResponse> {
  return requestJson<TaskListResponse>('/api/custom/assistant/tasks')
}

export function createTask(payload: Partial<ResearchTask>): Promise<TaskResponse> {
  return requestJson<TaskResponse>('/api/custom/assistant/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function updateTask(taskId: string, patch: Partial<ResearchTask>): Promise<TaskResponse> {
  return requestJson<TaskResponse>(`/api/custom/assistant/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export function appendTaskDecision(
  taskId: string,
  payload: { note: string; conclusion?: string; result_summary?: string; goal?: string },
): Promise<TaskResponse> {
  return requestJson<TaskResponse>(`/api/custom/assistant/tasks/${encodeURIComponent(taskId)}/decisions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}
