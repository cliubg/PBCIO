import { ActionableError, AsOfBadge, Button } from './ui'
import type { IndexAnalysis, ErpSeriesPoint } from '@/lib/pbcioTypes'

/**
 * L1 四要素指标带（ux-l1-impl-spec §1，2026-12-13 用户定稿）：
 * 按可得性产出 0–4 卡，empty/na 整卡隐藏（不渲染卡壳、不显示降级文案）；
 * 例外仅 loading（骨架）/ error（ActionableError）/ 页面级全空（组件返回 null 由页面兜底）。
 * 涨跌配色遵守 A 股红涨绿跌（2026-12-12 用户口径）：正值 --bull 红 + ▲，负值 --bear 绿 + ▼。
 */

export type L1Element = 'valuation' | 'position' | 'trend' | 'risk'
export type L1CardState = 'ok' | 'stale' | 'empty' | 'na'

export interface L1Metric {
  element: L1Element
  label: string
  value: number | string | null
  unit?: string
  /** 缺省：value 为空 → 'empty'，否则 'ok'。empty/na 不渲染卡壳（定稿空态规则）。 */
  state?: L1CardState
  asOf?: string | null
  source?: string | null
  note?: string | null
  /** state='na' 时必填：为什么该指标当前不可用（类型兜底，不渲染）。 */
  naReason?: string
  /** true 时按数值符号加 ▲/▼ 并按红涨绿跌着色。 */
  arrow?: boolean
  /** true 时倒序着色（债券价格方向：负值=红 ▲，正值=绿 ▼）；缺省 false 保持 A 股红涨绿跌。 */
  invertColor?: boolean
  spark?: { date: string; value: number }[]
}

/** 指标带下方的来源行（v3 增补）：来源文案 + 是否含示例数据来源。 */
export interface L1MetricFootnote {
  text: string
  fixture?: boolean
}

export interface L1MetricBandProps {
  metrics: L1Metric[]
  ariaLabel?: string
  loading?: boolean
  error?: unknown
  footnote?: L1MetricFootnote | null
  onRetry?: () => void
}

const ELEMENT_ORDER: readonly L1Element[] = ['valuation', 'position', 'trend', 'risk']

/** 滚动 3 年带窗口（自然日，spec :86）。 */
const ERP_BAND_WINDOW_DAYS = 1095

const SOURCE_LABELS: Record<string, string> = {
  csi: '中证指数 PE',
  shiller: '席勒 PE',
  chinabond: '中债国债收益率',
  treasury: '美国财政部国债收益率',
  'CGB.CN': '中债国债收益率',
  'UST.US': '美国财政部国债收益率',
  fixture: '示例数据',
}

function isRenderable(metric: L1Metric): boolean {
  const state = metric.state ?? (metric.value === null || metric.value === undefined ? 'empty' : 'ok')
  return state !== 'na' && state !== 'empty' && metric.value !== null && metric.value !== undefined
}

