// PBCIO 数据管理页组件（实现规格 ux-dm-impl-spec.md §3/§6/§7）。
// 页面容器 + 七数据组件 + SyncFormV2 手动触发；状态色六值语义表来自规格 §6.1。
// 本文件不 import SourceManagement（避免 SourceManagement→DataMgmt 循环），不改 api.ts / 后端。

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchJob, ResearchRow, ResearchSource } from '@/lib/pbcioTypes'
import { Button, Notice, buttonClass, initialDates, inputClass } from '../ui'
import { DM, daysBehind, fmtPbcioTime } from './config'
import { pagesForSource } from './page_datasets'
import { JOB_TERMINAL, errorMessage, statusClass, statusLabel } from './shared'
import type { JobSummary, ScheduleRow } from './shared'
import { FailedJobsCard } from './FailedJobsCard'
import { RunsTable, formatDuration } from './RunsTable'
import { SyncFormQuick } from './SyncFormQuick'

// 状态语义表 / 计划与作业行类型已挪至 ./shared（task-69：新组件与本文件组装不形成循环 import）。

/** 测试连接的即时结果（热修2）：成功带耗时，失败带原因，来源卡直接展示不等轮询回读。 */
export type TestOutcome = {
  status: 'succeeded' | 'partial' | 'failed'
  message: string
  elapsedMs?: number
  checkedAt?: string | null
}

/** 测试回执 → 徽章口径（热修2）。
 * 后端 test_source_connection 写盘的回执字段是 status/message/checked_at
 * （backend/tests/test_pbcio_connection_tests.py 钉住 status 口径），
 * 旧组件读 display_status/error 从未命中，测完徽章仍显示「未测试」——
 * 这里补映射：failed 按 error_category 归入权限/未配置/上游失败（与后端
 * _health_display_status 同口径），成功/部分成功直取；error 文案取 error ?? message。 */
export function connectionBadge(raw: ResearchRow): { displayStatus: string; error: string | null; checkedAt: string | null } {
  const category = typeof raw.error_category === 'string' ? raw.error_category.toLowerCase() : ''
  const explicit = typeof raw.display_status === 'string' ? raw.display_status : ''
  const status = typeof raw.status === 'string' ? raw.status : ''
  let displayStatus = explicit
  if (!displayStatus) {
    if (status === 'failed') {
      displayStatus = ['permission', 'quota', 'auth', 'authentication'].includes(category)
        ? 'permission_failed'
        : ['credential', 'configuration'].includes(category) ? 'not_configured' : 'upstream_failed'
    } else if (status) {
      displayStatus = status
    }
  }
  const error = typeof raw.error === 'string' && raw.error
    ? raw.error
    : typeof raw.message === 'string' && raw.message ? raw.message : null
  return { displayStatus, error, checkedAt: typeof raw.checked_at === 'string' ? raw.checked_at : null }
}

/** 状态徽章（健康回执）：succeeded 展示「测试通过 <时间> (+08)」，失败类带原因。 */
export function StatusBadge({ displayStatus, error, errorCategory, checkedAt }: {
  displayStatus: string
  error?: string | null
  errorCategory?: string | null
  checkedAt?: string | null
}) {
  let text = statusLabel(displayStatus)
  if (displayStatus === 'succeeded') text = checkedAt ? `测试通过 ${fmtPbcioTime(checkedAt)}` : '测试通过'
  else if (displayStatus === 'permission_failed') text = error ? `权限失败，${error}` : '权限失败'
  else if (displayStatus === 'upstream_failed') text = error ? `上游失败，${error}` : errorCategory ? `上游失败，${errorCategory}` : '上游失败'
  else if (displayStatus === 'not_tested') text = '未测试'
  return <span className={`text-xs ${statusClass(displayStatus)}`} data-status={displayStatus}>{text}</span>
}

/** 水位行（数据源卡内）：无 last_date 整行隐藏（规格 §6.2）。
 * 落后超期时给后果短句与「去同步」动作（整改批次 1-④）。
 * datasetLabel：多数据集水位展开时标出所属数据集（整改批次 4，走 dataset_labels 标签口径）。 */
