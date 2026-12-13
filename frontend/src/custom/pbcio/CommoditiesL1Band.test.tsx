// @vitest-environment jsdom
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { L1MetricBand } from './L1MetricBand'
import { commoditiesL1Metrics } from './CommoditiesL1Band'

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

/** 从 2025-12-11 起的等间隔日频序列。 */
function rowsFrom(values: number[]): ResearchRow[] {
  return values.map((value, index) => ({
    date: new Date(Date.UTC(2025, 11, 11 + index)).toISOString().slice(0, 10),
    value,
  }))
}

function card(hostEl: HTMLDivElement, element: string): HTMLElement {
  const found = hostEl.querySelector(`article[data-element="${element}"]`)
  if (!found) throw new Error(`missing card ${element}`)
  return found as HTMLElement
}

/** WTI 形状 fixture：first 57.76 / min 55.44 / max 114.58 / valley 69.60 / last 84.21（稿面 §2 实测口径）。 */
const WTI_ROWS = rowsFrom([57.76, 60, 55.44, 100, 114.58, 90, 69.6, 84.21])
const WTI_SUMMARY: ResearchRow = { count: 249, change_ratio: 0.45792936, max_drawdown_ratio: -0.39256415, comparable: true }
const CTX = { start: '2025-12-11', end: '2026-12-11', source: '美国能源信息署', asOf: '2026-12-08' }

it('结构：四卡按序产出，数值、单位、note 与稿面口径一致，asOf 如实 12-08', () => {
  const metrics = commoditiesL1Metrics(WTI_ROWS, WTI_SUMMARY, CTX)
  expect(metrics.map(metric => metric.element)).toEqual(['valuation', 'position', 'trend', 'risk'])
  expect(metrics.map(metric => metric.label)).toEqual(['估值', '位置', '趋势', '风险'])
  for (const metric of metrics) expect(metric.asOf).toBe('2026-12-08')

  const valuation = metrics[0]
  expect(valuation.value).toBe('63')
  expect(valuation.unit).toBe('% 窗口分位')
  expect(valuation.note).toBe('近 1 年 8 观察 · 最新值秩次 62.5% · 序列自身分位')
  expect(valuation.source).toBe('美国能源信息署')

  const position = metrics[1]
  expect(position.value).toBe('49')
  expect(position.unit).toBe('% 区间位置')
  expect(position.note).toBe('距区间低点 +51.9% · 距高点 -26.5% · 区间 55.44 – 114.58')

  const trend = metrics[2]
  expect(trend.value).toBe(45.8)
  expect(trend.unit).toBe('% 区间变化')
  expect(trend.arrow).toBe(true)
  expect(trend.note).toBe('最新 84.21 · 首个有效 57.76 · 相对首个有效观测（同所选区间变化）')

  const risk = metrics[3]
  expect(risk.value).toBe(-39.3)
  expect(risk.unit).toBe('% 最大回撤')
  expect(risk.arrow).toBe(true)
  expect(risk.note).toMatch(/年化波动 \d+\.\d% · 未修复 · 峰 114\.58 → 谷 69\.60（日频 √252）/)
})

it('分位：估值=最新值秩次取整，位置=(last−min)/(max−min) 取整', () => {
  const low = commoditiesL1Metrics(rowsFrom([10, 20, 30, 5]), undefined, CTX)
  expect(low.find(metric => metric.element === 'valuation')?.value).toBe('25')
  expect(low.find(metric => metric.element === 'position')?.value).toBe('0')

  const mid = commoditiesL1Metrics(rowsFrom([10, 20, 30, 15]), undefined, CTX)
  expect(mid.find(metric => metric.element === 'valuation')?.value).toBe('50')
  expect(mid.find(metric => metric.element === 'position')?.value).toBe('25')
})

it('趋势同源：summary.change_ratio 优先于 rows 首尾，不可比时整卡隐藏', () => {
  const rows = rowsFrom([1, 2, 3, 4])
  // rows 首尾为 +300%，但 summary 同源值为 -5% → 必须取 summary。
  const withSummary = commoditiesL1Metrics(rows, { change_ratio: -0.05 } as ResearchRow, CTX)
  expect(withSummary.find(metric => metric.element === 'trend')?.value).toBe(-5)

  const withoutSummary = commoditiesL1Metrics(rows, undefined, CTX)
  expect(withoutSummary.find(metric => metric.element === 'trend')?.value).toBe(300)

  const notComparable = commoditiesL1Metrics(rows, { change_ratio: -0.05, comparable: false } as ResearchRow, CTX)
  expect(notComparable.find(metric => metric.element === 'trend')?.value).toBeNull()
})

