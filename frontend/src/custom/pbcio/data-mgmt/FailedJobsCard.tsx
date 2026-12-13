// task-69 v3-② 失败任务卡（规格 ux-dm-v3v4-spec.md M2）。
// 24h 窗口（DM.jobs_summary_window_h）内失败类作业聚合；0 条整块隐藏。

import { DM } from './config'
import { Button } from '../ui'
import { FAILED_JOB_STATUSES, statusClass, statusLabel } from './shared'
import type { JobSummary } from './shared'

/** 失败任务卡：红点 + 状态 + #id + 请求 + 错误摘要（单行截断，title 全文）+ 重试次数。 */
export function FailedJobsCard({ jobs, onRetry, onDetail }: {
  jobs: JobSummary[]
  onRetry: (id: string) => void
  onDetail: (id: string) => void
}) {
  const cutoff = Date.now() - DM.jobs_summary_window_h * 3600_000
  const rows = jobs.filter(job => {
    const at = Date.parse(job.created_at)
    return FAILED_JOB_STATUSES.has(job.status) && Number.isFinite(at) && at >= cutoff
  })
  if (!rows.length) return null
  return (
    <section aria-label="失败任务" className="space-y-2">
      <h2 className="text-sm font-medium">失败任务（{rows.length}）</h2>
      <div className="divide-y divide-border rounded border border-border">
        {rows.map(job => {
          const summary = [job.error_category, job.error].filter(Boolean).join(' · ')
          return (
            <div key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-xs" data-element="failed-row">
              <span className="h-2 w-2 shrink-0 rounded-full bg-danger" aria-hidden />
              <span className={statusClass(job.status)} data-status={job.status}>{statusLabel(job.status)}</span>
              <code className="break-all">#{job.id}</code>
              <span className="text-secondary">{job.request.source} · {job.request.dataset}</span>
              <span className="min-w-0 max-w-64 truncate text-secondary" title={job.error || summary}>
                {summary || '—'}（重试 {job.attempts} 次）
              </span>
              <span className="ml-auto flex gap-2">
                <Button onClick={() => onRetry(job.id)}>一键重跑</Button>
                <Button onClick={() => onDetail(job.id)}>详情</Button>
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}