export function WatermarkRow({ datasetLabel, lastDate, dateRole, updatedAt, rows, onSync, syncDisabled }: {
  datasetLabel?: string
  lastDate?: string | null
  dateRole?: string | null
  updatedAt?: string | null
  rows?: number
  onSync?: () => void
  syncDisabled?: boolean
}) {
  if (!lastDate) return null
  const behind = daysBehind(lastDate)
  const stale = behind !== null && behind > DM.stale_warn_days
  return (
    <div className="mt-2 space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {datasetLabel && <span className="font-medium text-foreground">{datasetLabel}</span>}
        <span className="text-secondary">水位</span>
        <span className="font-medium text-foreground">{lastDate}</span>
        {dateRole && <span className="text-secondary">{dateRole}</span>}
        {typeof rows === 'number' && <span className="text-secondary">{rows} 行</span>}
        {updatedAt && <span className="text-secondary">{fmtPbcioTime(updatedAt)}</span>}
      </div>
      {stale && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-warning">落后 {behind} 天，这期间的新数据查不到</span>
          {onSync && (
            <button type="button" onClick={onSync} disabled={syncDisabled} title={syncDisabled ? '启用后可同步' : undefined}
              className="rounded border border-warning/40 px-2 py-0.5 text-xs text-warning hover:bg-warning/10 disabled:opacity-50">去同步</button>
          )}
        </div>
      )}
    </div>
  )
}

/** 卡内水位条目（GET /coverage 一数据集一行；dataset 用于标签与定向补数）。 */
type WatermarkItem = { dataset?: string; lastDate?: string | null; dateRole?: string | null; updatedAt?: string | null; rows?: number }

/** 数据源卡（设计稿模块一）：源名/数据集 chips/水位/健康回执/引导/页面行/三动作贴底。
 * 整改批次 1：按钮行贴卡底对齐（1-①），水位主信息与说明分层（1-②），
 * 未启用/未测试给「先测通再启用」引导（1-③），落后行带后果与动作（1-④），
 * chips 用中文标签（B-内部字段外露），配置深链到该源（红线 5）。
 * 整改批次 4：多数据集水位可展开查看，落后项标警示，默认仍只显示最新。
 * 横切遗留收口：「立即同步」提交该源全部已启用数据集（批次 1 遗留 2）。 */
