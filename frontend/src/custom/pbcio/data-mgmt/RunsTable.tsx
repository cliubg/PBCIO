// task-69 v3-③ 运行历史（规格 ux-dm-v3v4-spec.md M3）：按计划分组、耗时、错误摘要、
// detail 展开、新提交高亮。替换原 JobFlow 组装位；JobFlow 组件保留（既有测试仍 import）。

import { Fragment } from 'react'
import { Button } from '../ui'
import { DM, fmtPbcioTime } from './config'
import { FAILED_JOB_STATUSES, statusClass, statusLabel } from './shared'
import type { JobSummary, ScheduleRow } from './shared'

/** 分组：计划按 source+dataset 命中 → 计划 label（缺省 plan.id）；无匹配 → 手工补数与临时任务。 */
export function planGroup(job: JobSummary, plans: ScheduleRow[]): { key: string; label: string; sub: string } {
  const plan = plans.find(item =>
    item.request?.source === job.request.source && item.request?.dataset === job.request.dataset)
  if (plan) {
    return {
      key: plan.id,
      label: plan.label || plan.name || plan.id,
      sub: `${plan.id}（${plan.request.source}、${plan.request.dataset}）`
    }
  }
  return { key: '__manual__', label: '手工补数与临时任务', sub: '无匹配计划，来自手工补数或临时提交' }
}

/** 耗时格式化：<1 分钟秒（1 位小数），<1 小时 分秒，≥1 小时时分。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSec = Math.round(ms / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours > 0) return `${hours}h${minutes}m`
  if (minutes > 0) return `${minutes}m${seconds}s`
  return `${seconds}s`
}

/** 行耗时：finished−started；running 用 now−started；未开始 —（规格 M3）。 */
export function jobDuration(job: JobSummary, now: number = Date.now()): string {
  if (!job.started_at) return '—'
  const started = Date.parse(job.started_at)
  if (!Number.isFinite(started)) return '—'
  const end = job.finished_at ? Date.parse(job.finished_at) : now
  if (!Number.isFinite(end)) return '—'
  return formatDuration(end - started)
}

/** 请求/参数摘要：source、dataset [、symbol] [、起→止 / 交易日]。 */
export function requestSummary(job: JobSummary): string {
  const params = (job.request.params ?? {}) as Record<string, unknown>
  const bits = [job.request.source, job.request.dataset]
  const symbol = params.symbol ?? params.ts_code
  if (typeof symbol === 'string' && symbol) bits.push(symbol)
  const start = params.start_date ?? params.start
  const end = params.end_date ?? params.end
  if (typeof start === 'string' && typeof end === 'string' && start && end) {
    bits.push(`${start.slice(0, 10)} → ${end.slice(0, 10)}`)
  } else if (typeof params.date === 'string' && params.date) {
    bits.push(params.date)
  }
  return bits.join('、')
}

