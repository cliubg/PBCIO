// PBCIO 数据管理页组件（实现规格 ux-dm-impl-spec.md §3/§6/§7）。
// 页面容器 + 七数据组件 + SyncFormV2 手动触发；状态色六值语义表来自规格 §6.1。
// 本文件不 import SourceManagement（避免 SourceManagement→DataMgmt 循环），不改 api.ts / 后端。

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchJob, ResearchRow, ResearchSource } from '@/lib/pbcioTypes'
import { Button, Notice, buttonClass, initialDates, inputClass } from '../ui'
import { DM, daysBehind, fmtPbcioTime } from './config'
import { pagesForSource } from './page_datasets'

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
type JobSummary = ResearchJob & {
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

const JOB_TERMINAL = new Set(['succeeded', 'failed', 'skipped', 'partial', 'dispatched', 'cancelled'])

/** 状态徽章（健康回执）：succeeded 展示「测试通过 <时间> (+08)」，失败类带原因。 */
export function StatusBadge({ displayStatus, error, errorCategory, checkedAt }: {
  displayStatus: string
  error?: string | null
  errorCategory?: string | null
  checkedAt?: string | null
}) {
  let text = statusLabel(displayStatus)
  if (displayStatus === 'succeeded') text = checkedAt ? `测试通过 ${fmtPbcioTime(checkedAt)}` : '测试通过'
  else if (displayStatus === 'permission_failed') text = error ? `权限失败 · ${error}` : '权限失败'
  else if (displayStatus === 'upstream_failed') text = error ? `上游失败 · ${error}` : errorCategory ? `上游失败 · ${errorCategory}` : '上游失败'
  else if (displayStatus === 'not_tested') text = '未测试'
  return <span className={`text-xs ${statusClass(displayStatus)}`} data-status={displayStatus}>{text}</span>
}

/** 水位行（数据源卡内）：无 last_date 整行隐藏（规格 §6.2）。 */
export function WatermarkRow({ lastDate, dateRole, updatedAt, rows }: {
  lastDate?: string | null
  dateRole?: string | null
  updatedAt?: string | null
  rows?: number
}) {
  if (!lastDate) return null
  const behind = daysBehind(lastDate)
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-secondary">
      <span>水位 {lastDate}{dateRole ? ` · ${dateRole}` : ''}</span>
      {typeof rows === 'number' && <span>· {rows} 行</span>}
      {behind !== null && behind > DM.stale_warn_days && <span className="text-warning">落后 {behind} 天</span>}
      {updatedAt && <span>{fmtPbcioTime(updatedAt)}</span>}
    </div>
  )
}