export function SourceCard({ source, pages, watermark, watermarks, onTest, onSync, testing, testResult }: {
  source: ResearchSource
  pages: string[]
  watermark?: WatermarkItem
  /** 该源全部数据集水位（最新在前）；缺省或单条时无展开入口，行为与批次 1 一致。 */
  watermarks?: WatermarkItem[]
  onTest: () => void
  /** dataset 有值=只同步该数据集（去同步定向补数）；不传=同步该源全部已启用数据集（立即同步）。 */
  onSync: (dataset?: string) => void
  testing?: boolean
  /** 测试连接即时结果（热修2）：优先于磁盘回执展示，成功带耗时、失败带原因。 */
  testResult?: TestOutcome | null
}) {
  const [showAllWm, setShowAllWm] = useState(false)
  const wmList = (watermarks ?? []).filter(item => Boolean(item.lastDate))
  const wmMulti = wmList.length > 1
  const hiddenStale = wmList.filter(item =>
    item.dataset !== watermark?.dataset && (daysBehind(item.lastDate) ?? -1) > DM.stale_warn_days).length
  const wmLabel = (dataset?: string) => (dataset ? source.dataset_labels?.[dataset] || dataset : undefined)
  const connection = (source.connection_test ?? {}) as ResearchRow
  const live: ResearchRow | null = testResult
    ? { status: testResult.status, message: testResult.message, checked_at: testResult.checkedAt ?? undefined }
    : null
  const { displayStatus: rawStatus, error, checkedAt } = connectionBadge((live ?? connection) as ResearchRow)
  const displayStatus = rawStatus || (source.enabled ? 'not_tested' : 'not_enabled')
  const errorCategory = typeof connection.error_category === 'string' ? connection.error_category : null
  const unhealthy = displayStatus === 'permission_failed' || displayStatus === 'upstream_failed'
  const guidance = displayStatus === 'not_enabled'
    ? '先测通再启用：点测试连接确认可用，再到配置里启用。'
    : displayStatus === 'not_tested'
      ? '还没测过连接：先点测试连接确认可用。'
      : ''
  return (
    <section className="flex h-full flex-col rounded-lg border border-border bg-surface p-3" data-element="source-card">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{source.display_name || source.name}</div>
          <div className="text-xs text-secondary">{source.name}</div>
        </div>
        {testing
          ? <span className="text-xs text-accent" data-status="testing">测试中…</span>
          : <StatusBadge displayStatus={displayStatus} error={error} errorCategory={errorCategory} checkedAt={checkedAt} />}
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {source.datasets.map(dataset => (
          <span key={dataset} className="rounded bg-elevated px-1.5 py-0.5 text-xs text-secondary">{source.dataset_labels?.[dataset] || dataset}</span>
        ))}
      </div>
      {wmMulti && showAllWm
        ? wmList.map(item => (
          <WatermarkRow
            key={String(item.dataset ?? item.lastDate)}
            datasetLabel={wmLabel(item.dataset)}
            lastDate={item.lastDate}
            dateRole={item.dateRole}
            updatedAt={item.updatedAt}
            rows={item.rows}
            onSync={() => onSync(item.dataset)}
            syncDisabled={!source.enabled}
          />
        ))
        : (
          <WatermarkRow
            {...(watermark ?? {})}
            datasetLabel={wmMulti ? wmLabel(watermark?.dataset) : undefined}
            onSync={() => onSync(watermark?.dataset)}
            syncDisabled={!source.enabled}
          />
        )}
      {wmMulti && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-element="watermark-toggle"
            aria-expanded={showAllWm}
            onClick={() => setShowAllWm(value => !value)}
            className="rounded border border-border px-2 py-0.5 text-xs text-secondary hover:bg-overlay"
          >
            {showAllWm ? '收起' : `查看全部数据集水位（${wmList.length}）`}
          </button>
          {!showAllWm && hiddenStale > 0 && <span className="text-xs text-warning">{hiddenStale} 个落后</span>}
        </div>
      )}
      {unhealthy && (
        <div className="mt-2 text-xs text-danger">
          {displayStatus === 'permission_failed' ? '权限失败' : '上游失败'}（数据同步将无法继续）
        </div>
      )}
      {guidance && <p className="mt-2 text-xs text-accent">{guidance}</p>}
      {pages.length > 0 && <div className="mt-2 text-xs text-secondary">页面 {pages.join('、')}</div>}
      {/* 热修2：测试全程可见——进行中给状态行，完成后给结果（成功带耗时，失败带原因）。 */}
      {testing && <p role="status" className="mt-2 text-xs text-secondary">正在测试连接，马上给结果…</p>}
      {!testing && testResult && (testResult.status === 'failed'
        ? <p role="alert" className="mt-2 text-xs text-danger">测试失败：{testResult.message || '未取到失败原因，请查看运行日志'}</p>
        : (
          <p role="status" className="mt-2 text-xs text-bear">
            ✓ {testResult.status === 'partial' ? '接口可连接，部分测试数据未返回' : '测试通过'}
            {typeof testResult.elapsedMs === 'number' ? `，耗时 ${formatDuration(testResult.elapsedMs)}` : ''}
            {testResult.checkedAt ? `（${fmtPbcioTime(testResult.checkedAt)}）` : ''}
          </p>
        ))}
      <div className="mt-auto flex flex-wrap gap-2 pt-3">
        <Button onClick={onTest} disabled={testing}>
          {testing
            ? <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" aria-hidden />测试中…</span>
            : testResult?.status === 'failed' ? '重试测试' : '测试连接'}
        </Button>
        {/* 横切遗留（批次 1 遗留 2）：多数据集源同步全部已启用数据集，文案如实报数量；单数据集源文案与行为不变。 */}
        <Button onClick={() => onSync()} disabled={!source.enabled} title={source.enabled ? undefined : '启用后可同步'}>
          {source.datasets.length > 1 ? `同步全部（${source.datasets.length} 个数据集）` : '立即同步'}
        </Button>
        <Link to={'/settings?tab=data-sources&source=' + encodeURIComponent(source.name)} className={buttonClass}>配置</Link>
      </div>
    </section>
  )
}

