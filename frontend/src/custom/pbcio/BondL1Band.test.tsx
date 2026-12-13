// @vitest-environment jsdom
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { L1MetricBand } from './L1MetricBand'
import {
  BondPerspectiveStrip, bondConclusion, bondL1Metrics, spreadChip,
} from './BondL1Band'

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function render(node: ReactElement) {
  await act(async () => root.render(node))
}

function resetHost() {
  host.remove()
  host = document.createElement('div')
  document.body.append(host)
}

/** bond_valuation rows：value 为收益率小数，日期从 2026-01-05 起等间隔。 */
function yieldRows(values: number[]): ResearchRow[] {
  return values.map((value, index) => ({
    date: new Date(Date.UTC(2026, 0, 5 + index)).toISOString().slice(0, 10),
    value,
    unit: 'ratio',
    valuation_kind: 'valuation',
    valuation_provider: 'ChinaBond',
  }))
}

/** bond-spread rows：value 即 bp。 */
function spreadRows(values: number[]): ResearchRow[] {
  return values.map((value, index) => ({
    date: new Date(Date.UTC(2026, 0, 5 + index)).toISOString().slice(0, 10),
    value,
  }))
}

function card(hostEl: HTMLDivElement, element: string): HTMLElement {
  const found = hostEl.querySelector(`article[data-element="${element}"]`)
  if (!found) throw new Error(`missing card ${element}`)
  return found as HTMLElement
}

it('估值卡：最新利差与区间分位前端计算，note 与稿面口径一致', () => {
  const metrics = bondL1Metrics({
    valuations: [],
    spreads: spreadRows([40, 45, 42, 43, 41]),
    benchmarkLabel: '中国国债（中债）',
  })
  expect(metrics.map(metric => metric.element)).toEqual(['valuation'])
  const valuation = metrics[0]
  expect(valuation.value).toBe(41)
  expect(valuation.unit).toBe('bp 个券参考利差')
  expect(valuation.note).toBe('区间 40% 分位 · 基准 中国国债（中债）')
  expect(valuation.asOf).toBe('2026-01-09')
  expect(valuation.source).toBe('bond-spread rows.value · 观察日 2026-01-09 · 分位前端计算')

  // 单行利差不产出分位 → 整卡隐藏。
  expect(bondL1Metrics({ valuations: [], spreads: spreadRows([40]), benchmarkLabel: 'x' })).toEqual([])
})

it('位置卡：last − 区间高点 ×10000，−63bp 与区间上下沿', () => {
  const metrics = bondL1Metrics({
    valuations: yieldRows([0.0162, 0.0235, 0.0172]),
    valuationSummary: {},
    spreads: [],
    benchmarkLabel: 'x',
  })
  const position = metrics.find(metric => metric.element === 'position')
  expect(position?.value).toBeCloseTo(-63, 6)
  expect(position?.unit).toBe('bp 距区间高点')
  expect(position?.note).toBe('区间 1.62% – 2.35% · 最新 1.72%')
  expect(position?.asOf).toBe('2026-01-07')
  expect(position?.source).toBe('bond_valuation rows · 估值口径 · 观察日 2026-01-07')
})

it('趋势卡：近 20 日变化 + 区间 WindowSummary，红涨绿跌按债券价格方向（invertColor）', async () => {
  const declining = yieldRows(Array.from({ length: 21 }, (_, index) => 0.02 - index * 0.00006))
  const metrics = bondL1Metrics({
    valuations: declining,
    valuationSummary: { change: -0.0008 },
    spreads: [],
    benchmarkLabel: 'x',
  })
  const trend = metrics.find(metric => metric.element === 'trend')
  expect(trend?.value).toBeCloseTo(-12, 6)
  expect(trend?.unit).toBe('bp 近20日变化')
  expect(trend?.arrow).toBe(true)
  expect(trend?.invertColor).toBe(true)
  expect(trend?.note).toBe('区间 -8bp · 收益率下行＝债券价格上涨')
  expect(trend?.source).toBe('bond_valuation rows · WindowSummary · 观察日 2026-01-25')

  // 收益率下行 → 债券价格上涨 → 红 ▲（负值上色，invertColor 反转 A 股方向）。
  await render(<L1MetricBand metrics={metrics} ariaLabel="L1 四要素指标带" />)
  const downTrend = card(host, 'trend')
  expect(downTrend.textContent).toContain('▲ -12.00bp 近20日变化')
  expect(downTrend.querySelector('.font-semibold')?.className).toContain('text-bull')

  // 收益率上行 → 债券价格下跌 → 绿 ▼。
  resetHost()
  root = createRoot(host)
  const rising = bondL1Metrics({
    valuations: yieldRows(Array.from({ length: 21 }, (_, index) => 0.018 + index * 0.00006)),
    valuationSummary: {},
    spreads: [],
    benchmarkLabel: 'x',
  })
  await render(<L1MetricBand metrics={rising} ariaLabel="L1 四要素指标带" />)
  const upTrend = card(host, 'trend')
  expect(upTrend.textContent).toContain('▼ 12.00bp 近20日变化')
  expect(upTrend.querySelector('.font-semibold')?.className).toContain('text-bear')
})

