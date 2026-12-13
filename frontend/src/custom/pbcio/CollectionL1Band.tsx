import type { L1Metric } from './L1MetricBand'
import type { KlineRow } from '@/lib/api'

/**
 * 集合画像 3 卡（P2 批次 task-46：自选页分组画像 / 选股器页结果画像）。
 *
 * 口径（p2-batch-plan.md §2/§3 数据来源对照表）：
 * - 位置 = 窗口 52 周位置 (last−low)/(high−low)，集合内等权平均（0–100）；
 *   来自 kline 批量日K days=250（同端点参数化，分块机制复用）。
 * - 趋势 = 60 日动量 momentum_60d（enriched/screenerCached 现有字段，零新增请求），
 *   集合内等权平均（%）。
 * - 风险 = 区间最大回撤，集合内等权平均（≤0%）；同位置卡 kline 数据源。
 * - 估值 = 无个股估值数据集 → 不产出（v3 空态规则整卡隐藏，等数据集接入后回补）。
 *
 * 配色遵守 A 股红涨绿跌（趋势/风险 arrow：正值 ▲ 红、负值 ▼ 绿）。
 */

/** 位置/风险卡注（两页同文案，稿面 note 行）。 */
export const KLINE_PROFILE_SOURCE = 'kline 批量日K · days=250 参数（同端点）'

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

function sortedRows(rows: KlineRow[]): KlineRow[] {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date))
}

/** 52 周位置（窗口内）：每标的 (last−low)/(high−low)，集合内等权平均（0–100）。 */
export function position52wAvg(klineMap: Record<string, KlineRow[]>): number | null {
  const values: number[] = []
  for (const rows of Object.values(klineMap)) {
    if (!rows || rows.length < 2) continue
    const sorted = sortedRows(rows)
    const closes = sorted.map(row => row.close).filter(finite)
    const lows = sorted.map(row => row.low).filter(finite)
    const highs = sorted.map(row => row.high).filter(finite)
    if (closes.length < 2 || !lows.length || !highs.length) continue
    const low = Math.min(...lows)
    const high = Math.max(...highs)
    if (!(high > low)) continue
    values.push(((closes[closes.length - 1] - low) / (high - low)) * 100)
  }
  return mean(values)
}

/** 区间最大回撤：每标的峰→谷最深跌幅，集合内等权平均（≤0%）。 */
export function maxDrawdownAvg(klineMap: Record<string, KlineRow[]>): number | null {
  const values: number[] = []
  for (const rows of Object.values(klineMap)) {
    if (!rows || rows.length < 2) continue
    let peak = -Infinity
    let worst = 0
    let sampled = false
    for (const row of sortedRows(rows)) {
      if (!finite(row.close)) continue
      if (row.close > peak) peak = row.close
      if (peak > 0) {
        const drawdown = (row.close / peak - 1) * 100
        if (drawdown < worst) worst = drawdown
        sampled = true
      }
    }
    if (sampled) values.push(worst)
  }
  return mean(values)
}

/** 60 日动量（enriched/screenerCached 现有字段 momentum_60d，比率），集合内等权平均（%）。 */
export function momentum60Avg(rows: ReadonlyArray<{ momentum_60d?: unknown }>): number | null {
  const values = rows.map(row => row.momentum_60d).filter(finite).map(value => value * 100)
  return mean(values)
}

export interface CollectionProfileMetricsInput {
  /** 52 周位置等权平均（0–100）；null → 位置卡隐藏 */
  position: number | null
  /** 60 日动量等权平均（%）；null → 趋势卡隐藏 */
  trend: number | null
  /** 区间最大回撤等权平均（≤0%）；null → 风险卡隐藏 */
  risk: number | null
  asOf?: string | null
  positionSub: string
  trendSub: string
  riskSub: string
  trendSource: string
}

/** 组装画像 3 卡（估值不产出 = 整卡隐藏；null 指标逐卡隐藏，全 null → 空数组）。 */
export function collectionProfileMetrics(input: CollectionProfileMetricsInput): L1Metric[] {
  const { position, trend, risk, asOf, positionSub, trendSub, riskSub, trendSource } = input
  const metrics: L1Metric[] = []
  if (finite(position)) {
    metrics.push({
      element: 'position',
      label: '位置',
      value: String(Math.round(position)),
      unit: '% 52周位置',
      asOf: asOf ?? null,
      note: positionSub,
      source: KLINE_PROFILE_SOURCE,
    })
  }
  if (finite(trend)) {
    metrics.push({
      element: 'trend',
      label: '趋势',
      value: trend,
      unit: '% 60日动量',
      arrow: true,
      asOf: asOf ?? null,
      note: trendSub,
      source: trendSource,
    })
  }
  if (finite(risk)) {
    metrics.push({
      element: 'risk',
      label: '风险',
      value: risk,
      unit: '% 最大回撤',
      arrow: true,
      asOf: asOf ?? null,
      note: riskSub,
      source: KLINE_PROFILE_SOURCE,
    })
  }
  return metrics
}
