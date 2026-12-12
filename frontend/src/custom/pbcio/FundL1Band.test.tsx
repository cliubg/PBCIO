// @vitest-environment jsdom
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { L1MetricBand } from './L1MetricBand'
import { FundPerspectiveStrip, cr10Percent, fundL1Metrics, termSpreadBp } from './FundL1Band'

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

/** 从第 1 天起的等间隔净值序列（value=单位净值口径，与 rawNavRows 对齐）。 */
function rowsFrom(values: number[], adjusted?: (value: number, index: number) => number | null): ResearchRow[] {
  return values.map((value, index) => ({
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    unit_nav: value,
    value,
    ...(adjusted ? { adj_nav: adjusted(value, index) } : {}),
  }))
}

function card(hostEl: HTMLDivElement, element: string): HTMLElement {
  const found = hostEl.querySelector(`article[data-element="${element}"]`)
  if (!found) throw new Error(`missing card ${element}`)
  return found as HTMLElement
}

it('结构：位置/趋势/风险三卡按序产出，数值、单位、note 与稿面口径一致', () => {
  const metrics = fundL1Metrics(rowsFrom([2.0, 2.4, 1.8, 2.2, 2.04]))
  expect(metrics.map(metric => metric.element)).toEqual(['position', 'trend', 'risk'])
  expect(metrics.map(metric => metric.label)).toEqual(['位置', '趋势', '风险'])

  const position = metrics[0]
  expect(position.value).toBe('60')
  expect(position.unit).toBe('% 区间净值分位')
  expect(position.note).toBe('区间净值中位数 2.0400')
  expect(position.asOf).toBe('2026-01-05')
  expect(position.source).toBe('fund_nav')

  const trend = metrics[1]
  expect(trend.value).toBeCloseTo(2, 5)
  expect(trend.unit).toBe('% 区间变化')
  expect(trend.arrow).toBe(true)
  expect(trend.note).toBe('收盘 2.0400')

  const risk = metrics[2]
  expect(risk.value).toBeCloseTo(-25, 5)
  expect(risk.unit).toBe('% 最大回撤')
  expect(risk.arrow).toBe(true)
  expect(risk.note).toMatch(/20日年化波动 \d+\.\d% · 距峰值 -15\.0%/)
  expect(risk.source).toBe('峰值 2026-01-02 → 谷值 2026-01-03 · fund_nav')
})

it('结构：21 点以上给出 20日动量与收盘', () => {
  const values = Array.from({ length: 25 }, (_, index) => 2 + index * 0.01)
  const trend = fundL1Metrics(rowsFrom(values)).find(metric => metric.element === 'trend')
  expect(trend?.note).toContain('20日动量 +9.8% · 收盘 2.2400')
})

it('分位：按窗口内不高于最新值的占比取整，复权序列全时优先', () => {
  const position = fundL1Metrics(rowsFrom([5, 1, 2, 3, 4])).find(metric => metric.element === 'position')
  expect(position?.value).toBe('80')
  expect(position?.note).toBe('区间净值中位数 3.0000')

  // value 单调上升时若用 value 序列分位为 100；复权序列含高点 → 应得 75。
  const adjustedFull = fundL1Metrics(rowsFrom([10, 11, 12, 13], value => (value === 11 ? 14 : value)))
  expect(adjustedFull.find(metric => metric.element === 'position')?.value).toBe('75')
  expect(adjustedFull.find(metric => metric.element === 'risk')?.value).toBeCloseTo((12 / 14 - 1) * 100, 5)

  // 复权缺失一点 → 回退 value 序列。
  const adjustedPartial = fundL1Metrics(rowsFrom([10, 11, 12, 13], (value, index) => (index === 1 ? null : value)))
  expect(adjustedPartial.find(metric => metric.element === 'position')?.value).toBe('100')
})