/** 概览 stat（设计稿模块二）：数据集数、最新水位、数据源数+已启用。
 * 整改批次 1：去掉 generation 内部计数（B-内部字段外露），水位行去 `·` 分隔。 */
export function OverviewBar({ datasets, latest, sources, enabled }: {
  datasets: number
  latest?: { date: string; dataset: string; updatedAt?: string | null } | null
  sources: number
  enabled: number
}) {
  return (
    <section aria-label="数据源概览" className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <div>
        <span className="text-secondary">数据集 </span>
        {datasets} 个
      </div>
      {latest && (
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="text-secondary">最新水位</span>
          <span className="font-medium text-foreground">{latest.date}</span>
          <span className="text-secondary">{latest.dataset}</span>
          {latest.updatedAt && <span className="text-xs text-secondary">{fmtPbcioTime(latest.updatedAt)}</span>}
        </div>
      )}
      <div>
        <span className="text-secondary">数据源 </span>
        {sources} 个（已启用 {enabled}）
      </div>
    </section>
  )
}

/** 自动更新计划表（设计稿模块三）：0 条整块隐藏（规格 §6.2）。
 * 整改批次 4：请求列 source/dataset 走批次 1 的中文标签口径（dataset_labels），查不到回退原键。 */
export function PlanTable({ plans, planCoverage, sources, onToggle, onRun, pendingId }: {
  plans: ScheduleRow[]
  planCoverage: Record<string, { scope: string; last_date: string | null; updated_at?: string | null }>
  sources?: ResearchSource[]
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
              const requestSource = plan.request?.source ?? ''
              const requestDataset = plan.request?.dataset ?? ''
              const requestSrc = sources?.find(item => item.name === requestSource)
              return (
                <tr key={plan.id} className="border-b border-border/60 align-top" data-element="plan-row">
                  <td className="py-2 pr-3">
                    <div>{label}</div>
                    <code className="break-all text-xs text-secondary">{plan.id}</code>
                  </td>
                  <td className="py-2 pr-3 text-xs">{requestSrc?.display_name || requestSource}、{requestSrc?.dataset_labels?.[requestDataset] || requestDataset}</td>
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
                      ? <span>{coverage.last_date}{coverage.updated_at ? `，${fmtPbcioTime(coverage.updated_at)}` : ''}</span>
                      : <span className="text-secondary">—（尚无产出）{coverage?.updated_at ? `，${fmtPbcioTime(coverage.updated_at)}` : ''}</span>}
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
      <p className="text-xs text-secondary">启用开关即时更新计划，只改这一项，不影响其他计划。</p>
      <details className="text-xs text-secondary">
        <summary className="cursor-pointer">技术细节</summary>
        <span className="mt-1 block">计划保存走 PUT /schedules 全量替换：手工调用需携带全部计划，漏传的计划会丢失。</span>
      </details>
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
                        <p>执行尝试 {detail.attempts} 次，状态 {statusLabel(detail.status)}</p>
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
          已提交 {sync.data?.jobs?.length ?? (sync.data?.job ? 1 : 0)} 个任务，进度见下方运行历史。
        </div>
      )}
      {schedule.isSuccess && <div role="status" className="text-xs text-bull">已加入更新计划（每 {interval} 分钟运行一次）。</div>}
    </section>
  )
}

/** 数据源页容器（规格 §3.1）：轮询 sources+coverage，概览 + 卡片网格。
 * 整改批次 1：同步提交给结果条与任务链接（1-④）、空态带下一步（B-空态）、
 * 错误态带重试，水位数据集用于定向补数。 */