it('风险卡：区间日变化样本标准差 ×√252（估值口径）', () => {
  const metrics = bondL1Metrics({
    valuations: yieldRows([0.01, 0.0101, 0.0099, 0.0102]),
    valuationSummary: {},
    spreads: [],
    benchmarkLabel: 'x',
  })
  const risk = metrics.find(metric => metric.element === 'risk')
  // 日变化 bp = +1, −2, +3 → 样本标准差(n−1) × √252。
  expect(risk?.value).toBeCloseTo(Math.sqrt(114 / 18) * Math.sqrt(252), 6)
  expect(risk?.unit).toBe('bp 年化波动')
  expect(risk?.note).toBe('区间日变化年化 · 估值口径')
  expect(risk?.source).toBe('bond_valuation rows · 前端计算 std(Δy)×√252 · 观察日 2026-01-08')

  // 样本不足 3 点 → 整卡隐藏。
  expect(
    bondL1Metrics({ valuations: yieldRows([0.01, 0.0101]), valuationSummary: {}, spreads: [], benchmarkLabel: 'x' })
      .some(metric => metric.element === 'risk'),
  ).toBe(false)
})

it('空态：无数据或样本不足不产出任何卡，指标带渲染为空', async () => {
  expect(bondL1Metrics({ valuations: [], spreads: [], benchmarkLabel: 'x' })).toEqual([])
  expect(bondL1Metrics({ valuations: yieldRows([0.01]), valuationSummary: {}, spreads: spreadRows([40]), benchmarkLabel: 'x' })).toEqual([])
  await render(<L1MetricBand metrics={bondL1Metrics({ valuations: [], spreads: [], benchmarkLabel: 'x' })} ariaLabel="L1 四要素指标带" />)
  expect(host.textContent).toBe('')
})

it('视角条：三类利差 chip 与稿面一致，走阔/收窄/走平按窗口首末差，无数据整条隐藏', async () => {
  const chips = [
    spreadChip(spreadRows([39, 42]), '信用利差', '', 'credit'),
    spreadChip(spreadRows([15, 18]), '等级利差', 'AAA vs AA+'),
    spreadChip(spreadRows([55, 55]), '期限利差', '10Y-1Y'),
  ]
  await render(<BondPerspectiveStrip chips={chips} asOf="2026-01-05" />)
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('分型与对象观察')
  expect(host.textContent).toContain('利差观察')
  expect(host.textContent).toContain('信用利差 42bp')
  expect(host.textContent).toContain('走阔 +3bp · pbcioSpread')
  expect(host.textContent).toContain('等级利差 18bp')
  expect(host.textContent).toContain('AAA vs AA+ · pbcioSpread')
  expect(host.textContent).toContain('期限利差 55bp')
  expect(host.textContent).toContain('10Y-1Y · pbcioSpread')
  expect(host.textContent).toContain('最新共同观察日 2026-01-05')

  expect(spreadChip(spreadRows([42, 39]), '信用利差', '', 'credit')?.detail).toBe('收窄 -3bp')
  expect(spreadChip(spreadRows([42, 42]), '信用利差', '', 'credit')?.detail).toBe('走平 0bp')
  expect(spreadChip([], '信用利差', '', 'credit')).toBeNull()

  resetHost()
  root = createRoot(host)
  await render(<BondPerspectiveStrip chips={[null, null, null]} />)
  expect(host.textContent).toBe('')
})

it('结论：§4 句式由真实数据动态拼装，无数据返回 null', () => {
  const declining = yieldRows(Array.from({ length: 21 }, (_, index) => 0.02 - index * 0.00006))
  const conclusion = bondConclusion({
    valuations: declining,
    valuationSummary: { change: -0.0008 },
    spreads: spreadRows([45, 42]),
    rating: 'AAA',
    providerLabel: '中债估值',
  })
  expect(conclusion).toBe(
    '债券看利率风险与信用利差。收益率 1.88%、距区间高点 -12bp、近 20 日 -12bp（债券价格上涨）、年化波动 0bp；'
    + '参考利差 42bp 处区间 50% 分位，债项评级 AAA。口径：中债估值，截至 2026-01-25。',
  )

  // 无数据 → null（页面回退到缺口/空态文案）。
  expect(bondConclusion({ valuations: [], spreads: [], rating: null, providerLabel: null })).toBeNull()

  // 只有收益率窗口时仍产出 lead + 收益率子句（样本不足不出趋势）。
  const partial = bondConclusion({
    valuations: yieldRows([0.0162, 0.0235, 0.0172]),
    valuationSummary: {},
    spreads: [],
    rating: 'AAA',
    providerLabel: '中债估值',
  })
  // 日变化 bp = +73, −63 → 样本标准差(n−1) × √252。
  const partialVol = Math.sqrt(((73 - 5) ** 2 + (-63 - 5) ** 2) / 1) * Math.sqrt(252)
  expect(partial).toBe(
    `债券看利率风险与信用利差。收益率 1.72%、距区间高点 -63bp、年化波动 ${Math.round(partialVol)}bp；`
    + '债项评级 AAA。口径：中债估值，截至 2026-01-07。',
  )
})
