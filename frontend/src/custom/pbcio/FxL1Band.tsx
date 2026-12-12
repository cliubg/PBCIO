import type { ResearchRow } from '@/lib/pbcioTypes'
import type { L1Metric } from './L1MetricBand'

/**
 * 外汇页四要素带（fx-plan.md §2，board task-39）：
 * - 四卡随页面所选序列联动，窗口=页面 DateRange（决策点 3：不改默认序列）；
 * - 估值=序列自身窗口分位（值秩），位置=(last−min)/(max−min)；
 * - 趋势与现况「所选区间变化」同源（summary.change_ratio，缺失回退首尾）；
 * - 风险=summary.max_drawdown_ratio（缺失回退 rows 实算）+ 日频年化波动 std(Δ)×√252；
 * - 红涨绿跌；无数据整卡隐藏（rows<2 整带不产出）。
 * 本文件只做纯计算，数据获取在 Assets.tsx。
 */

export interface FxL1Context {
  start?: string
  end?: string
  source?: string
  asOf?: string
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

/** 所选窗口的自然日近似标签（近 1 月/3 月/6 月/1 年/3 年/5 年）。 */
export function fxWindowLabel(start?: string, end?: string): string {
  if (!start || !end) return ''
  const days = (Date.parse(end) - Date.parse(start)) / 86400000
  if (!Number.isFinite(days) || days <= 0) return ''
  if (days <= 45) return '近 1 月'
  if (days <= 135) return '近 3 月'
  if (days <= 200) return '近 6 月'
  if (days <= 550) return '近 1 年'
  if (days <= 1100) return '近 3 年'
  if (days <= 1900) return '近 5 年'
  return `近 ${Math.round(days / 365)} 年`
}

/** 日频年化波动：日相对变化的样本标准差 × √252（%）。收益点不足 2 个返回 null。 */
function annualizedVol(values: number[]): number | null {
  if (values.length < 3) return null
  const returns: number[] = []
  for (let i = 1; i < values.length; i += 1) {
    const prev = values[i - 1]
    if (prev !== 0) returns.push(values[i] / prev - 1)
  }
  if (returns.length < 2) return null
  const mean = returns.reduce((sum, item) => sum + item, 0) / returns.length
  const variance = returns.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (returns.length - 1)
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

function signedPercent(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`
}

/**
 * 外汇页四要素指标（随所选序列与窗口联动）。
 * summary 同源优先（change_ratio/max_drawdown_ratio），缺失时回退 rows 实算；
 * rows<2 返回 []（整带隐藏）。
 */
export function fxL1Metrics(rows: ResearchRow[], summary?: ResearchRow, context: FxL1Context = {}): L1Metric[] {
  const points = rows
    .map(row => ({ date: String(row.date ?? row.observation_date ?? ''), value: finiteNumber(row.value) }))
    .filter((point): point is { date: string; value: number } => point.value !== null)
  if (points.length < 2) return []
  const values = points.map(point => point.value)
  const n = values.length
  const first = values[0]
  const last = values[n - 1]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const source = context.source || null
  const asOf = context.asOf || points[n - 1].date || null
  const windowLabel = fxWindowLabel(context.start, context.end)
  const windowText = windowLabel ? `${windowLabel} ${n} 观察` : `${n} 观察`
  const metrics: L1Metric[] = []

  // 估值：序列自身窗口分位（值秩，取整）。
  const pctLe = (values.filter(value => value <= last).length / n) * 100
  metrics.push({
    element: 'valuation',
    label: '估值',
    value: String(Math.round(pctLe)),
    unit: '% 窗口分位',
    asOf,
    source,
    note: `${windowText} · 最新值秩次 ${pctLe.toFixed(1)}% · 序列自身分位`,
  })

  // 位置：(last−min)/(max−min)，区间无波动时 na 整卡隐藏。
  const span = max - min
  metrics.push({
    element: 'position',
    label: '位置',
    value: span > 0 ? String(Math.round(((last - min) / span) * 100)) : null,
    unit: '% 区间位置',
    state: span > 0 ? 'ok' : 'na',
    naReason: '所选区间内无波动',
    asOf,
    source,
    note: span > 0
      ? `距区间低点 ${signedPercent(((last - min) / min) * 100)} · 距高点 ${signedPercent(((last - max) / max) * 100)} · 区间 ${min.toFixed(4)}–${max.toFixed(4)}`
      : null,
  })

  // 趋势：与现况「所选区间变化」同源（summary.change_ratio），缺失回退首尾；不可比时不产出。
  const summaryChange = finiteNumber(summary?.change_ratio)
  const change = summary && summary.comparable === false
    ? null
    : summaryChange !== null
      ? summaryChange
      : first !== 0
        ? (last - first) / first
        : null
  metrics.push({
    element: 'trend',
    label: '趋势',
    value: change !== null ? change * 100 : null,
    unit: '% 区间变化',
    arrow: true,
    asOf,
    source,
    note: `最新 ${last.toFixed(4)} · 首个有效 ${first.toFixed(4)} · 相对首个有效观测（同所选区间变化）`,
  })

  // 风险：summary 最大回撤（缺失回退 rows 实算）+ 日频年化波动 + 修复状态，note 给峰→谷。
  let peakIndex = 0
  let worst = 0
  let peakAtWorst = 0
  let valleyIndex = 0
  for (let i = 0; i < n; i += 1) {
    if (values[i] > values[peakIndex]) peakIndex = i
    if (values[peakIndex] !== 0) {
      const ratio = (values[i] - values[peakIndex]) / values[peakIndex]
      if (ratio < worst) {
        worst = ratio
        peakAtWorst = peakIndex
        valleyIndex = i
      }
    }
  }
  const summaryDrawdown = finiteNumber(summary?.max_drawdown_ratio)
  const drawdown = summaryDrawdown !== null ? summaryDrawdown : worst
  const vol = annualizedVol(values)
  const parts = [
    vol !== null ? `年化波动 ${vol.toFixed(1)}%（√252）` : '',
    drawdown < 0 ? (last >= max ? '已修复' : '未修复') : '',
  ].filter(Boolean)
  if (drawdown < 0) parts.push(`峰 ${values[peakAtWorst].toFixed(4)} → 谷 ${values[valleyIndex].toFixed(4)}`)
  metrics.push({
    element: 'risk',
    label: '风险',
    value: drawdown * 100,
    unit: '% 最大回撤',
    arrow: drawdown < 0,
    asOf,
    source,
    note: parts.length ? parts.join(' · ') : null,
  })
  return metrics
}
