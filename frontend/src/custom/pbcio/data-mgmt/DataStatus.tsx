// task-69 v4 运行状态页（规格 ux-dm-v3v4-spec.md M5/§4）：
// ①今日计划执行概览（异常置顶：失败→水位过期→运行中→正常）
// ②数据水位（落后 > DM.stale_warn_days 置顶）。0 新增 API：只读 GET /sources、/jobs?summary=true。
// ResearchHeader 在 Data.tsx Status() 注册（page_id=data.status，action_ids=[]，本批不挂 AI 入口）。

import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import { Button, Notice } from '../ui'
import { DM, daysBehind, fmtPbcioTime, planStaleWarnDays } from './config'
import { FAILED_JOB_STATUSES } from './shared'
import type { ScheduleRow } from './shared'

/** +08 日历日字符串（今日结果归属，规格 :70/:170）。 */
export function today08(now: number = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}

/** 作业创建时刻的 +08 日历日；非法时间返回 null。 */
export function jobDay08(iso: string): string | null {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  return new Date(at + 8 * 3600_000).toISOString().slice(0, 10)
}

const STATE_RANK = { failed: 0, stale: 1, running: 2, normal: 3, disabled: 4 } as const
type PlanState = keyof typeof STATE_RANK

/** 运行状态页内容（Data.tsx Status() 组装 ResearchHeader + 本组件）。 */
export function DataStatusPage() {
  const queryClient = useQueryClient()
  // task-91: 失败立即进入错误态。默认 3 次指数退避会把错误推迟约 7s，用户只看到静默 loading。
  const sourcesQuery = useQuery({
    queryKey: QK.pbcioSources,
    queryFn: api.pbcioSources,
    refetchInterval: DM.refresh_interval_sec * 1000,
    retry: false
  })
  const jobsQuery = useQuery({
    queryKey: QK.pbcioJobs,
    queryFn: api.pbcioJobs,
    refetchInterval: DM.refresh_interval_sec * 1000,
    retry: false
  })
  const retry = useMutation({
    mutationFn: (id: string) => api.pbcioRetry(id),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) }
  })

  const plans = (sourcesQuery.data?.schedules ?? []) as unknown as ScheduleRow[]
  const planCoverage = sourcesQuery.data?.plan_coverage ?? {}
  const sources = sourcesQuery.data?.sources ?? []
  const jobs = jobsQuery.data?.jobs ?? []

  const loading = sourcesQuery.isLoading || jobsQuery.isLoading
  const errored = sourcesQuery.error ?? jobsQuery.error
  if (loading) return <Notice loading />
  if (errored) return <Notice error={errored} onRetry={() => { void sourcesQuery.refetch(); void jobsQuery.refetch() }} />

  const today = today08()
  const todayJobs = jobs.filter(job => jobDay08(job.created_at) === today)
  const enabledPlans = plans.filter(plan => plan.enabled)
  const succeededToday = todayJobs.filter(job => job.status === 'succeeded').length
  const failedToday = todayJobs.filter(job => FAILED_JOB_STATUSES.has(job.status)).length
  const runningToday = todayJobs.filter(job => job.status === 'running' || job.status === 'queued').length

  // 今日执行表（规格 M5）：作业按 source+dataset 归计划；状态优先级 失败→水位过期→运行中→正常。
  const planRows = plans.map((plan, index) => {
    const own = todayJobs.filter(job =>
      job.request.source === plan.request?.source && job.request.dataset === plan.request?.dataset)
    const failedJob = own
      .filter(job => FAILED_JOB_STATUSES.has(job.status))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null
    const runningJob = own.find(job => job.status === 'running' || job.status === 'queued') ?? null
    const coverage = planCoverage[plan.id]
    const behind = daysBehind(coverage?.last_date)
    const enabled = plan.enabled !== false
    const stale = enabled && behind !== null && behind > planStaleWarnDays(plan.label, plan.request?.source)
    const state: PlanState = !enabled ? 'disabled' : failedJob ? 'failed' : stale ? 'stale' : runningJob ? 'running' : 'normal'
    const succeeded = own.filter(job => job.status === 'succeeded').length
    return { plan, coverage, stale, state, failedJob, runningJob, succeeded, index }
  })
  planRows.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.index - b.index)

  // 数据水位表（规格 M5）：无 last_date 整行不渲染；落后置顶加橙左缘。
  // 整改批次 5：数据集列走批次 1 的 dataset_labels 中文标签口径（与 PlanTable/
  // 数据源卡同一表达式，缺词条回退原键），补数链接仍用原始键。
  const waterRows = sources
    .flatMap((source, sourceIndex) =>
      (source.coverage ?? []).map((coverage, coverageIndex) => ({
        key: `${source.name}:${coverage.dataset}`,
        source: source.name,
        dataset: coverage.dataset,
        datasetLabel: source.dataset_labels?.[coverage.dataset] || coverage.dataset,
        lastDate: coverage.last_date,
        rows: coverage.rows,
        behind: daysBehind(coverage.last_date),
        order: sourceIndex * 1000 + coverageIndex
      })))
    .filter(row => Boolean(row.lastDate))
  const waterRank = (row: { behind: number | null }) =>
    row.behind !== null && row.behind > DM.stale_warn_days ? 0 : 1
  waterRows.sort((a, b) => waterRank(a) - waterRank(b) || a.order - b.order)

  const dotCls: Record<PlanState, string> = {
    failed: 'bg-danger',
    stale: 'bg-warning',
    running: 'bg-accent',
    normal: 'bg-bear',
    disabled: 'bg-muted'
  }
  const stateLabel: Record<PlanState, string> = {
    failed: '失败',
    stale: '水位过期',
    running: '运行中',
    normal: '正常',
    disabled: '已停用'
  }
  const stateCls: Record<PlanState, string> = {
    failed: 'font-semibold text-danger',
    stale: 'font-semibold text-[#B54708]',
    running: '',
    normal: '',
    disabled: 'text-secondary'
  }
  const edgeCls: Partial<Record<PlanState, string>> = {
    failed: 'shadow-[inset_2.5px_0_0_#E5484D]',
    stale: 'shadow-[inset_2.5px_0_0_#F79009]'
  }

  return (
    <div className="space-y-5">
      <section aria-label="今日执行" className="space-y-2">
        <h2 className="text-sm font-medium">今日执行</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded border border-border p-2 text-xs">
            <div className="text-secondary">今日应跑</div>
            <div className="text-xl font-semibold tabular-nums">{enabledPlans.length}<span className="ml-1 text-xs font-normal text-secondary">个计划</span></div>
            <div className="text-secondary">已启用计划的总数</div>
          </div>
          <div className="rounded border border-border p-2 text-xs">
            <div className="text-secondary">已完成</div>
            <div className="text-xl font-semibold tabular-nums">{succeededToday}<span className="ml-1 text-xs font-normal text-secondary">/ {enabledPlans.length}</span></div>
            <div className="text-secondary">今日成功完成的作业</div>
          </div>
          <div className="rounded border border-border p-2 text-xs">
            <div className="text-secondary">失败</div>
            <div className="text-xl font-semibold tabular-nums text-danger">{failedToday}<span className="ml-1 text-xs font-normal text-secondary">个</span></div>
            <div className="text-secondary">失败作业可一键重跑</div>
          </div>
          <div className="rounded border border-border p-2 text-xs">
            <div className="text-secondary">运行中</div>
            <div className="text-xl font-semibold tabular-nums">{runningToday}<span className="ml-1 text-xs font-normal text-secondary">个</span></div>
            <div className="text-secondary">运行中和排队中的作业</div>
          </div>
        </div>
        {jobs.length === 0
          ? <p className="text-xs text-secondary">暂无运行记录</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-secondary">
                    <th className="py-1 pr-2 font-medium">状态</th>
                    <th className="py-1 pr-2 font-medium">计划</th>
                    <th className="py-1 pr-2 font-medium">上次产出</th>
                    <th className="py-1 pr-2 font-medium">更新时间</th>
                    <th className="py-1 pr-2 text-right font-medium">今日结果</th>
                    <th className="py-1 pr-2 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {planRows.map(row => (
                    <tr key={row.plan.id} data-element="status-row" data-state={row.state}>
                      <td className={`px-2 py-1 ${edgeCls[row.state] ?? ''}`}>
                        <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${dotCls[row.state]}`} aria-hidden />
                        <span className={stateCls[row.state]}>{stateLabel[row.state]}</span>
                      </td>
                      <td className="px-2 py-1">
                        <div className="font-medium">{row.plan.label || row.plan.name || row.plan.id}</div>
                        <div className="text-secondary">{row.plan.id}</div>
                      </td>
                      <td className="px-2 py-1">
                        {row.coverage?.last_date
                          ? <span className={`font-semibold ${row.stale ? 'text-[#B54708]' : ''}`}>{row.coverage.last_date}</span>
                          : <span className="text-secondary">—</span>}
                      </td>
                      <td className="px-2 py-1 text-secondary">
                        {row.coverage?.updated_at ? fmtPbcioTime(row.coverage.updated_at) : '—'}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {row.succeeded} / {row.plan.enabled ? 1 : 0}
                        {row.runningJob && <span className="ml-1 text-secondary">运行中</span>}
                      </td>
                      <td className="px-2 py-1">
                        {row.state === 'disabled'
                          ? <span className="text-secondary">—</span>
                          : row.failedJob
                          ? <Button onClick={() => retry.mutate(row.failedJob.id)}>重跑</Button>
                          : row.stale
                            ? (
                              <Link
                                className="text-accent underline"
                                to={`/research/sources?dataset=${encodeURIComponent(row.plan.request?.dataset ?? '')}`}
                              >补数</Link>
                            )
                            : row.runningJob
                              ? (
                                <Link
                                  className="text-secondary"
                                  to={`/research/tasks?job=${encodeURIComponent(row.runningJob.id)}`}
                                >详情</Link>
                              )
                              : <span className="text-secondary">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {waterRows.length > 0 && (
        <section aria-label="数据水位" className="space-y-2">
          <h2 className="text-sm font-medium">数据水位</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-left text-secondary">
                  <th className="py-1 pr-2 font-medium">数据源、数据集</th>
                  <th className="py-1 pr-2 font-medium">最新水位</th>
                  <th className="py-1 pr-2 text-right font-medium">落后</th>
                  <th className="py-1 pr-2 text-right font-medium">行数</th>
                  <th className="py-1 pr-2 font-medium">状态</th>
                  <th className="py-1 pr-2 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {waterRows.map(row => {
                  const stale = waterRank(row) === 0
                  return (
                    <tr key={row.key} data-element="water-row">
                      <td className={`px-2 py-1 ${stale ? 'shadow-[inset_2.5px_0_0_#F79009]' : ''}`}>
                        <span className="font-medium">{row.source}</span>{' '}
                        <span className="text-secondary">{row.datasetLabel}</span>
                      </td>
                      <td className={`px-2 py-1 font-semibold ${stale ? 'text-[#B54708]' : ''}`}>{row.lastDate}</td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        <span className={stale ? 'font-semibold text-[#b42318]' : ''}>
                          {row.behind !== null ? `${row.behind} 天` : '—'}
                        </span>
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {typeof row.rows === 'number' ? row.rows.toLocaleString('en-US') : '—'}
                      </td>
                      <td className={`px-2 py-1 ${stale ? 'font-semibold text-[#B54708]' : ''}`}>
                        {stale ? '落后' : '正常'}
                      </td>
                      <td className="px-2 py-1">
                        {stale
                          ? (
                            <Link
                              className="text-accent underline"
                              to={`/research/sources?dataset=${encodeURIComponent(row.dataset)}`}
                            >补数</Link>
                          )
                          : <span className="text-secondary">—</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
