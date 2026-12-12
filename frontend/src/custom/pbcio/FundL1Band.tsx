import type { ResearchRow } from '@/lib/pbcioTypes'
import type { L1Metric } from './L1MetricBand'

/**
 * 基金页四要素带与分型观察视角条（funds-plan.md §2/§4，board task-36）：
 * - 位置=所选区间净值分位，分位窗口随页面 DateRange 联动（决策点 5）；
 * - 趋势=与 FundConclusion 同源的区间变化（value 首尾），涨红跌绿（决策点 7）；
 * - 风险=区间最大回撤 + 20日年化波动 + 距峰值，跌绿（决策点 7）；
 * - 估值卡无数据集，不产出（整卡隐藏，决策点 2）；
 * - 视角条：股票/混合/指数型=CR10（fund_holdings 前十大权重和前端计算），
 *   债券型=10Y-1Y 利差（yield_curve，非本基金久期）。
 * 本文件只做纯计算与展示组件，数据获取在 Funds.tsx。
 */

export interface FundNavPoint {
  date: string
  value: number
  adjusted: number | null
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

/** 净值序列：按日期升序，value=单位净值口径，adjusted=复权净值（缺失为 null）。 */
export function fundNavPoints(rows: ResearchRow[]): FundNavPoint[] {
  return rows
    .map(row => ({
      date: String(row.date ?? ''),
      value: finiteNumber(row.value),
      adjusted: finiteNumber(row.adj_nav),
    }))
    .filter((point): point is FundNavPoint => point.date !== '' && point.value !== null)
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** 窗口最大回撤：返回比率（≤0）及峰值日→谷值日。 */
function maxDrawdown(series: { date: string; v: number }[]): { ratio: number; peakDate: string; valleyDate: string } | null {
  if (series.length < 2) return null
  let peak = series[0]
  let worst = 0
  let peakDate = peak.date
  let valleyDate = series[0].date
  for (const point of series) {
    if (point.v > peak.v) peak = point
    if (peak.v > 0) {
      const ratio = (point.v - peak.v) / peak.v
      if (ratio < worst) {
        worst = ratio
        peakDate = peak.date
        valleyDate = point.date
      }
    }
  }
  return { ratio: worst, peakDate, valleyDate }
}

/** 20日年化波动：最近至多 20 个日收益的样本标准差 × √252（%）。收益点不足 2 个返回 null。 */
function annualizedVol20(values: number[]): number | null {
  const returns: number[] = []
  const from = Math.max(1, values.length - 20)
  for (let i = from; i < values.length; i += 1) {
    const prev = values[i - 1]
    if (prev > 0) returns.push(values[i] / prev - 1)
  }
  if (returns.length < 2) return null
  const mean = returns.reduce((sum, item) => sum + item, 0) / returns.length
  const variance = returns.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (returns.length - 1)
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

/**
 * 基金页四要素指标（估值卡不产出）。
 * 位置/风险优先用复权净值序列（窗口内全部点都有 adj_nav 时），趋势始终与
 * FundConclusion 同源（value 首尾）。可得才产出，空/单点序列返回 []（整卡隐藏）。
 */
export function fundL1Metrics(rows: ResearchRow[]): L1Metric[] {
  const points = fundNavPoints(rows)
  if (points.length < 2) return []
  const adjustedFull = points.every(point => point.adjusted !== null)
  const series = points.map(point => ({ date: point.date, v: adjustedFull && point.adjusted !== null ? point.adjusted : point.value }))
  const metrics: L1Metric[] = []
  const latest = points[points.length - 1]
  const latestV = series[series.length - 1].v

  // 位置：窗口内不高于最新值的占比（整数分位）+ 区间中位数（四位小数）。
  const percentile = Math.round((series.filter(point => point.v <= latestV).length / series.length) * 100)
  const sorted = series.map(point => point.v).sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  metrics.push({
    element: 'position',
    label: '位置',
    value: String(percentile),
    unit: '% 区间净值分位',
    asOf: latest.date,
    note: `区间净值中位数 ${median.toFixed(4)}`,
    source: 'fund_nav',
  })

  // 趋势：区间变化（FundConclusion 同源 value 首尾）+ 20日动量 + 收盘。
  const first = points[0]
  const change = first.value !== 0 ? ((latest.value - first.value) / first.value) * 100 : null
  if (change !== null && Number.isFinite(change)) {
    const momentum = points.length >= 21 ? (latest.value / points[points.length - 21].value - 1) * 100 : null
    const momentumText = momentum !== null && Number.isFinite(momentum)
      ? `20日动量 ${momentum > 0 ? '+' : ''}${momentum.toFixed(1)}% · `
      : ''
    metrics.push({
      element: 'trend',
      label: '趋势',
      value: change,
      unit: '% 区间变化',
      arrow: true,
      asOf: latest.date,
      note: `${momentumText}收盘 ${latest.value.toFixed(4)}`,
      source: 'fund_nav',
    })
  }

  // 风险：窗口最大回撤 + 20日年化波动 + 距峰值，note 行给峰→谷日。
  const drawdown = maxDrawdown(series)
  const vol = annualizedVol20(series.map(point => point.v))
  const windowMax = Math.max(...series.map(point => point.v))
  const fromPeak = windowMax > 0 ? (latestV / windowMax - 1) * 100 : null
  if (drawdown && fromPeak !== null && Number.isFinite(fromPeak)) {
    const parts = [
      vol !== null ? `20日年化波动 ${vol.toFixed(1)}%` : '',
      `距峰值 ${fromPeak > 0 ? '+' : ''}${fromPeak.toFixed(1)}%`,
    ].filter(Boolean).join(' · ')
    metrics.push({
      element: 'risk',
      label: '风险',
      value: drawdown.ratio * 100,
      unit: '% 最大回撤',
      arrow: drawdown.ratio < 0,
      asOf: latest.date,
      note: parts,
      source: `峰值 ${drawdown.peakDate} → 谷值 ${drawdown.valleyDate} · fund_nav`,
    })
  }
  return metrics
}

export interface Cr10Summary {
  value: number
  periodEnd: string
}

/** CR10 集中度：取最新报告期、同分母（占净值优先）前 10 大权重之和（%）。 */
export function cr10Percent(rows: ResearchRow[]): Cr10Summary | null {
  if (!rows.length) return null
  const periods = rows.map(row => String(row.period_end ?? '')).filter(Boolean).sort()
  const periodEnd = periods[periods.length - 1] || ''
  const periodRows = periodEnd ? rows.filter(row => String(row.period_end ?? '') === periodEnd) : rows
  const usable = (row: ResearchRow, key: string) => finiteNumber(row[key]) !== null
  const navBased = periodRows.some(row => usable(row, 'weight_nav_ratio'))
  const weights = periodRows
    .map(row => finiteNumber(row[navBased ? 'weight_nav_ratio' : 'weight_stock_assets_ratio']))
    .filter((weight): weight is number => weight !== null && weight > 0)
    .sort((a, b) => b - a)
  if (!weights.length) return null
  const value = weights.slice(0, 10).reduce((sum, weight) => sum + weight, 0) * 100
  return { value, periodEnd }
}

export interface TermSpread {
  value: number
  date: string
}

/** 10Y-1Y 利差（bp）：同日同时存在 1 年与 10 年期限的最新曲线，(v10 − v1) × 10000。 */
export function termSpreadBp(rows: ResearchRow[]): TermSpread | null {
  const byDate = new Map<string, Map<number, number>>()
  for (const row of rows) {
    const date = String(row.date ?? '')
    const term = finiteNumber(row.term_years)
    const value = finiteNumber(row.value)
    if (!date || term === null || value === null) continue
    if (!byDate.has(date)) byDate.set(date, new Map())
    byDate.get(date)?.set(term, value)
  }
  const dates = [...byDate.keys()].sort().reverse()
  for (const date of dates) {
    const curve = byDate.get(date)
    const short = curve?.get(1)
    const long = curve?.get(10)
    if (short !== undefined && long !== undefined) return { value: (long - short) * 10000, date }
  }
  return null
}

export interface FundPerspectiveStripProps {
  kind: 'equity' | 'bond' | null
  typeLabel?: string
  cr10?: Cr10Summary | null
  spread?: TermSpread | null
}

/** 分型与对象观察视角条（稿面 band 后一行）：无数据整条隐藏。 */
export function FundPerspectiveStrip({ kind, typeLabel = '', cr10, spread }: FundPerspectiveStripProps) {
  const type = typeLabel || (kind === 'bond' ? '债券型' : '股票型')
  if (kind === 'equity' && cr10 && cr10.periodEnd) {
    return (
      <section aria-label="分型与对象观察" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-secondary">
        <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px]">分型观察 · {type}</span>
        <span className="rounded-full border border-border px-2 py-0.5">CR10 集中度 <b className="text-foreground">{cr10.value.toFixed(1)}%</b> 十大股票口径 · 非完整组合</span>
        <span className="text-[10px] text-muted">fund_holdings · 报告期 {cr10.periodEnd}</span>
      </section>
    )
  }
  if (kind === 'bond' && spread) {
    return (
      <section aria-label="分型与对象观察" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-secondary">
        <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px]">分型观察 · {type}</span>
        <span>环境参考 10Y-1Y 利差 <b className="text-foreground">{Math.round(spread.value)}bp</b> yield_curve · 非本基金久期</span>
      </section>
    )
  }
  return null
}
