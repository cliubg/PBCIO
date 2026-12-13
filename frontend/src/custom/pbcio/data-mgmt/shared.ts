// task-69 v3/v4 共享状态语义与行类型（从 DataMgmt.tsx 挪出，规格 ux-dm-v3v4-spec.md §5）。
// 挪出原因：SyncFormQuick/FailedJobsCard/RunsTable 需要这些符号，而 DataMgmt 又要 import
// 它们组装页面——直接互 import 会形成循环（DataMgmt 头注释约定避免循环）。

import type { ResearchJob, ResearchRow } from '@/lib/pbcioTypes'

/** 计划行（PUT /schedules 全量替换的单元；行字段以规格 §4 端点契约为准）。 */
export interface ScheduleRow extends ResearchRow {
  id: string
  label?: string
  name?: string
  enabled: boolean
  interval_minutes: number
  priority?: number
  request: { source: string; dataset: string; params: ResearchRow }
}

/** 作业行（GET /jobs?summary=true 在 ResearchJob 之上的运行时补充字段）。 */
export type JobSummary = ResearchJob & {
  rows_received?: number | null
  error_category?: string | null
  retry_at?: string | null
}

// 状态语义（规格 §6.1）：计划与作业同语义共用此色表。
// bull/bear 本是价格色，此处仅复用绿值表达「成功」。
const STATUS_CLS: Record<string, string> = {
  succeeded: 'text-bear',
  running: 'text-accent',
  queued: 'text-secondary',
  skipped: 'text-secondary',
  partial: 'text-secondary',
  dispatched: 'text-secondary',
  cancelled: 'text-secondary',
  permission_failed: 'text-danger',
  upstream_failed: 'text-danger',
  failed: 'text-danger',
  not_configured: 'text-secondary',
  not_enabled: 'text-secondary',
  not_tested: 'text-secondary',
  not_synced: 'text-secondary'
}

const STATUS_TEXT: Record<string, string> = {
  succeeded: '成功',
  running: '同步中',
  queued: '排队中',
  skipped: '已跳过',
  partial: '部分成功',
  dispatched: '分批任务已结束',
  cancelled: '已取消',
  permission_failed: '权限失败',
  upstream_failed: '上游失败',
  failed: '失败',
  not_configured: '未配置',
  not_enabled: '未启用',
  not_tested: '未测试',
  not_synced: '未同步'
}

export function statusClass(status: string): string {
  return STATUS_CLS[status] ?? 'text-secondary'
}

export function statusLabel(status: string): string {
  return STATUS_TEXT[status] ?? status
}

/** 作业终态（detail 查询停轮询判定）。 */
export const JOB_TERMINAL = new Set(['succeeded', 'failed', 'skipped', 'partial', 'dispatched', 'cancelled'])

/** 失败类状态：失败任务卡聚合与运行历史「重跑」按钮同口径（规格 M2）。 */
export const FAILED_JOB_STATUSES = new Set(['failed', 'permission_failed', 'upstream_failed'])

/** 错误对象 → 展示文案（400 中文内联直显用）。 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return String(error)
}
