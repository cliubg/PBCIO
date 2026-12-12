// @vitest-environment jsdom
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { L1MetricBand } from './L1MetricBand'
import { fxL1Metrics, fxWindowLabel } from './FxL1Band'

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

const CTX = { start: '2025-12-11', end: '2026-12-11', source: '中国货币网 CFETS', asOf: '2026-12-11' }

it('结构：四卡按序产出，数值、单位、note 与稿面口径一致', () => {
  const summary: ResearchRow = { change_ratio: -0.05090117, max_drawdown_ratio: -0.05143876, comparable: true }
  const metrics = fxL1Metrics(rowsFrom([7.0686, 6.9, 6.705, 6.8, 6.7088]), summary, CTX)
  expect(metrics.map(metric => metric.element)).toEqual(['valuation', 'position', 'trend', 'risk'])
  expect(metrics.map(metric => metric.label)).toEqual(['估值', '位置', '趋势', '风险'])

  const valuation = metrics[0]
  expect(valuation.value).toBe('40')
  expect(valuation.unit).toBe('% 窗口分位')
  expect(valuation.note).toBe('近 1 年 5 观察 · 最新值秩次 40.0% · 序列自身分位')
  expect(valuation.asOf).toBe('2026-12-11')
  expect(valuation.source).toBe('中国货币网 CFETS')

  const position = metrics[1]
  expect(position.value).toBe('1')
  expect(position.unit).toBe('% 区间位置')
  expect(position.note).toBe('距区间低点 +0.1% · 距高点 -5.1% · 区间 6.7050–7.0686')

  const trend = metrics[2]
  expect(trend.value).toBeCloseTo(-5.090117, 5)
  expect(trend.unit).toBe('% 区间变化')
  expect(trend.arrow).toBe(true)
  expect(trend.note).toBe('最新 6.7088 · 首个有效 7.0686 · 相对首个有效观测（同所选区间变化）')

  const risk = metrics[3]
  expect(risk.value).toBeCloseTo(-5.143876, 5)
  expect(risk.unit).toBe('% 最大回撤')
  expect(risk.arrow).toBe(true)
  expect(risk.note).toMatch(/年化波动 \d+\.\d%（√252） · 未修复 · 峰 7\.0686 → 谷 6\.7050/)
})

it('分位：估值=最新值秩次取整，位置=(last−min)/(max−min) 取整', () => {
  const low = fxL1Metrics(rowsFrom([10, 20, 30, 5]), undefined, CTX)
  expect(low.find(metric => metric.element === 'valuation')?.value).toBe('25')
  expect(low.find(metric => metric.element === 'position')?.value).toBe('0')

  const mid = fxL1Metrics(rowsFrom([10, 20, 30, 15]), undefined, CTX)
  expect(mid.find(metric => metric.element === 'valuation')?.value).toBe('50')
  expect(mid.find(metric => metric.element === 'position')?.value).toBe('25')
})

it('趋势同源：summary.change_ratio 优先于 rows 首尾，不可比时整卡隐藏', () => {
  const rows = rowsFrom([1, 2, 3, 4])
  // rows 首尾为 +300%，但 summary 同源值为 -5% → 必须取 summary。
  const withSummary = fxL1Metrics(rows, { change_ratio: -0.05 } as ResearchRow, CTX)
  expect(withSummary.find(metric => metric.element === 'trend')?.value).toBeCloseTo(-5, 5)

  const withoutSummary = fxL1Metrics(rows, undefined, CTX)
  expect(withoutSummary.find(metric => metric.element === 'trend')?.value).toBeCloseTo(300, 5)

  const notComparable = fxL1Metrics(rows, { change_ratio: -0.05, comparable: false } as ResearchRow, CTX)
  expect(notComparable.find(metric => metric.element === 'trend')?.value).toBeNull()
})

it('回撤：summary.max_drawdown_ratio 同源，缺失回退 rows 实算，note 给峰→谷与修复状态', () => {
  const rows = rowsFrom([10, 7, 8, 6.5, 9])
  const withSummary = fxL1Metrics(rows, { max_drawdown_ratio: -0.13 } as ResearchRow, CTX)
  const risk = withSummary.find(metric => metric.element === 'risk')
  expect(risk?.value).toBeCloseTo(-13, 5)
  expect(risk?.note).toContain('峰 10.0000 → 谷 6.5000')

  // 回退实算：(6.5−10)/10 = -35%。
  const fallback = fxL1Metrics(rows, undefined, CTX).find(metric => metric.element === 'risk')
  expect(fallback?.value).toBeCloseTo(-35, 5)

  // 最新值回到区间高点 → 已修复。
  const recovered = fxL1Metrics(rowsFrom([10, 7, 12]), { max_drawdown_ratio: -0.3 } as ResearchRow, CTX)
  expect(recovered.find(metric => metric.element === 'risk')?.note).toContain('已修复')
})

it('年化波动：日相对变化样本标准差 × √252', () => {
  // 日收益 std≈11.02% × √252 ≈ 175.0%（大波动 fixture 便于断言公式接线）。
  const metrics = fxL1Metrics(rowsFrom([1, 1.1, 1.0, 1.1, 1.0]), undefined, CTX)
  const risk = metrics.find(metric => metric.element === 'risk')
  expect(risk?.note).toContain('年化波动 175.0%（√252）')
})

it('窗口标签：随 DateRange 起止日推导', () => {
  expect(fxWindowLabel('2025-12-11', '2026-12-11')).toBe('近 1 年')
  expect(fxWindowLabel('2026-11-11', '2026-12-11')).toBe('近 1 月')
  expect(fxWindowLabel('2024-12-11', '2026-12-11')).toBe('近 3 年')
  expect(fxWindowLabel(undefined, '2026-12-11')).toBe('')
})

it('空态整卡隐藏：空/单点序列不产出指标，区间无波动隐藏位置卡', async () => {
  expect(fxL1Metrics([])).toEqual([])
  expect(fxL1Metrics(rowsFrom([7.0]))).toEqual([])
  await render(<L1MetricBand metrics={fxL1Metrics([])} ariaLabel="L1 四要素指标带" />)
  expect(host.textContent).toBe('')

  const flat = fxL1Metrics(rowsFrom([5, 5, 5, 5]), undefined, CTX)
  expect(flat.find(metric => metric.element === 'position')?.state).toBe('na')
  await render(<L1MetricBand metrics={flat} ariaLabel="L1 四要素指标带" />)
  expect(host.querySelector('article[data-element="position"]')).toBeNull()
  expect(host.querySelector('article[data-element="valuation"]')).not.toBeNull()
})

it('涨红跌绿：升序趋势红 ▲、降序绿 ▼、估值与位置中性无箭头', async () => {
  await render(<L1MetricBand metrics={fxL1Metrics(rowsFrom([1, 2, 3]), undefined, CTX)} ariaLabel="L1 四要素指标带" />)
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
  await render(<L1MetricBand metrics={fxL1Metrics(rowsFrom([3, 2, 1]), undefined, CTX)} ariaLabel="L1 四要素指标带" />)
  const downTrend = card(host, 'trend')
  expect(downTrend.textContent).toContain('▼ -66.67% 区间变化')
  expect(downTrend.querySelector('.font-semibold')?.className).toContain('text-bear')
  const downRisk = card(host, 'risk')
  expect(downRisk.textContent).toContain('▼ -66.67% 最大回撤')
  expect(downRisk.querySelector('.font-semibold')?.className).toContain('text-bear')
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('L1 四要素指标带')
})
