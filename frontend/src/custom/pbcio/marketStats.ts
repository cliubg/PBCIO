import type { ResearchRow } from '@/lib/pbcioTypes'

/** 近半年窗口：各资产最近 121 个日频点（约 120 个交易日），与《总览改版方案》第四节口径一致。 */
export const WINDOW_POINTS = 121

export interface MarketPoint {
  date: string
  value: number
}

export interface WindowStats {
  available: boolean
  count: number
  first: string | null
  last: string | null
  /** 窗口收益（%）：末值/首值 - 1，保留原精度，展示层再取整。 */
  returnPct: number | null
  /** 年化波动（%）：窗口日收益样本标准差 × √252。 */
  volPct: number | null
}

/** 从 observations 行提取 (date, value)：日线用 close，序列用 value；只收正数收盘。 */
export function marketPoints(rows: ResearchRow[]): MarketPoint[] {
  const byDay = new Map<string, number>()
  for (const row of rows) {
    const raw = typeof row.close === 'number' ? row.close : typeof row.value === 'number' ? row.value : null
    const day = String(row.date ?? '').slice(0, 10)
    if (raw !== null && Number.isFinite(raw) && raw > 0 && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
      byDay.set(day, raw)
    }
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, value]) => ({ date, value }))
}

/** 取最近 windowPoints 个点计算收益与年化波动；不足两个点或不足窗口长度均视为不可用。 */
export function windowStats(points: MarketPoint[], windowPoints = WINDOW_POINTS): WindowStats {
  if (points.length < windowPoints) {
    return {
      available: false,
      count: points.length,
      first: points[0]?.date ?? null,
      last: points.at(-1)?.date ?? null,
      returnPct: null,
      volPct: null,
    }
  }
  const window = points.slice(-windowPoints)
  const values = window.map(point => point.value)
  const returns = values.slice(1).map((value, index) => value / values[index] - 1)
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
  return {
    available: true,
    count: values.length,
    first: window[0].date,
    last: window[window.length - 1].date,
    returnPct: (values[values.length - 1] / values[0] - 1) * 100,
    volPct: Math.sqrt(variance) * Math.sqrt(252) * 100,
  }
}

/** 偶数项取中间两项均值（与方案「第 6、7 项均值」一致）。 */
export function median(values: number[]): number | null {
  const sorted = [...values].sort((left, right) => left - right)
  if (sorted.length === 0) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** 两个 ISO 日期相差的自然日数；任一非法返回 null。 */
export function calendarDayDiff(later: string, earlier: string): number | null {
  const left = Date.parse(later + 'T00:00:00Z')
  const right = Date.parse(earlier + 'T00:00:00Z')
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null
  return Math.round((left - right) / 86400000)
}
