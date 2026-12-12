// @vitest-environment jsdom
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ErpSeriesPoint, IndexAnalysis } from '@/lib/pbcioTypes'
import { L1MetricBand, MetricCard, indexSourceFootnote, indexL1Metrics } from './L1MetricBand'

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

/** 跨度超过 1095 天的日频 ERP 序列（spec :86：series 不足 3 年滚动窗 → 位置卡隐藏）。 */
function erpSeries(points = 1400, startMs = Date.UTC(2022, 10, 7)): ErpSeriesPoint[] {
  return Array.from({ length: points }, (_, i) => ({
    date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
    erp: 4 + Math.sin(i / 50) * 0.5,
    pe: 13,
    bond_yield: 2.8,
  }))
}

const SERIES = erpSeries()
const LAST_ERP_DATE = SERIES[SERIES.length - 1].date

function baseData(patch: Partial<IndexAnalysis> = {}): IndexAnalysis {
  return {
    symbol: '000300.SH',
    bond_market: 'CN',
    fear_greed: { available: false },
    erp: {
      available: true, latest: 4.14, latest_date: LAST_ERP_DATE, latest_pe: 13, latest_bond_yield: 2.8,
      samples: SERIES.length, bond_source: '国债曲线', series: SERIES,
    },
    valuation_history: {
      available: true, latest_date: '2026-12-11', percentile: 25, samples: 1445,
      source: 'csi', valuation_field: 'csindex.index-perf.peg',
    },
    metrics: {
      available: true, as_of: '2026-12-08', momentum_20d: 1.5, momentum_60d: -2.1,
      drawdown_52w: -8.2, rsi_14: 47.7, volatility_20d: 18.9, ma20_deviation: 0.3,
    },
    drawdown: { available: true, as_of: '2026-12-08', max_drawdown_pct: -45.6, current_underwater_days: 791 },
    sources: { daily: [], valuation: [], bond: [] },
    inputs: {
      daily: { dataset: 'daily', available: true, source: 'tushare', source_registered: true, row_count: 100 },
      valuation: { dataset: 'index_valuation', available: true, source: 'csi', source_registered: true, row_count: 1445 },
      bond: { dataset: 'yield_curve', available: true, source: 'chinabond', source_registered: true, row_count: 11848 },
    },
    ...patch,
  } as IndexAnalysis
}

it('四卡齐全：4 个 article 固定顺序，位置卡显示「偏离 +X.Xσ」', async () => {
  await render(<L1MetricBand metrics={indexL1Metrics(baseData())} />)
  const cards = [...host.querySelectorAll('article')]
  expect(cards).toHaveLength(4)
  expect(cards.map(card => card.getAttribute('data-element'))).toEqual(['valuation', 'position', 'trend', 'risk'])
  expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(['估值分位', '股债收益差位置', '趋势', '风险'])
  expect(cards.every(card => card.getAttribute('data-state') === 'ok')).toBe(true)
  expect(host.textContent).toMatch(/偏离 [+-]?\d+\.\dσ/)
  expect(host.textContent).toContain('25.00%')
  expect(host.textContent).toContain('▲ 1.50%')
  expect(host.textContent).toContain('▼ -45.60%')
  expect(host.textContent).toContain('来源 index_valuation(PE) · yield_curve 国债曲线')
})

it('na 整卡隐藏：估值双源不可用 → 不产出估值条目，band 渲染 3 卡且无任何降级文案', async () => {
  const data = baseData({
    valuation_history: { available: false, reason: '至少需要 12 个已发布市盈率观察日才能计算估值分位' },
  })
  await render(<L1MetricBand metrics={indexL1Metrics(data)} />)
  const cards = [...host.querySelectorAll('article')]
  expect(cards).toHaveLength(3)
  expect(cards.map(card => card.getAttribute('data-element'))).toEqual(['position', 'trend', 'risk'])
  expect(host.textContent).not.toContain('估值分位')
  expect(host.textContent).not.toContain('暂无数据')
  expect(host.textContent).not.toContain('未接入')
  expect(host.textContent).not.toContain('估值数据不足')
})

it('空态过滤：value null 条目不渲染，0 条时组件返回 null', async () => {
  await render(<L1MetricBand metrics={[{ element: 'position', label: '股债收益差位置', value: null, state: 'empty', note: '占位说明' }]} />)
  expect(host.textContent).toBe('')
  expect(host.querySelectorAll('article')).toHaveLength(0)
  await render(<L1MetricBand metrics={indexL1Metrics(baseData({
    valuation_history: { available: false }, erp: { available: false },
    metrics: { available: false, reason: 'x' }, drawdown: { available: false },
  }))} />)
  expect(host.querySelectorAll('article')).toHaveLength(0)
})

