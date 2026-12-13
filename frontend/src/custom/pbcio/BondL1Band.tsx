import type { ResearchRow } from '@/lib/pbcioTypes'
import type { L1Metric } from './L1MetricBand'

/**
 * 债券页四要素带与三类利差视角条（bonds-plan.md §2/§4，board task-34）：
 * - 估值 = bond-spread rows.value 最新值及其区间分位（前端计算）；
 * - 位置 = bond_valuation 最新值 − 区间最高，×10000 → bp（收益率口径）；
 * - 趋势 = 近 20 个观测日变化（bp）+ 区间变化（WindowSummary change），
 *   红涨绿跌按债券价格方向：收益率下行＝债券价格上涨＝红；
 * - 风险 = 区间日变化样本标准差 × √252（bp/年，估值口径）；
 * - 视角条 = 信用/等级/期限三类利差（pbcioSpread），无数据的 chip 不渲染。
 * 本文件只做纯计算与展示组件，数据获取在 Assets.tsx 的 BondSearch。
 */

function finiteNumber(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  return Number.isFinite(n) ? n : null
}

/** 取整并给正值加 + 号（负值原样，如 -63 / +4）。 */
function signedInt(value: number): string {
  const rounded = Math.round(value)
  return rounded > 0 ? `+${rounded}` : String(rounded)
}

export interface BondYieldPoint {
  date: string
  value: number
}

/** 收益率序列：bond_valuation rows.value 按日期升序，小数 ×100 → %。 */
export function bondYieldPoints(rows: ResearchRow[]): BondYieldPoint[] {
  const points = rows
    .map((row): BondYieldPoint | null => {
      const value = finiteNumber(row.value)
      return value === null ? null : { date: String(row.date ?? ''), value: value * 100 }
    })
    .filter((point): point is BondYieldPoint => point !== null)
  return points.sort((a, b) => a.date.localeCompare(b.date))
}

export interface BondYieldStats {
  points: BondYieldPoint[]
  last: BondYieldPoint
  min: number
  max: number
  /** 距区间高点（bp），需 ≥2 个观测点。 */
  positionBp: number | null
  /** 近 20 个观测日变化（bp），需 ≥21 个观测点。 */
  trendBp: number | null
  /** 区间变化（bp）：优先 WindowSummary change（小数口径 ×10000），否则首末点差。 */
  windowBp: number
  /** 区间日变化年化波动（bp）：样本标准差(n−1) × √252，需 ≥3 个观测点。 */
  volBp: number | null
}