it('涨红跌绿：上涨趋势红 ▲、下跌趋势与回撤绿 ▼、零回撤中性无箭头', async () => {
  await render(<L1MetricBand metrics={fundL1Metrics(rowsFrom([1, 2, 3]))} ariaLabel="L1 四要素指标带" />)
  const upTrend = card(host, 'trend')
  expect(upTrend.textContent).toContain('▲ 200.00% 区间变化')
  expect(upTrend.querySelector('.font-semibold')?.className).toContain('text-bull')
  const flatRisk = card(host, 'risk')
  expect(flatRisk.textContent).toContain('0.00% 最大回撤')
  expect(flatRisk.textContent).not.toContain('▲')
  expect(flatRisk.textContent).not.toContain('▼')
  expect(flatRisk.querySelector('.font-semibold')?.className).toContain('text-foreground')

  host.remove()
  host = document.createElement('div')
  document.body.append(host)
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(<L1MetricBand metrics={fundL1Metrics(rowsFrom([3, 2, 1]))} ariaLabel="L1 四要素指标带" />)
  const downTrend = card(host, 'trend')
  expect(downTrend.textContent).toContain('▼ -66.67% 区间变化')
  expect(downTrend.querySelector('.font-semibold')?.className).toContain('text-bear')
  const downRisk = card(host, 'risk')
  expect(downRisk.textContent).toContain('▼ -66.67% 最大回撤')
  expect(downRisk.querySelector('.font-semibold')?.className).toContain('text-bear')
  expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('L1 四要素指标带')
})

it('空态整卡隐藏：空序列/单点序列不产出指标，指标带渲染为空', async () => {
  expect(fundL1Metrics([])).toEqual([])
  expect(fundL1Metrics(rowsFrom([2.0]))).toEqual([])
  await render(<L1MetricBand metrics={fundL1Metrics([])} ariaLabel="L1 四要素指标带" />)
  expect(host.textContent).toBe('')
})

it('CR10：最新报告期、同分母（占净值优先）前十大权重之和', () => {
  const holdings: ResearchRow[] = [
    ...Array.from({ length: 12 }, (_, index) => ({
      period_end: '2026-09-30',
      holding_code: `stock${index}`,
      weight_nav_ratio: 0.04,
      weight_stock_assets_ratio: 0.5,
    })),
    { period_end: '2026-06-30', holding_code: 'old', weight_nav_ratio: 0.9 },
  ]
  const summary = cr10Percent(holdings)
  expect(summary?.periodEnd).toBe('2026-09-30')
  expect(summary?.value).toBeCloseTo(40, 5)
  expect(cr10Percent([])).toBeNull()
  expect(cr10Percent([{ period_end: '2026-09-30', holding_code: 'x' }])).toBeNull()
})

it('10Y-1Y 利差：取最新同时具备 1 年与 10 年期限的曲线日', () => {
  const curve: ResearchRow[] = [
    { date: '2026-12-11', term_years: 10, value: 0.019 },
    { date: '2026-12-10', term_years: '1', value: 0.014 },
    { date: '2026-12-10', term_years: 10, value: 0.0185 },
    { date: '2026-12-09', term_years: 1, value: 0.013 },
    { date: '2026-12-09', term_years: 10, value: 0.0175 },
  ]
  const spread = termSpreadBp(curve)
  expect(spread?.date).toBe('2026-12-10')
  expect(spread?.value).toBeCloseTo(45, 5)
  expect(termSpreadBp([{ date: '2026-12-10', term_years: 10, value: 0.019 }])).toBeNull()
  expect(termSpreadBp([])).toBeNull()
})

it('视角条：股基渲染 CR10 chip，债基渲染利差 chip，无数据整条隐藏', async () => {
  await render(<FundPerspectiveStrip kind="equity" typeLabel="股票型" cr10={{ value: 42.6, periodEnd: '2026-09-30' }} />)
  const equity = host.querySelector('section')
  expect(equity?.getAttribute('aria-label')).toBe('分型与对象观察')
  expect(host.textContent).toContain('分型观察 · 股票型')
  expect(host.textContent).toContain('CR10 集中度 42.6% 十大股票口径 · 非完整组合')
  expect(host.textContent).toContain('fund_holdings · 报告期 2026-09-30')

  host.remove()
  host = document.createElement('div')
  document.body.append(host)
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(<FundPerspectiveStrip kind="bond" typeLabel="债券型" spread={{ value: 45.3, date: '2026-12-10' }} />)
  expect(host.textContent).toContain('分型观察 · 债券型')
  expect(host.textContent).toContain('环境参考 10Y-1Y 利差 45bp yield_curve · 非本基金久期')

  host.remove()
  host = document.createElement('div')
  document.body.append(host)
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(<FundPerspectiveStrip kind="equity" typeLabel="股票型" cr10={null} />)
  expect(host.textContent).toBe('')
  await render(<FundPerspectiveStrip kind={null} />)
  expect(host.textContent).toBe('')
})