export function DataSourcesPage() {
  const queryClient = useQueryClient()
  const sourcesQuery = useQuery({ queryKey: QK.pbcioSources, queryFn: api.pbcioSources, refetchInterval: DM.refresh_interval_sec * 1000 })
  const coverageQuery = useQuery({ queryKey: QK.pbcioCoverage, queryFn: api.pbcioCoverage, refetchInterval: DM.refresh_interval_sec * 1000 })
  // task-47：额度实数独立查询，失败/未返回不挡页面（QuotaBlock 自隐藏）。
  const usageQuery = useQuery({ queryKey: QK.pbcioUsage, queryFn: api.pbcioUsage, refetchInterval: DM.refresh_interval_sec * 1000 })
  const [actionErr, setActionErr] = useState<unknown>(null)
  const [submitted, setSubmitted] = useState<{ name: string; jobId: string; count: number } | null>(null)
  // 热修2：测试连接按源记录结果（成功带耗时、失败带原因），失败不再把整页换成错误态。
  const [testOutcomes, setTestOutcomes] = useState<Record<string, TestOutcome>>({})
  const test = useMutation({
    mutationFn: async (name: string) => {
      const startedAt = performance.now()
      const receipt = await api.pbcioTestSource(name)
      return { name, receipt, elapsedMs: performance.now() - startedAt }
    },
    onSuccess: ({ name, receipt, elapsedMs }) => {
      const status = String(receipt.status ?? '')
      setTestOutcomes(prev => ({
        ...prev,
        [name]: {
          status: (status === 'succeeded' || status === 'partial' ? status : 'failed') as TestOutcome['status'],
          message: typeof receipt.message === 'string' ? receipt.message : '',
          elapsedMs,
          checkedAt: typeof receipt.checked_at === 'string' ? receipt.checked_at : new Date().toISOString(),
        }
      }))
      void queryClient.invalidateQueries({ queryKey: QK.pbcioSources })
    },
    onError: (error, name) => {
      setTestOutcomes(prev => ({ ...prev, [name]: { status: 'failed', message: errorMessage(error), checkedAt: null } }))
    }
  })
  const sync = useMutation({
    // 横切遗留（批次 1 遗留 2）：不带 dataset = 「立即同步」，逐个 POST /sync 提交该源
    // 全部已启用数据集（payload 与既有单数据集调用一致）；带 dataset = 「去同步」按水位
    // 数据集定向补数。任一提交失败沿既有整页错误态，成功则按批次 1 反馈条报总数与深链。
    mutationFn: async ({ item, dataset }: { item: ResearchSource; dataset?: string }) => {
      const targets = dataset ? [dataset] : (item.datasets.length ? item.datasets : [''])
      const results = await Promise.all(targets.map(target => api.pbcioSync(item.name, target, {}, 1)))
      return results
    },
    onSuccess: (results, variables) => {
      void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs })
      setSubmitted({
        name: variables.item.display_name || variables.item.name,
        jobId: results.map(result => result.job?.id || result.jobs?.[0]?.id || '').find(Boolean) || '',
        count: results.reduce((total, result) => total + (result.jobs?.length ?? (result.job ? 1 : 0)), 0),
      })
    },
    onError: error => setActionErr(error)
  })

  const sources = sourcesQuery.data?.sources ?? []
  const coverage = coverageQuery.data?.datasets ?? []
  const loading = sourcesQuery.isLoading || coverageQuery.isLoading
  const errored = sourcesQuery.error ?? coverageQuery.error ?? actionErr
  const retry = () => {
    setActionErr(null)
    void sourcesQuery.refetch()
    void coverageQuery.refetch()
  }
  if (loading) return <Notice loading />
  if (errored) return <><Notice error={errored} onRetry={retry} /><QuotaBlock apiCallsToday={usageQuery.data?.apiCallsToday} apiQuotaLimit={usageQuery.data?.apiQuotaLimit} /></>
  if (!sources.length) return (
    <section className="space-y-2 rounded-lg border border-border bg-surface p-4 text-sm">
      <p>数据源未初始化。</p>
      <p className="text-xs text-secondary">先到配置页检查数据源初始化状态，初始化后回到本页管理连接与同步。</p>
      <Link to="/settings?tab=data-sources" className={buttonClass}>打开数据源配置</Link>
    </section>
  )

  let latest: { date: string; dataset: string; updatedAt?: string | null } | null = null
  for (const row of coverage) {
    if (row.last_date && (!latest || row.last_date > latest.date)) {
      const label = sources.find(item => item.name === row.source)?.dataset_labels?.[row.dataset] || row.dataset
      latest = { date: row.last_date, dataset: label, updatedAt: row.updated_at }
    }
  }
  return (
    <>
      {submitted && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/20 bg-accent/5 p-3 text-sm">
          <span>已给 {submitted.name} 提交同步任务 {submitted.count} 个。</span>
          {submitted.jobId
            ? <Link className="text-accent underline" to={'/research/tasks?job=' + encodeURIComponent(submitted.jobId)}>查看进度与回执</Link>
            : <Link className="text-accent underline" to="/research/tasks">查看进度与回执</Link>}
        </div>
      )}
      <OverviewBar
        datasets={coverage.length}
        latest={latest}
        sources={sources.length}
        enabled={sources.filter(item => item.enabled).length}
      />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {sources.map(item => {
          const watermarks = coverage
            .filter(row => row.source === item.name)
            .map(row => ({ dataset: row.dataset, lastDate: row.last_date, dateRole: row.date_role, updatedAt: row.updated_at, rows: row.rows }))
            .sort((a, b) => String(b.lastDate ?? '').localeCompare(String(a.lastDate ?? '')))
          return (
            <SourceCard
              key={item.name}
              source={item}
              pages={pagesForSource(item.name, item.datasets)}
              watermark={watermarks[0]}
              watermarks={watermarks}
              onTest={() => test.mutate(item.name)}
              onSync={dataset => sync.mutate({ item, dataset })}
              testing={test.isPending && test.variables === item.name}
              testResult={testOutcomes[item.name] ?? null}
            />
          )
        })}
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
  // 运行历史：新提交高亮与扩窗状态（规格 M3）。
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [windowHours, setWindowHours] = useState<number>(DM.jobs_summary_window_h)
  const jobsUpdateSeenRef = useRef(jobsQuery.dataUpdatedAt)
  const ignoreNextJobsUpdateRef = useRef(false)

  const plans = (sourcesQuery.data?.schedules ?? []) as unknown as ScheduleRow[]
  const planCoverage = sourcesQuery.data?.plan_coverage ?? {}
  const sources = sourcesQuery.data?.sources ?? []
  const jobs = jobsQuery.data?.jobs ?? []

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

  // 高亮清除（规格 M3）：提交成功写入；提交引发的 invalidate 回填不计，
  // 其后下一次 jobs 数据到达或 30 秒后清除。
  useEffect(() => {
    if (jobsQuery.dataUpdatedAt !== jobsUpdateSeenRef.current) {
      const ignore = ignoreNextJobsUpdateRef.current
      ignoreNextJobsUpdateRef.current = false
      jobsUpdateSeenRef.current = jobsQuery.dataUpdatedAt
      if (highlightId && !ignore) setHighlightId(null)
    }
    if (!highlightId) return
    const timer = setTimeout(() => setHighlightId(null), 30_000)
    return () => clearTimeout(timer)
  }, [jobsQuery.dataUpdatedAt, highlightId])

  // 热修2：任务记录（jobs）不再整页拦加载。补数表单与更新计划只依赖 sources，
  // 先渲染先生效；jobs 单独骨架/错误态。整页错误只剩 sources 加载失败与操作失败。
  const loadError = sourcesQuery.error ?? actionErr
  const retryLoad = () => {
    setActionErr(null)
    void sourcesQuery.refetch()
    void jobsQuery.refetch()
  }
  if (sourcesQuery.isLoading) return <Notice loading />
  if (loadError) return (
    <div className="space-y-2">
      <Notice error={loadError} onRetry={retryLoad} />
      <p className="text-xs text-secondary">
        {sourcesQuery.error ? '更新计划与任务记录没能加载出来。' : '刚才的改动没有保存成功。'}
        数据源页仍可测试连接、立即同步和查看水位。点「重试」重新加载本页。
      </p>
    </div>
  )
  if (!sources.length) return (
    <section className="space-y-2 rounded-lg border border-border bg-surface p-4 text-sm">
      <p>数据源未初始化，更新计划与任务记录都是空的。</p>
      <p className="text-xs text-secondary">先到数据源配置初始化并启用至少一个数据源，回到本页即可设置更新计划、提交补数和查看任务进度。已入库的数据仍可在数据覆盖页查看。</p>
      <Link to="/settings?tab=data-sources" className={buttonClass}>打开数据源配置</Link>
    </section>
  )
  return (
    <>
      {/* v3-① 手工补数精简表单（规格 M1）；完整参数折叠其后（拍板③）。 */}
      <SyncFormQuick
        sources={sources}
        onSubmitDone={jobIds => {
          ignoreNextJobsUpdateRef.current = true
          setHighlightId(jobIds[0] ?? null)
        }}
      />
      <details className="rounded-lg border border-border p-4">
        <summary className="cursor-pointer text-sm">完整参数（同步 / 定时更新高级表单）</summary>
        <div className="pt-4">
          <SyncFormV2 sources={sources} onDone={() => { void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs }) }} />
        </div>
      </details>
      <PlanTable
        plans={plans}
        planCoverage={planCoverage}
        sources={sources}
        onToggle={(id, next) => toggle.mutate({ id, next })}
        onRun={plan => run.mutate(plan)}
        pendingId={togglingId ?? (run.isPending ? run.variables?.id : undefined)}
      />
      {/* 热修2：任务记录区块独立加载态——骨架+已加载条数，jobs 慢/失败不再拖住全页。 */}
      {jobsQuery.isLoading ? (
        <section aria-label="运行历史" className="space-y-2">
          <h2 className="text-sm font-medium">运行历史</h2>
          <div className="space-y-2" aria-hidden>
            {[0, 1, 2].map(row => <div key={row} className="h-9 animate-pulse rounded bg-elevated" data-element="runs-skeleton" />)}
          </div>
          <p role="status" className="text-xs text-secondary">正在读取任务记录（最近 100 条摘要）…</p>
        </section>
      ) : jobsQuery.error ? (
        <section aria-label="运行历史" className="space-y-2">
          <Notice error={jobsQuery.error} onRetry={() => void jobsQuery.refetch()} />
          <p className="text-xs text-secondary">任务记录没能加载出来。手工补数和更新计划不受影响，点「重试」再读一次。</p>
        </section>
      ) : (
        <>
          <p role="status" className="text-xs text-secondary" data-element="jobs-loaded">
            已加载 {jobs.length} 条任务记录{jobsQuery.isFetching ? '，正在刷新…' : ''}
          </p>
          {/* v3-② 失败任务卡（规格 M2，0 条整块隐藏）。 */}
          <FailedJobsCard
            jobs={jobs}
            onRetry={id => retry.mutate(id)}
            onDetail={id => setExpandedId(id)}
          />
          {/* v3-③ 运行历史（规格 M3）：按计划分组，替换原 JobFlow 组装位；JobFlow 组件保留。 */}
          <RunsTable
            jobs={jobs}
            plans={plans}
            highlightId={highlightId}
            expandedId={expandedId}
            detail={detail.data?.job ?? null}
            onExpand={setExpandedId}
            onRetry={id => retry.mutate(id)}
            windowHours={windowHours}
            onViewOlder={windowHours === DM.jobs_summary_window_h ? () => setWindowHours(24 * 7) : undefined}
          />
        </>
      )}
    </>
  )
}