it('回撤：summary.max_drawdown_ratio 同源，缺失回退 rows 实算，note 给峰→谷与修复状态', () => {
  const rows = rowsFrom([10, 7, 8, 6.5, 9])
  const withSummary = commoditiesL1Metrics(rows, { max_drawdown_ratio: -0.13 } as ResearchRow, CTX)
  const risk = withSummary.find(metric => metric.element === 'risk')
  expect(risk?.value).toBe(-13)
  expect(risk?.note).toContain('峰 10.00 → 谷 6.50')

  // 回退实算：(6.5−10)/10 = -35%。
  const fallback = commoditiesL1Metrics(rows, undefined, CTX).find(metric => metric.element === 'risk')
  expect(fallback?.value).toBe(-35)

  // 最新值回到区间高点 → 已修复。
  const recovered = commoditiesL1Metrics(rowsFrom([10, 7, 12]), { max_drawdown_ratio: -0.3 } as ResearchRow, CTX)
  expect(recovered.find(metric => metric.element === 'risk')?.note).toContain('已修复')
})

it('年化波动：日相对变化样本标准差 × √252，note 按稿面「日频 √252」尾注', () => {
  // 日收益 std≈11.02% × √252 ≈ 175.0%（大波动 fixture 便于断言公式接线）。
  const metrics = commoditiesL1Metrics(rowsFrom([1, 1.1, 1.0, 1.1, 1.0]), undefined, CTX)
  const risk = metrics.find(metric => metric.element === 'risk')
  expect(risk?.note).toBe('年化波动 175.0% · 未修复 · 峰 1.10 → 谷 1.00（日频 √252）')
})

it('窗口标签：随 DateRange 起止日推导', () => {
  const year = commoditiesL1Metrics(WTI_ROWS, undefined, { start: '2025-12-11', end: '2026-12-11' })
  expect(year[0].note).toContain('近 1 年 8 观察')
  const month = commoditiesL1Metrics(rowsFrom([1, 2, 3]), undefined, { start: '2026-11-11', end: '2026-12-11' })
  expect(month[0].note).toContain('近 1 月 3 观察')
  const threeYears = commoditiesL1Metrics(rowsFrom([1, 2, 3]), undefined, { start: '2024-12-11', end: '2026-12-11' })
  expect(threeYears[0].note).toContain('近 3 年 3 观察')
})

it('空态整卡隐藏：空/单点序列不产出指标，区间无波动隐藏位置卡', async () => {
  expect(commoditiesL1Metrics([])).toEqual([])
  expect(commoditiesL1Metrics(rowsFrom([84.21]))).toEqual([])
  await render(<L1MetricBand metrics={commoditiesL1Metrics([])} ariaLabel="L1 四要素指标带" />)
  expect(host.textContent).toBe('')

  const flat = commoditiesL1Metrics(rowsFrom([5, 5, 5, 5]), undefined, CTX)
  expect(flat.find(metric => metric.element === 'position')?.state).toBe('na')
  await render(<L1MetricBand metrics={flat} ariaLabel="L1 四要素指标带" />)
  expect(host.querySelector('article[data-element="position"]')).toBeNull()
  expect(host.querySelector('article[data-element="valuation"]')).not.toBeNull()
})

it('涨红跌绿：升序趋势红 ▲、降序绿 ▼、估值与位置中性无箭头', async () => {
  await render(<L1MetricBand metrics={commoditiesL1Metrics(rowsFrom([1, 2, 3]), undefined, CTX)} ariaLabel="L1 四要素指标带" />)
  const upTrend = card(host, 'trend')
  expect(upTrend.textContent).toContain('▲ 200.00% 区间变化')
  expect(upTrend.querySelector('.font-semibold')?.className).toContain('text-bull')
  expect(card(host, 'valuation').querySelector('.font-semibold')?.className).toContain('text-foreground')
  expect(card(host, 'position').querySelector('.font-semibold')?.className).toContain('text-foreground')

  host.remove()
  host = document.createElement('div')
  document.body.append(host)
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(<L1MetricBand metrics={commoditiesL1Metrics(rowsFrom([3, 2, 1]), undefined, CTX)} ariaLabel="L1 四要素指标带" />)
  const downTrend = card(host, 'trend')
  expect(downTrend.textContent).toContain('▼ -66.70% 区间变化')
  expect(downTrend.querySelector('.font-semibold')?.className).toContain('text-bear')
  const downRisk = card(host, 'risk')
  expect(downRisk.textContent).toContain('▼ -66.70% 最大回撤')
  expect(downRisk.querySelector('.font-semibold')?.className).toContain('text-bear')
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('L1 四要素指标带')
})