it('卡片 asOf 渲染 time[datetime] 徽标，asOf 为空不渲染徽标', async () => {
  await render(<L1MetricBand metrics={indexL1Metrics(baseData())} />)
  expect(host.querySelector('time[datetime="2026-12-11"]')).not.toBeNull()
  expect(host.querySelector('time[datetime="2026-12-08"]')).not.toBeNull()
  expect(host.querySelector('time[datetime="' + LAST_ERP_DATE + '"]')).not.toBeNull()
  await render(<L1MetricBand metrics={[{ element: 'valuation', label: '估值分位', value: 25, unit: '%', asOf: null }]} />)
  expect(host.querySelector('time')).toBeNull()
  expect(host.querySelectorAll('article')).toHaveLength(1)
})

it('估值与行情双日期时指标带下沿给出不外推提示', async () => {
  await render(<L1MetricBand metrics={indexL1Metrics(baseData())} />)
  expect(host.textContent).toContain('两个日期不同，指标按各自截止日读取，不外推')
})

it('loading 出骨架不出空态文案，error 出 role=alert 与重试', async () => {
  await render(<L1MetricBand metrics={[]} loading />)
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
  expect(host.textContent).toBe('')
  await render(<L1MetricBand metrics={[]} error={new Error('boom')} onRetry={() => {}} />)
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  expect(host.textContent).toContain('boom')
  expect([...host.querySelectorAll('button')].some(button => button.textContent === '重试')).toBe(true)
  expect(host.querySelectorAll('[data-state="loading"]')).toHaveLength(4)
})

it('箭头按 A 股红涨绿跌着色：正值红▲、负值绿▼', async () => {
  await render(<MetricCard element="trend" label="趋势" value={2.1} unit="%" arrow />)
  let main = [...host.querySelectorAll('div')].find(div => div.className.includes('font-semibold'))!
  expect(main.textContent).toContain('▲ 2.10%')
  expect(main.className).toContain('text-bull')
  await render(<MetricCard element="trend" label="趋势" value={-3.2} unit="%" arrow />)
  main = [...host.querySelectorAll('div')].find(div => div.className.includes('font-semibold'))!
  expect(main.textContent).toContain('▼ -3.20%')
  expect(main.className).toContain('text-bear')
})

it('indexL1Metrics 纯单测：正常四卡 / 指标不可用隐藏趋势风险 / 估值源缺失隐藏估值 / 无 ERP 或序列不足隐藏位置 / 全不可用 0 条', () => {
  const metrics = indexL1Metrics(baseData())
  expect(metrics.map(metric => metric.element)).toEqual(['valuation', 'position', 'trend', 'risk'])
  expect(String(metrics[1].value)).toMatch(/偏离 [+-]?\d+\.\dσ/)
  expect(metrics[1].asOf).toBe(LAST_ERP_DATE)
  expect(metrics[0].asOf).toBe('2026-12-11')
  expect(metrics[2].asOf).toBe('2026-12-08')
  const noMetrics = indexL1Metrics(baseData({
    metrics: { available: false, reason: '当前指标输入不足' },
    drawdown: { available: false, reason: '回撤样本不足' },
  }))
  expect(noMetrics.map(metric => metric.element)).toEqual(['valuation', 'position'])
  const noValuation = indexL1Metrics(baseData({ valuation_history: { available: false } }))
  expect(noValuation.map(metric => metric.element)).toEqual(['position', 'trend', 'risk'])
  const noErp = indexL1Metrics(baseData({ erp: { available: false } }))
  expect(noErp.map(metric => metric.element)).toEqual(['valuation', 'trend', 'risk'])
  const shortSeries = indexL1Metrics(baseData({ erp: { available: true, bond_source: '国债曲线', series: erpSeries(300) } }))
  expect(shortSeries.map(metric => metric.element)).toEqual(['valuation', 'trend', 'risk'])
  const none = indexL1Metrics(baseData({
    valuation_history: { available: false }, erp: { available: false },
    metrics: { available: false }, drawdown: { available: false },
  }))
  expect(none).toHaveLength(0)
})

it('来源行由 data.inputs 拼装来源标签，含 fixture 时挂「示例数据」徽章', async () => {
  const footnote = indexSourceFootnote(baseData())
  expect(footnote?.text).toBe('来源：中证指数 PE · 中债国债收益率')
  expect(footnote?.fixture).toBe(false)
  const fixtureFootnote = indexSourceFootnote(baseData({
    inputs: {
      daily: { dataset: 'daily', available: true, source: 'fixture', source_registered: true, row_count: 10 },
      valuation: { dataset: 'index_valuation', available: true, source: 'fixture', source_registered: true, row_count: 10 },
      bond: { dataset: 'yield_curve', available: true, source: 'fixture', source_registered: true, row_count: 10 },
    },
  }))
  expect(fixtureFootnote?.fixture).toBe(true)
  expect(fixtureFootnote?.text).toBe('来源：示例数据')
  await render(<L1MetricBand metrics={indexL1Metrics(baseData())} footnote={fixtureFootnote} />)
  expect(host.querySelector('[data-testid="l1-metric-footnote"] span')?.textContent).toBe('示例数据')
})