/** 运行历史：窗口内按计划分组表格；默认窗 0 行整块隐藏，扩窗后仍 0 给一句最小提示。 */
export function RunsTable({ jobs, plans, highlightId, expandedId, detail, onExpand, onRetry, windowHours, onViewOlder }: {
  jobs: JobSummary[]
  plans: ScheduleRow[]
  highlightId?: string | null
  expandedId?: string | null
  detail?: JobSummary | null
  onExpand: (id: string | null) => void
  onRetry: (id: string) => void
  windowHours: number
  onViewOlder?: () => void
}) {
  const cutoff = Date.now() - windowHours * 3600_000
  const rows = jobs.filter(job => {
    const at = Date.parse(job.created_at)
    return Number.isFinite(at) && at >= cutoff
  })
  if (!rows.length) {
    return windowHours > DM.jobs_summary_window_h
      ? <p className="text-xs text-secondary">近 {Math.round(windowHours / 24)} 天没有运行记录。手工补数提交后会出现在这里，自动计划运行后同样有记录。</p>
      : null
  }
  const olderExists = jobs.length > rows.length
  const groups: { key: string; label: string; sub: string; rows: JobSummary[] }[] = []
  for (const job of rows) {
    const group = planGroup(job, plans)
    const found = groups.find(item => item.key === group.key)
    if (found) found.rows.push(job)
    else groups.push({ ...group, rows: [job] })
  }
  return (
    <section aria-label="运行历史" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">运行历史（{rows.length}）</h2>
        {olderExists && windowHours === DM.jobs_summary_window_h && onViewOlder && (
          <Button onClick={onViewOlder}>查看更早（7 天）</Button>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-left text-secondary">
              <th className="py-1 pr-2 font-medium">状态</th>
              <th className="py-1 pr-2 font-medium">作业</th>
              <th className="py-1 pr-2 font-medium">请求 / 参数</th>
              <th className="py-1 pr-2 font-medium">创建 → 完成</th>
              <th className="py-1 pr-2 font-medium">耗时</th>
              <th className="py-1 pr-2 font-medium">产出</th>
              <th className="py-1 pr-2 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(group => (
              <Fragment key={group.key}>
                <tr className="bg-surface" data-element="runs-group">
                  <td colSpan={7} className="px-2 py-1 font-medium">
                    {group.label}
                    <span className="ml-1.5 font-normal text-secondary">{group.sub}</span>
                  </td>
                </tr>
                {group.rows.map(job => {
                  const expanded = expandedId === job.id
                  const highlighted = highlightId === job.id
                  const received = job.rows_received ??
                    (typeof job.result?.rows_received === 'number' ? job.result.rows_received : null)
                  return (
                    <Fragment key={job.id}>
                      <tr
                        className={highlighted ? 'bg-[#eff6ff]' : undefined}
                        data-element="runs-row"
                        data-job={job.id}
                      >
                        <td className="px-2 py-1">
                          <span className={statusClass(job.status)} data-status={job.status}>{statusLabel(job.status)}</span>
                        </td>
                        <td className="px-2 py-1">
                          <code className="break-all">#{job.id}</code>
                          {highlighted && (
                            <span className="ml-1 rounded bg-accent/10 px-1 py-px text-[10px] text-accent">刚提交</span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-secondary">{requestSummary(job)}</td>
                        <td className="px-2 py-1 text-secondary">
                          {fmtPbcioTime(job.created_at)}
                          {job.finished_at ? ` → ${fmtPbcioTime(job.finished_at)}` : ''}
                        </td>
                        <td className="px-2 py-1 text-secondary">{jobDuration(job)}</td>
                        <td className="px-2 py-1 text-secondary">{received !== null ? `${received} 行` : '—'}</td>
                        <td className="px-2 py-1">
                          <span className="flex gap-2">
                            {FAILED_JOB_STATUSES.has(job.status) && (
                              <Button onClick={() => onRetry(job.id)}>重跑</Button>
                            )}
                            <Button onClick={() => onExpand(expanded ? null : job.id)}>
                              {expanded ? '收起 ▲' : '详情 ▼'}
                            </Button>
                          </span>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-elevated" data-element="runs-detail">
                          <td colSpan={7} className="px-2 py-1.5">
                            {!detail
                              ? <span className="text-secondary">读取详情…</span>
                              : (
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                                  <span className="text-secondary">已尝试 {detail.attempts} 次</span>
                                  {detail.error_category && (
                                    <span className="text-secondary">错误类别 {detail.error_category}</span>
                                  )}
                                  {detail.child_progress && (
                                    <span className="text-secondary">
                                      本批 {detail.child_progress.total} 个子任务已完成 {detail.child_progress.total - detail.child_progress.active} 个
                                    </span>
                                  )}
                                  {detail.error && <span className="text-danger">{detail.error}</span>}
                                  <Button onClick={() => onExpand(null)}>收起</Button>
                                </div>
                              )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