/** 收益率窗口统计：单位统一为 %，输出统一换算 bp。 */
export function bondYieldStats(
  rows: ResearchRow[],
  summary?: ResearchRow | null,
): BondYieldStats | null {
  const points = bondYieldPoints(rows)
  if (points.length === 0) return null
  const first = points[0]
  const last = points[points.length - 1]
  const values = points.map((point) => point.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const summaryChange = finiteNumber(summary?.change)
  const windowBp =
    summaryChange !== null ? summaryChange * 10000 : (last.value - first.value) * 100
  const positionBp = points.length >= 2 ? (last.value - max) * 100 : null
  const trendBp = points.length >= 21 ? (last.value - points[points.length - 21].value) * 100 : null
  let volBp: number | null = null
  if (points.length >= 3) {
    const diffs: number[] = []
    for (let i = 1; i < points.length; i += 1) {
      diffs.push((points[i].value - points[i - 1].value) * 100)
    }
    const mean = diffs.reduce((sum, diff) => sum + diff, 0) / diffs.length
    const variance =
      diffs.reduce((sum, diff) => sum + (diff - mean) ** 2, 0) / (diffs.length - 1)
    volBp = Math.sqrt(variance) * Math.sqrt(252)
  }
  return { points, last, min, max, positionBp, trendBp, windowBp, volBp }
}

export interface BondSpreadStats {
  /** 最新利差（bp，rows.value 原样）。 */
  lastBp: number
  date: string
  /** 区间分位（%）：最新值在窗口内的经验分位，<2 行不产出。 */
  percentile: number | null
  /** 区间变化（首→末，bp）。 */
  windowBp: number
}

/** 利差窗口统计（rows.value 即 bp）。 */
export function bondSpreadStats(rows: ResearchRow[]): BondSpreadStats | null {
  const points = rows
    .map((row): { date: string; value: number } | null => {
      const value = finiteNumber(row.value)
      return value === null ? null : { date: String(row.date ?? ''), value }
    })
    .filter((point): point is { date: string; value: number } => point !== null)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (points.length === 0) return null
  const last = points[points.length - 1]
  const percentile =
    points.length >= 2
      ? Math.round(
          (points.filter((point) => point.value <= last.value).length / points.length) * 100,
        )
      : null
  const windowBp = points.length >= 2 ? last.value - points[0].value : 0
  return { lastBp: last.value, date: last.date, percentile, windowBp }
}

export interface BondL1Input {
  valuations: ResearchRow[]
  valuationSummary?: ResearchRow | null
  spreads: ResearchRow[]
  benchmarkLabel: string
}

/**
 * 四要素卡（bonds-plan.md §2 数据表）：各卡独立可得才产出，无数据整卡隐藏。
 * 估值/位置/风险水平量中性色；仅趋势卡按债券价格方向着色（invertColor）。
 */
export function bondL1Metrics({
  valuations,
  valuationSummary,
  spreads,
  benchmarkLabel,
}: BondL1Input): L1Metric[] {
  const metrics: L1Metric[] = []
  const spreadStats = bondSpreadStats(spreads)
  if (spreadStats && spreadStats.percentile !== null) {
    metrics.push({
      element: 'valuation',
      label: '估值',
      value: spreadStats.lastBp,
      unit: 'bp 个券参考利差',
      asOf: spreadStats.date,
      note: `区间 ${spreadStats.percentile}% 分位 · 基准 ${benchmarkLabel}`,
      source: `bond-spread rows.value · 观察日 ${spreadStats.date} · 分位前端计算`,
    })
  }
  const yieldStats = bondYieldStats(valuations, valuationSummary)
  if (yieldStats && yieldStats.positionBp !== null) {
    metrics.push({
      element: 'position',
      label: '位置',
      value: yieldStats.positionBp,
      unit: 'bp 距区间高点',
      asOf: yieldStats.last.date,
      note: `区间 ${yieldStats.min.toFixed(2)}% – ${yieldStats.max.toFixed(2)}% · 最新 ${yieldStats.last.value.toFixed(2)}%`,
      source: `bond_valuation rows · 估值口径 · 观察日 ${yieldStats.last.date}`,
    })
  }
  if (yieldStats && yieldStats.trendBp !== null) {
    metrics.push({
      element: 'trend',
      label: '趋势',
      value: yieldStats.trendBp,
      unit: 'bp 近20日变化',
      asOf: yieldStats.last.date,
      arrow: true,
      invertColor: true,
      note: `区间 ${signedInt(yieldStats.windowBp)}bp · 收益率下行＝债券价格上涨`,
      source: `bond_valuation rows · WindowSummary · 观察日 ${yieldStats.last.date}`,
    })
  }
  if (yieldStats && yieldStats.volBp !== null) {
    metrics.push({
      element: 'risk',
      label: '风险',
      value: yieldStats.volBp,
      unit: 'bp 年化波动',
      asOf: yieldStats.last.date,
      note: '区间日变化年化 · 估值口径',
      source: `bond_valuation rows · 前端计算 std(Δy)×√252 · 观察日 ${yieldStats.last.date}`,
    })
  }
  return metrics
}

export interface BondConclusionInput {
  valuations: ResearchRow[]
  valuationSummary?: ResearchRow | null
  spreads: ResearchRow[]
  rating?: string | null
  providerLabel?: string | null
}

/**
 * 当前结论动态句（bonds-plan.md §4 原文句式）：lead 固定，各子句仅在对应
 * 数据可得时产出；全部无数据返回 null。
 */
export function bondConclusion({
  valuations,
  valuationSummary,
  spreads,
  rating,
  providerLabel,
}: BondConclusionInput): string | null {
  const yieldStats = bondYieldStats(valuations, valuationSummary)
  const spreadStats = bondSpreadStats(spreads)
  const core: string[] = []
  if (yieldStats) {
    core.push(`收益率 ${yieldStats.last.value.toFixed(2)}%`)
    if (yieldStats.positionBp !== null) {
      core.push(`距区间高点 ${signedInt(yieldStats.positionBp)}bp`)
    }
    if (yieldStats.trendBp !== null) {
      const direction =
        yieldStats.trendBp < 0 ? '上涨' : yieldStats.trendBp > 0 ? '下跌' : '持平'
      core.push(`近 20 日 ${signedInt(yieldStats.trendBp)}bp（债券价格${direction}）`)
    }
    if (yieldStats.volBp !== null) {
      core.push(`年化波动 ${Math.round(yieldStats.volBp)}bp`)
    }
  }
  const tail: string[] = []
  if (spreadStats && spreadStats.percentile !== null) {
    tail.push(
      `参考利差 ${Math.round(spreadStats.lastBp)}bp 处区间 ${spreadStats.percentile}% 分位`,
    )
  }
  if (rating) tail.push(`债项评级 ${rating}`)
  const asOf = yieldStats?.last.date || spreadStats?.date || ''
  const basisLine =
    asOf && providerLabel
      ? `口径：${providerLabel}，截至 ${asOf}。`
      : asOf
        ? `截至 ${asOf}。`
        : ''
  if (!core.length && !tail.length && !basisLine) return null
  let sentence = '债券看利率风险与信用利差。'
  if (core.length) sentence += `${core.join('、')}${tail.length ? '；' : '。'}`
  if (tail.length) sentence += `${tail.join('，')}。`
  if (basisLine) sentence += basisLine
  return sentence
}

export interface BondSpreadChip {
  label: string
  valueBp: number
  detail: string
  date: string
}

/**
 * 视角条 chip：rows（pbcioSpread）→ {label} {round(valueBp)}bp {detail} · pbcioSpread。
 * detailKind='credit' 时按窗口首末差给 走阔/收窄/走平，否则用固定 detail。
 */
export function spreadChip(
  rows: ResearchRow[],
  label: string,
  detail: string,
  detailKind?: 'credit',
): BondSpreadChip | null {
  const stats = bondSpreadStats(rows)
  if (!stats) return null
  let finalDetail = detail
  if (detailKind === 'credit') {
    const rounded = Math.round(stats.windowBp)
    const direction = rounded > 0 ? '走阔' : rounded < 0 ? '收窄' : '走平'
    finalDetail = `${direction} ${signedInt(rounded)}bp`
  }
  return { label, valueBp: stats.lastBp, detail: finalDetail, date: stats.date }
}

/** 三类利差视角条：chip 与外层 chips 一致才渲染，无 chip 整条隐藏。 */
export function BondPerspectiveStrip({
  chips,
  asOf,
}: {
  chips: (BondSpreadChip | null)[]
  asOf?: string
}) {
  const visible = chips.filter((chip): chip is BondSpreadChip => chip !== null)
  if (visible.length === 0) return null
  return (
    <section
      aria-label="分型与对象观察"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-secondary"
    >
      <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px]">利差观察</span>
      {visible.map((chip) => (
        <span key={chip.label} className="rounded-full border border-border px-2 py-0.5">
          <b className="text-foreground">
            {chip.label} {Math.round(chip.valueBp)}bp
          </b>{' '}
          {chip.detail} · pbcioSpread
        </span>
      ))}
      {asOf ? <span className="text-[10px] text-muted">最新共同观察日 {asOf}</span> : null}
    </section>
  )
}