/** 数据源卡（设计稿模块一）：源名/数据集 chips/页面行/水位/健康回执/三动作。 */
export function SourceCard({ source, pages, watermark, onTest, onSync, testing }: {
  source: ResearchSource
  pages: string[]
  watermark?: { lastDate?: string | null; dateRole?: string | null; updatedAt?: string | null; rows?: number }
  onTest: () => void
  onSync: () => void
  testing?: boolean
}) {
  const connection = (source.connection_test ?? {}) as ResearchRow
  const displayStatus = String(connection.display_status ?? (source.enabled ? 'not_tested' : 'not_enabled'))
  const error = typeof connection.error === 'string' ? connection.error : null
  const errorCategory = typeof connection.error_category === 'string' ? connection.error_category : null
  const checkedAt = typeof connection.checked_at === 'string' ? connection.checked_at : null
  const unhealthy = displayStatus === 'permission_failed' || displayStatus === 'upstream_failed'
  return (
    <section className="rounded-lg border border-border bg-surface p-3" data-element="source-card">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{source.display_name || source.name}</div>
          <div className="text-xs text-secondary">{source.name}</div>
        </div>
        <StatusBadge displayStatus={displayStatus} error={error} errorCategory={errorCategory} checkedAt={checkedAt} />
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {source.datasets.map(dataset => (
          <span key={dataset} className="rounded bg-elevated px-1.5 py-0.5 text-xs text-secondary">{dataset}</span>
        ))}
      </div>
      {pages.length > 0 && <div className="mt-2 text-xs text-secondary">页面 {pages.join('、')}</div>}
      <WatermarkRow {...(watermark ?? {})} />
      {unhealthy && (
        <div className="mt-2 text-xs text-danger">
          {displayStatus === 'permission_failed' ? '权限失败' : '上游失败'}（数据同步将无法继续）
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={onTest} disabled={testing}>测试连接</Button>
        <Button onClick={onSync} disabled={!source.enabled}>立即同步</Button>
        <Link to="/settings?tab=data-sources" className={buttonClass}>配置</Link>
      </div>
    </section>
  )
}

/** 概览 stat（设计稿模块二）：数据集数+generation、最新水位、数据源数+已启用。 */
export function OverviewBar({ datasets, generation, latest, sources, enabled }: {
  datasets: number
  generation: number
  latest?: { date: string; dataset: string; updatedAt?: string | null } | null
  sources: number
  enabled: number
}) {
  return (
    <section aria-label="数据源概览" className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <div>
        <span className="text-secondary">数据集 </span>
        {datasets} 个
        <span className="ml-2 text-xs text-secondary">generation {generation}</span>
      </div>
      {latest && (
        <div>
          <span className="text-secondary">最新水位 </span>
          {latest.date} · {latest.dataset}
          {latest.updatedAt && <span className="ml-2 text-xs text-secondary">{fmtPbcioTime(latest.updatedAt)}</span>}
        </div>
      )}
      <div>
        <span className="text-secondary">数据源 </span>
        {sources} 个（已启用 {enabled}）
      </div>
    </section>
  )
}

/** 自动更新计划表（设计稿模块三）：0 条整块隐藏（规格 §6.2）。 */
export function PlanTable({ plans, planCoverage, onToggle, onRun, pendingId }: {
  plans: ScheduleRow[]
  planCoverage: Record<string, { scope: string; last_date: string | null; updated_at?: string | null }>
  onToggle: (id: string, next: boolean) => void
  onRun: (plan: ScheduleRow) => void
  pendingId?: string
}) {
  if (!plans.length) return null
  return (
    <section aria-label="自动更新计划" className="space-y-2">
      <h2 className="text-sm font-medium">自动更新计划</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-secondary">
              <th className="py-1 pr-3">计划</th>
              <th className="py-1 pr-3">请求</th>
              <th className="py-1 pr-3">周期</th>
              <th className="py-1 pr-3">优先级</th>
              <th className="py-1 pr-3">启用</th>
              <th className="py-1 pr-3">上次产出</th>
              <th className="py-1 pr-3">操作</th>
            </tr>
          </thead>
          <tbody>
            {plans.map(plan => {
              const coverage = planCoverage[plan.id]
              const label = String(plan.label || plan.name || plan.id)
              return (
                <tr key={plan.id} className="border-b border-border/60 align-top" data-element="plan-row">
                  <td className="py-2 pr-3">
                    <div>{label}</div>
                    <code className="break-all text-xs text-secondary">{plan.id}</code>
                  </td>
                  <td className="py-2 pr-3 text-xs">{plan.request?.source} · {plan.request?.dataset}</td>
                  <td className="py-2 pr-3 text-xs">{plan.interval_minutes} 分钟</td>
                  <td className="py-2 pr-3 text-xs">{plan.priority ?? 1}</td>
                  <td className="py-2 pr-3">
                    <input
                      type="checkbox"
                      aria-label={`启用 ${label}`}
                      checked={plan.enabled}
                      disabled={pendingId === plan.id}
                      onChange={event => onToggle(plan.id, event.target.checked)}
                    />
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {coverage?.last_date
                      ? <span>{coverage.last_date}{coverage.updated_at ? ` · ${fmtPbcioTime(coverage.updated_at)}` : ''}</span>
                      : <span className="text-secondary">—（尚无产出）{coverage?.updated_at ? ` · ${fmtPbcioTime(coverage.updated_at)}` : ''}</span>}
                  </td>
                  <td className="py-2 pr-3">
                    <Button disabled={pendingId === plan.id} onClick={() => onRun(plan)}>立即执行</Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-secondary">回写 = PUT /schedules 全量替换：带全部计划再改目标项，否则默认计划丢失。</p>
    </section>
  )
}

/** 作业流（设计稿模块四）：窗口内行渲染；过滤后 0 行整块隐藏（规格 §5/§6.2）。 */
export function JobFlow({ jobs, windowHours, onRetry, expandedId, detail, onExpand }: {
  jobs: JobSummary[]
  windowHours: number
  onRetry: (id: string) => void
  expandedId?: string | null
  detail?: ResearchJob | null
  onExpand: (id: string | null) => void
}) {
  const cutoff = Date.now() - windowHours * 3600_000
  const rows = jobs.filter(job => {
    const at = Date.parse(job.created_at)
    return Number.isFinite(at) && at >= cutoff
  })
  if (!rows.length) return null
  const succeeded = rows.filter(job => job.status === 'succeeded').length
  const running = rows.filter(job => job.status === 'queued' || job.status === 'running').length
  const failed = rows.filter(job => job.status === 'failed').length
  return (
    <section aria-label="作业流" className="space-y-2">
      <h2 className="text-sm font-medium">作业流（{rows.length}）</h2>
      <div className="flex flex-wrap gap-3 text-xs">
        <span className="text-bear">成功 {succeeded}</span>
        <span className="text-accent">运行中 {running}</span>
        <span className="text-danger">失败 {failed}</span>
      </div>
      <div className="space-y-2">
        {rows.map(job => {
          const received = job.rows_received ?? (typeof job.result?.rows_received === 'number' ? job.result.rows_received : null)
          const expanded = expandedId === job.id
          return (
            <div key={job.id} className="rounded border border-border p-2 text-xs" data-element="job-row">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <code className="break-all">{job.id}</code>
                <span className={statusClass(job.status)} data-status={job.status}>{statusLabel(job.status)}</span>
                <span className="text-secondary">创建 {fmtPbcioTime(job.created_at)}</span>
                {job.finished_at && <span className="text-secondary">完成 {fmtPbcioTime(job.finished_at)}</span>}
                {received !== null && <span className="text-secondary">产出 {received} 行</span>}
                {job.error_category && <span className="text-secondary">{job.error_category}</span>}
                {job.retry_at && <span className="text-secondary">重试 {fmtPbcioTime(job.retry_at)}</span>}
                {job.error && <span className="text-danger">{job.error}</span>}
                <span className="ml-auto flex gap-2">
                  <Button onClick={() => onExpand(expanded ? null : job.id)}>{expanded ? '收起' : '详情'}</Button>
                  {job.status === 'failed' && <Button onClick={() => onRetry(job.id)}>失败可重试</Button>}
                </span>
              </div>
              {expanded && (
                <div className="mt-2 rounded bg-elevated p-2">
                  {!detail
                    ? <span className="text-secondary">读取详情…</span>
                    : (
                      <>
                        <p>执行尝试 {detail.attempts} 次 · 状态 {statusLabel(detail.status)}</p>
                        {detail.child_progress && (
                          <p className="text-secondary">
                            本批共 {detail.child_progress.total} 个子任务，仍有 {detail.child_progress.active} 个在执行或等待。
                          </p>
                        )}
                        {detail.error && <p className="text-danger">{detail.error}</p>}
                      </>
                    )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** 当日 API 额度（设计稿模块六）：字段缺失或非法 → 整块隐藏（规格 §6.2）。 */
export function QuotaBlock({ apiCallsToday, apiQuotaLimit }: {
  apiCallsToday?: number | null
  apiQuotaLimit?: number | null
}) {
  if (typeof apiCallsToday !== 'number' || typeof apiQuotaLimit !== 'number') return null
  if (!Number.isFinite(apiCallsToday) || !Number.isFinite(apiQuotaLimit) || apiQuotaLimit <= 0) return null
  const percent = Math.round((apiCallsToday / apiQuotaLimit) * 100)
  const warn = percent >= DM.quota_warn_pct
  return (
    <section aria-label="API 额度" className="text-sm">
      当日 API 调用 {apiCallsToday} / {apiQuotaLimit} 次（<span className={warn ? 'text-warning' : undefined}>{percent}%</span>）
    </section>
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return String(error)
}

/** 手动触发（设计稿模块五）：字段与 SyncForm 同构；400 中文内联直显，启用定时走全量 PUT。 */
export function SyncFormV2({ fixedSource, sources, onDone }: {
  fixedSource?: string
  sources: ResearchSource[]
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const schedulesQuery = useQuery({ queryKey: QK.pbcioSources, queryFn: api.pbcioSources })
  const [source, setSource] = useState(fixedSource || '')
  const [dataset, setDataset] = useState('')
  const [symbol, setSymbol] = useState('')
  const dates = initialDates()
  const [start, setStart] = useState(dates.start)
  const [end, setEnd] = useState(dates.end)
  const [additional, setAdditional] = useState('{}')
  const [interval, setInterval] = useState(60)
  const [priority, setPriority] = useState(1)
  const [allSymbols, setAllSymbols] = useState(false)
  const [market, setMarket] = useState('CN')
  const [assetType, setAssetType] = useState('stock')
  const selectedSource = sources.find(item => item.name === source)
  const selectedDataset = dataset || selectedSource?.datasets[0] || ''

  const requestBody = (): ResearchRow => {
    const body: ResearchRow = {
      all_symbols: allSymbols,
      symbol: symbol.trim(),
      start: start ? `${start}T00:00:00+08:00` : undefined,
      end: end ? `${end}T23:59:59+08:00` : undefined
    }
    if (selectedDataset === 'daily' || selectedDataset === 'trading_status') {
      body.market = market
      body.asset_type = assetType
    }
    try {
      const extra = JSON.parse(additional || '{}') as ResearchRow
      for (const key of ['exchange', 'end_date', 'exchange_code', 'ts_code']) body[key] = extra[key]
    } catch { /* 输入待修正由操作者处理，与原 SyncForm 行为一致 */ }
    return body
  }

  const sync = useMutation({
    mutationFn: () => api.pbcioSync(source, selectedDataset, requestBody(), priority),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs })
      onDone()
    }
  })
  const schedule = useMutation({
    mutationFn: () => api.pbcioSchedules([
      ...(schedulesQuery.data?.schedules ?? []),
      {
        id: crypto.randomUUID(),
        enabled: true,
        interval_minutes: interval,
        priority,
        request: { source, dataset: selectedDataset, params: { ...requestBody(), rolling_days: 7 } }
      }
    ]),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioSources }) }
  })
  const error = sync.isError ? sync.error : schedule.isError ? schedule.error : null
  return (
    <section aria-label="手动触发" className="space-y-2">
      <h2 className="text-sm font-medium">手动触发</h2>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs text-secondary">数据源
          <select
            className={inputClass}
            value={source}
            disabled={Boolean(fixedSource)}
            onChange={event => { setSource(event.target.value); setDataset('') }}
          >
            <option value="">选择数据源</option>
            {sources.map(item => <option key={item.name} value={item.name}>{item.display_name || item.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-secondary">数据集
          <select className={inputClass} value={selectedDataset} disabled={!selectedSource} onChange={event => setDataset(event.target.value)}>
            {!selectedDataset && <option value="">选择数据集</option>}
            {(selectedSource?.datasets ?? []).map(item => (
              <option key={item} value={item}>{selectedSource?.dataset_labels?.[item] || item}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-secondary">标的代码（可选）
          <input className={inputClass} value={symbol} onChange={event => setSymbol(event.target.value)} placeholder="如 600519" />
        </label>
        <label className="text-xs text-secondary">起始日期
          <input type="date" className={inputClass} value={start} onChange={event => setStart(event.target.value)} />
        </label>
        <label className="text-xs text-secondary">结束日期
          <input type="date" className={inputClass} value={end} onChange={event => setEnd(event.target.value)} />
        </label>
        <label className="text-xs text-secondary">额外参数 JSON
          <textarea className={inputClass + ' min-h-20'} value={additional} onChange={event => setAdditional(event.target.value)} placeholder="{}" />
        </label>
        <label className="text-xs text-secondary">间隔（分钟）
          <input type="number" min={1} className={inputClass} value={interval} onChange={event => setInterval(Math.max(1, Number(event.target.value) || 1))} />
        </label>
        <label className="text-xs text-secondary">优先级
          <select className={inputClass} value={priority} onChange={event => setPriority(Number(event.target.value))}>
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={10}>10</option>
          </select>
        </label>
        {(selectedDataset === 'daily' || selectedDataset === 'trading_status') && (
          <>
            <label className="flex items-center gap-2 text-xs text-secondary">
              <input type="checkbox" checked={allSymbols} onChange={event => setAllSymbols(event.target.checked)} />
              按目录范围分批
            </label>
            {allSymbols && (
              <>
                <label className="text-xs text-secondary">市场
                  <select className={inputClass} value={market} onChange={event => setMarket(event.target.value)}>
                    <option value="CN">CN（境内）</option>
                    <option value="HK">HK（港股）</option>
                    <option value="US">US（美股）</option>
                    <option value="GLOBAL">GLOBAL（全球）</option>
                  </select>
                </label>
                <label className="text-xs text-secondary">资产类型
                  <select className={inputClass} value={assetType} onChange={event => setAssetType(event.target.value)}>
                    <option value="stock">stock（股票）</option>
                    <option value="fund">fund（基金）</option>
                    <option value="index">index（指数）</option>
                  </select>
                </label>
              </>
            )}
          </>
        )}
      </div>
      <div className="flex gap-2">
        <Button disabled={!source || !selectedDataset || !start || !end || sync.isPending} onClick={() => sync.mutate()}>立即同步</Button>
        <Button disabled={!source || !selectedDataset || schedule.isPending} onClick={() => schedule.mutate()}>启用定时更新</Button>
      </div>
      {error && <div role="alert" className="text-xs text-danger">{errorMessage(error)}</div>}
      {sync.isSuccess && (
        <div role="status" className="text-xs text-bull">
          已提交 {sync.data?.jobs?.length ?? (sync.data?.job ? 1 : 0)} 个任务，进度见下方作业流。
        </div>
      )}
      {schedule.isSuccess && <div role="status" className="text-xs text-bull">已加入更新计划（每 {interval} 分钟运行一次）。</div>}
    </section>
  )
}

/** 数据源页容器（规格 §3.1）：轮询 sources+coverage，概览 + 卡片网格。 */
export function DataSourcesPage() {
  const queryClient = useQueryClient()
  const sourcesQuery = useQuery({ queryKey: QK.pbcioSources, queryFn: api.pbcioSources, refetchInterval: DM.refresh_interval_sec * 1000 })
  const coverageQuery = useQuery({ queryKey: QK.pbcioCoverage, queryFn: api.pbcioCoverage, refetchInterval: DM.refresh_interval_sec * 1000 })
  // task-47：额度实数独立查询，失败/未返回不挡页面（QuotaBlock 自隐藏）。
  const usageQuery = useQuery({ queryKey: QK.pbcioUsage, queryFn: api.pbcioUsage, refetchInterval: DM.refresh_interval_sec * 1000 })
  const [actionErr, setActionErr] = useState<unknown>(null)
  const test = useMutation({
    mutationFn: api.pbcioTestSource,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioSources }) },
    onError: error => setActionErr(error)
  })
  const sync = useMutation({
    mutationFn: (item: ResearchSource) => api.pbcioSync(item.name, item.datasets[0] ?? '', {}, 1),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) },
    onError: error => setActionErr(error)
  })

  const sources = sourcesQuery.data?.sources ?? []
  const coverage = coverageQuery.data?.datasets ?? []
  const loading = sourcesQuery.isLoading || coverageQuery.isLoading
  const errored = sourcesQuery.error ?? coverageQuery.error ?? actionErr
  if (loading) return <Notice loading />
  if (errored) return <><Notice error={errored} /><QuotaBlock apiCallsToday={usageQuery.data?.apiCallsToday} apiQuotaLimit={usageQuery.data?.apiQuotaLimit} /></>
  if (!sources.length) return <Notice empty="数据源未初始化" />

  let latest: { date: string; dataset: string; updatedAt?: string | null } | null = null
  for (const row of coverage) {
    if (row.last_date && (!latest || row.last_date > latest.date)) {
      latest = { date: row.last_date, dataset: row.dataset, updatedAt: row.updated_at }
    }
  }
  return (
    <>
      <OverviewBar
        datasets={coverage.length}
        generation={coverageQuery.data?.generation ?? 0}
        latest={latest}
        sources={sources.length}
        enabled={sources.filter(item => item.enabled).length}
      />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {sources.map(item => (
          <SourceCard
            key={item.name}
            source={item}
            pages={pagesForSource(item.name, item.datasets)}
            watermark={coverage
              .filter(row => row.source === item.name)
              .map(row => ({ lastDate: row.last_date, dateRole: row.date_role, updatedAt: row.updated_at, rows: row.rows }))
              .sort((a, b) => String(b.lastDate ?? '').localeCompare(String(a.lastDate ?? '')))[0]}
            onTest={() => test.mutate(item.name)}
            onSync={() => sync.mutate(item)}
            testing={test.isPending && test.variables === item.name}
          />
        ))}
      </div>
      <QuotaBlock apiCallsToday={usageQuery.data?.apiCallsToday} apiQuotaLimit={usageQuery.data?.apiQuotaLimit} />
    </>
  )
}

/** 更新任务页容器（规格 §3.1）：schedules/plan_coverage + 作业流 + 手动触发。 */
export function DataPlansPage() {
  const queryClient = useQueryClient()
  const sourcesQuery = useQuery({ queryKey: QK.pbcioSources, queryFn: api.pbcioSources, refetchInterval: DM.refresh_interval_sec * 1000 })
  const jobsQuery = useQuery({ queryKey: QK.pbcioJobs, queryFn: api.pbcioJobs, refetchInterval: DM.refresh_interval_sec * 1000 })
  const [actionErr, setActionErr] = useState<unknown>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)

  const plans = (sourcesQuery.data?.schedules ?? []) as unknown as ScheduleRow[]
  const planCoverage = sourcesQuery.data?.plan_coverage ?? {}
  const sources = sourcesQuery.data?.sources ?? []

  const detail = useQuery({
    queryKey: QK.pbcioJob(expandedId ?? ''),
    queryFn: () => api.pbcioJob(expandedId ?? ''),
    enabled: Boolean(expandedId),
    refetchInterval: query => (query.state.data && JOB_TERMINAL.has(query.state.data.job.status) ? false : 5000)
  })
  const toggle = useMutation({
    mutationFn: ({ id, next }: { id: string; next: boolean }) =>
      api.pbcioSchedules(plans.map(plan => (plan.id === id ? { ...plan, enabled: next } : plan))),
    onMutate: variables => setTogglingId(variables.id),
    onSettled: () => setTogglingId(null),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioSources }) },
    onError: error => setActionErr(error)
  })
  const run = useMutation({
    mutationFn: (plan: ScheduleRow) => api.pbcioSync(plan.request.source, plan.request.dataset, plan.request.params ?? {}, plan.priority ?? 1),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) },
    onError: error => setActionErr(error)
  })
  const retry = useMutation({
    mutationFn: (id: string) => api.pbcioRetry(id),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) },
    onError: error => setActionErr(error)
  })

  const loading = sourcesQuery.isLoading || jobsQuery.isLoading
  const errored = sourcesQuery.error ?? jobsQuery.error ?? actionErr
  if (loading) return <Notice loading />
  if (errored) return <Notice error={errored} />
  if (!sources.length) return <Notice empty="数据源未初始化" />
  return (
    <>
      <SyncFormV2 sources={sources} onDone={() => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) }} />
      <PlanTable
        plans={plans}
        planCoverage={planCoverage}
        onToggle={(id, next) => toggle.mutate({ id, next })}
        onRun={plan => run.mutate(plan)}
        pendingId={togglingId ?? (run.isPending ? run.variables?.id : undefined)}
      />
      <JobFlow
        jobs={jobsQuery.data?.jobs ?? []}
        windowHours={DM.jobs_summary_window_h}
        onRetry={id => retry.mutate(id)}
        expandedId={expandedId}
        detail={detail.data?.job ?? null}
        onExpand={setExpandedId}
      />
    </>
  )
}