function signed(value: number | undefined | null, digits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}`
}

/** 单张指标卡（live 态渲染；na 由带层过滤且显示 naReason，empty 直渲亦整卡隐藏）。 */
export function MetricCard(metric: L1Metric) {
  const state = metric.state ?? (metric.value === null || metric.value === undefined ? 'empty' : 'ok')
  // 空态（2026-12-13 定稿，task-61）：指标位无数据 → 整卡隐藏，不显示占位文案。
  if (state === 'empty') return null
  const numeric = typeof metric.value === 'number' && Number.isFinite(metric.value)
  const live = state === 'ok' || state === 'stale'
  const positive =
    numeric && (metric.invertColor ? (metric.value as number) < 0 : (metric.value as number) >= 0)
  const showArrow = live && metric.arrow && numeric
  const main = live
    ? `${numeric ? (metric.value as number).toFixed(2) : String(metric.value)}${metric.unit ?? ''}`
    : (metric.naReason || '当前不可用')
  return (
    <article aria-label={metric.label} className="rounded-lg border border-border bg-surface p-3" data-element={metric.element} data-state={state}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-secondary">{metric.label}</span>
        {live && metric.asOf ? <AsOfBadge date={metric.asOf} /> : null}
      </div>
      <div className={`mt-1 text-lg font-semibold ${showArrow ? (positive ? 'text-bull' : 'text-bear') : 'text-foreground'}`}>
        {showArrow ? (positive ? '▲ ' : '▼ ') : ''}{main}
      </div>
      {live && metric.note ? <div className="mt-0.5 text-[10px] leading-4 text-muted">{metric.note}</div> : null}
      {metric.source ? (
        <details aria-label="口径" className="mt-0.5 text-[10px] leading-4 text-muted">
          <summary className="cursor-pointer select-none">口径</summary>
          <div className="mt-0.5">{metric.source}</div>
        </details>
      ) : null}
    </article>
  )
}

function SkeletonSlots({ ariaLabel, busy = true }: { ariaLabel: string; busy?: boolean }) {
  return (
    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4" aria-label={ariaLabel} aria-busy={busy ? 'true' : undefined}>
      {ELEMENT_ORDER.map(element => (
        <div key={element} data-element={element} data-state="loading" className="rounded-lg border border-border bg-surface p-3">
          <div className="h-3 w-14 animate-pulse rounded bg-elevated" />
          <div className="mt-2 h-6 w-24 animate-pulse rounded bg-elevated" />
          <div className="mt-2 h-3 w-32 animate-pulse rounded bg-elevated" />
        </div>
      ))}
    </div>
  )
}

function gridClass(count: number): string {
  if (count >= 4) return 'xl:grid-cols-4'
  if (count === 3) return 'xl:grid-cols-3'
  if (count === 2) return 'xl:grid-cols-2'
  return ''
}

/** 四要素指标带：只渲染可得条目（0 条返回 null）；loading/error 出骨架与可重试错误。 */
export function L1MetricBand({ metrics, ariaLabel = '四要素指标带', loading, error, footnote, onRetry }: L1MetricBandProps) {
  if (loading) return <SkeletonSlots ariaLabel={ariaLabel} />
  if (error) {
    return (
      <section aria-label={ariaLabel} className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <ActionableError title="四要素指标带读取失败" action="已发布数据暂未取到，可重试。" error={error} />
          </div>
          {onRetry ? <Button onClick={onRetry}>重试</Button> : null}
        </div>
        <SkeletonSlots ariaLabel={ariaLabel} busy={false} />
      </section>
    )
  }

  const visible = ELEMENT_ORDER
    .map(element => metrics.find(metric => metric.element === element))
    .filter((metric): metric is L1Metric => Boolean(metric && isRenderable(metric)))

  if (!visible.length) return null

  const valuationAsOf = visible.find(metric => metric.element === 'valuation')?.asOf
  const quoteAsOf = visible.find(metric => metric.element === 'trend')?.asOf
  const dualDate = Boolean(valuationAsOf && quoteAsOf && valuationAsOf !== quoteAsOf)

  return (
    <section aria-label={ariaLabel} className="space-y-2">
      <div className={`grid gap-3 grid-cols-1 sm:grid-cols-2 ${gridClass(visible.length)}`}>
        {visible.map(metric => <MetricCard key={metric.element} {...metric} />)}
      </div>
      {dualDate ? (
        <p className="rounded-md border border-warning/30 bg-warning/5 px-2 py-1.5 text-[10px] leading-4 text-warning">
          数据截止 {quoteAsOf}，来源发布 {valuationAsOf}；两个日期不同，指标按各自截止日读取，不外推。
        </p>
      ) : null}
      {footnote ? (
        <div className="flex flex-wrap items-center gap-2 text-[10px] leading-4 text-muted" data-testid="l1-metric-footnote">
          {footnote.fixture ? (
            <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[10px] text-warning">示例数据</span>
          ) : null}
          <span>{footnote.text}</span>
        </div>
      ) : null}
    </section>
  )
}

/** 来源行（v3 增补）：由 data.inputs 构建估值源 + 国债曲线来源的中文标签；含 fixture 时挂「示例数据」徽章。 */
export function indexSourceFootnote(data: IndexAnalysis): L1MetricFootnote | null {
  const ids: string[] = []
  const valuationId = data.inputs?.valuation?.source || data.inputs?.valuation?.sources?.[0] || ''
  if (valuationId) ids.push(valuationId)
  const bondId = data.inputs?.bond?.source || data.inputs?.bond?.sources?.[0] || ''
  if (bondId && !ids.includes(bondId)) ids.push(bondId)
  if (!ids.length) return null
  return {
    text: `来源：${ids.map(id => SOURCE_LABELS[id] ?? id).join('、')}`,
    fixture: ids.includes('fixture'),
  }
}

/** 估值卡：percentile 不可得 → 不产出（整卡隐藏）。 */
function valuationMetric(data: IndexAnalysis): L1Metric | null {
  const history = data.valuation_history
  const historyPercentile = typeof history?.percentile === 'number' ? history.percentile : null
  const erpPercentile = data.erp?.available && typeof data.erp.percentile === 'number' ? data.erp.percentile : null
  if (historyPercentile !== null) {
    return {
      element: 'valuation',
      label: '估值分位',
      value: historyPercentile,
      unit: '%',
      asOf: history?.latest_date ?? data.erp?.latest_date ?? null,
      note: [
        history?.source ? `源 ${history.source}` : '',
        history?.samples != null ? `样本 ${history.samples}` : '',
        history?.valuation_field ? `字段 ${history.valuation_field}` : '',
      ].filter(Boolean).join('，') || null,
    }
  }
  if (erpPercentile !== null) {
    return {
      element: 'valuation',
      label: '估值分位',
      value: erpPercentile,
      unit: '%',
      asOf: data.erp.latest_date ?? null,
      note: `股债收益差历史分位，样本 ${data.erp.samples ?? '—'}，Z ${signed(data.erp.zscore, 2)}σ`,
    }
  }
  return null
}

/** 位置卡（spec :86，v3 定稿）：由 data.erp.series 前端滚动 3 年（1095 自然日）重算偏离 σ；
 *  估值源缺失或序列不足 3 年滚动窗 → 不产出（整卡隐藏）。σ 为非方向值，保持中性色。 */
function positionMetric(data: IndexAnalysis): L1Metric | null {
  const erp = data.erp
  if (!erp?.available || !Array.isArray(erp.series) || erp.series.length < 2) return null
  const series: ErpSeriesPoint[] = [...erp.series].sort((a, b) => a.date.localeCompare(b.date))
  const last = series[series.length - 1]
  const lastMs = Date.parse(last.date)
  const spanDays = (lastMs - Date.parse(series[0].date)) / 86_400_000
  if (!Number.isFinite(lastMs) || !Number.isFinite(spanDays) || spanDays < ERP_BAND_WINDOW_DAYS) return null
  const cutoff = lastMs - ERP_BAND_WINDOW_DAYS * 86_400_000
  const window = series.filter(point => Date.parse(point.date) >= cutoff)
  if (window.length < 2) return null
  const values = window.map(point => point.erp)
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  const std = Math.sqrt(variance)
  if (!(std > 0)) return null
  const z = (last.erp - mean) / std
  if (!Number.isFinite(z)) return null
  return {
    element: 'position',
    label: '股债收益差位置',
    value: `偏离 ${z > 0 ? '+' : ''}${z.toFixed(1)}σ`,
    asOf: erp.latest_date ?? last.date,
    note: `来源 index_valuation(PE)，yield_curve ${erp.bond_source || '—'}，观察日 ${last.date}`,
  }
}

/** 趋势卡：metrics 不可用或 20 日动量缺失 → 不产出（整卡隐藏）。 */
function trendMetric(data: IndexAnalysis): L1Metric | null {
  const metrics = data.metrics
  if (!metrics?.available || typeof metrics.momentum_20d !== 'number') return null
  return {
    element: 'trend',
    label: '趋势',
    value: metrics.momentum_20d,
    unit: '%',
    arrow: true,
    asOf: metrics.as_of ?? null,
    note: `60日动量 ${signed(metrics.momentum_60d)}%，RSI14 ${typeof metrics.rsi_14 === 'number' ? metrics.rsi_14.toFixed(1) : '—'}`,
  }
}

/** 风险卡：回撤值不可得 → 不产出（整卡隐藏）。 */
function riskMetric(data: IndexAnalysis): L1Metric | null {
  const metrics = data.metrics
  const drawdownValue = typeof data.drawdown?.max_drawdown_pct === 'number'
    ? data.drawdown.max_drawdown_pct
    : metrics?.available && typeof metrics.drawdown_52w === 'number'
      ? metrics.drawdown_52w
      : null
  if (drawdownValue === null) return null
  const underwater = typeof data.drawdown?.current_underwater_days === 'number'
    ? `水下 ${data.drawdown.current_underwater_days} 天`
    : ''
  return {
    element: 'risk',
    label: '风险',
    value: drawdownValue,
    unit: '%',
    arrow: true,
    asOf: data.drawdown?.as_of ?? metrics?.as_of ?? null,
    note: [
      metrics?.available && typeof metrics.volatility_20d === 'number' ? `20日年化波动 ${metrics.volatility_20d.toFixed(2)}%` : '',
      underwater,
    ].filter(Boolean).join('，') || null,
  }
}

/** 组装四卡（0–4 条，按可得性；不可得的要素不产出）：估值 / 位置（data.erp.series 前端滚动重算）/ 趋势 / 风险。 */
export function indexL1Metrics(data: IndexAnalysis): L1Metric[] {
  return [
    valuationMetric(data),
    positionMetric(data),
    trendMetric(data),
    riskMetric(data),
  ].filter((metric): metric is L1Metric => metric !== null)
}
