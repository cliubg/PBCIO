// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { ResearchRow } from '@/lib/pbcioTypes'
import {
  CommodityFramework, buildFramework, frameworkFamily, frameworkRequests, percentile5y, seriesPoints,
} from './CommodityFramework'

function addDays(iso: string, days: number): string {
  const date = new Date(iso + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** 等距日频序列：起点 2024-01-01，共 n 个点，值由 fn 生成。 */
function daily(start: string, n: number, fn: (index: number) => number): ResearchRow[] {
  return Array.from({ length: n }, (_, index) => ({ date: addDays(start, index), value: fn(index) }))
}

const MACRO: Record<string, ResearchRow[]> = {
  DFII10: daily('2026-10-25', 25, index => index === 4 ? 2.60 : index === 24 ? 2.81 : 2.75),
  DGS10: daily('2026-12-15', 2, index => index === 0 ? 4.84 : 4.90),
  DGS2: daily('2026-12-15', 2, index => index === 0 ? 4.46 : 4.71),
  T10YIE: daily('2026-12-16', 2, index => index === 0 ? 2.09 : 2.13),
  VIXCLS: daily('2026-10-25', 25, index => index === 4 ? 28.18 : index === 24 ? 23.77 : 25),
  DXY: daily('2024-01-01', 300, index => index === 299 ? 105.95 : 90 + index * 0.05),
  'CFETS_USDCNY.CN': daily('2024-01-01', 300, index => index === 299 ? 6.7087 : 7),
}

function goldData(): Record<string, ResearchRow[]> {
  return {
    ...MACRO,
    'XAUUSD.FXCM': daily('2024-01-01', 300, index => 1000 + index * (2659.79 / 299)),
    'XAGUSD.FXCM': daily('2024-01-01', 300, index => 20 + index * (22.338 / 299)),
    DCOILWTICO: daily('2024-01-01', 300, index => 40 + index * (37.73 / 299)),
  }
}

function oilData(): Record<string, ResearchRow[]> {
  return {
    ...MACRO,
    DCOILWTICO: daily('2024-01-01', 300, index => 20 + index * (57.73 / 299)),
    DCOILBRENTEU: daily('2024-01-01', 300, index => 30 + index * (53.33 / 299)),
    WCESTUS1: [
      { date: '2026-11-27', value: 426000 },
      { date: '2026-12-04', value: 424555 },
      { date: '2026-12-11', value: 422481 },
    ],
    WCSSTUS1: [
      { date: '2026-12-04', value: 267072 },
      { date: '2026-12-11', value: 263108 },
    ],
    WCRFPUS2: [
      { date: '2026-12-04', value: 14215 },
      { date: '2026-12-11', value: 14202 },
    ],
    WCRRIUS2: [
      { date: '2026-12-04', value: 17442 },
      { date: '2026-12-11', value: 17170 },
    ],
    WPULEUS3: [
      { date: '2026-12-04', value: 97.7 },
      { date: '2026-12-11', value: 96.9 },
    ],
  }
}

it('按品种族分派请求：黄金/白银/原油各取各的序列', () => {
  expect(frameworkFamily('XAUUSD.FXCM')).toBe('gold')
  expect(frameworkFamily('XAGUSD.FXCM')).toBe('silver')
  expect(frameworkFamily('DCOILWTICO')).toBe('oil')
  const gold = frameworkRequests('XAUUSD.FXCM').map(item => item.symbol)
  expect(gold).toContain('XAGUSD.FXCM')
  expect(gold).toContain('DCOILWTICO')
  expect(gold).not.toContain('WCESTUS1')
  expect(gold).toEqual(expect.arrayContaining(['DFII10', 'DGS10', 'DGS2', 'T10YIE', 'VIXCLS', 'DXY', 'CFETS_USDCNY.CN']))
  const silver = frameworkRequests('XAGUSD.FXCM').map(item => item.symbol)
  expect(silver).toContain('XAUUSD.FXCM')
  expect(silver).not.toContain('WCESTUS1')
  const oil = frameworkRequests('DCOILWTICO').map(item => item.symbol)
  expect(oil).toEqual(expect.arrayContaining(['WCESTUS1', 'WCSSTUS1', 'WCRFPUS2', 'WCRRIUS2', 'WPULEUS3', 'DCOILBRENTEU']))
  expect(oil).not.toContain('XAGUSD.FXCM')
})

it('5年分位：窗口从最新观察日往前推 5 年，包含当前值', () => {
  const pts = seriesPoints([
    { date: '2019-01-01', value: 999 },
    { date: '2022-01-01', value: 10 },
    { date: '2024-01-01', value: 20 },
    { date: '2026-01-01', value: 30 },
  ])
  expect(percentile5y(pts)).toBe(100)
  const fallback = seriesPoints([{ date: '2026-01-01', value: 5 }])
  expect(percentile5y(fallback)).toBeNull()
})

it('黄金框架：双属性分支、真实读数、商品属性待接入', () => {
  const model = buildFramework('XAUUSD.FXCM', goldData())
  expect(model.family).toBe('gold')
  expect(model.title).toBe('黄金分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['金融属性 · 保值', '金融属性 · 避险', '商品属性', '比价与量化'])
  expect(model.cards.map(card => card.key)).toEqual(['gold-macro', 'gold-haven', 'gold-goods', 'gold-quant', 'gold-risk'])
  const macro = model.cards[0].metrics!
  expect(macro.find(item => item.label === '美国 10 年期实际利率')!.value).toBe('2.81%')
  expect(macro.find(item => item.label === '美国 10 年期实际利率')!.detail).toContain('+21bp')
  expect(macro.find(item => item.label === '美元指数')!.value).toBe('105.95')
  const curve = macro.find(item => item.label === '美债 10Y−2Y 利差')!
  expect(curve.value).toBe('+0.19')
  expect(curve.sub).toBe('10Y 4.90% / 2Y 4.71%')
  const haven = model.cards[1].metrics!
  expect(haven.find(item => item.label === 'VIX 恐慌指数')!.value).toBe('23.77')
  expect(haven.find(item => item.label === 'VIX 恐慌指数')!.detail).toContain('-4.41')
  expect(haven.find(item => item.label === '美元兑人民币中间价')!.value).toBe('6.7087')
  const goods = model.cards[2]
  expect(goods.kind).toBe('pending')
  expect(goods.hint).toContain('World Gold Council')
  expect(goods.slots).toContain('央行购金')
  const quant = model.cards[3]
  expect(quant.meter!.value).toBe(100)
  expect(quant.metrics!.find(item => item.label === '金银比')!.value).toBe('86.44')
  expect(quant.metrics!.find(item => item.label === '金油比')!.value).toBe('47.1')
  const risk = model.cards[4].metrics!
  expect(risk.map(item => item.label)).toEqual(['20 日年化波动率', '60 日年化波动率', '近 1 年最大回撤'])
  expect(model.summary).toContain('实际利率 2.81%')
  expect(model.summary).toContain('金银比 86.44')
  expect(model.summary).toContain('待接入')
})

it('白银框架：货币 + 工业 + 供给 + 比价，金银比用黄金/白银共同日期', () => {
  const data = goldData()
  data['XAGUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 40 : 20 + index * (22.338 / 299))
  data['XAUUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 3457.6 : 1000 + index * (2659.79 / 299))
  const model = buildFramework('XAGUSD.FXCM', data)
  expect(model.title).toBe('白银分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['货币属性', '工业属性', '供给', '比价与量化'])
  expect(model.cards.map(card => card.key)).toEqual(['silver-money', 'silver-industry', 'silver-supply', 'silver-quant', 'silver-risk'])
  expect(model.cards[1].kind).toBe('pending')
  expect(model.cards[2].kind).toBe('pending')
  const ratio = model.cards[3].metrics!.find(item => item.label === '金银比')!
  expect(ratio.value).toBe('86.44')
})

it('原油框架：库存接 EIA 周度、Brent−WTI 价差、期限结构待接入', () => {
  const model = buildFramework('DCOILWTICO', oilData())
  expect(model.title).toBe('原油分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['供给', '需求', '库存', '价差与结构', '宏观与量化'])
  expect(model.cards.map(card => card.key)).toEqual(['oil-supply', 'oil-demand', 'oil-inventory', 'oil-curve', 'oil-macro', 'oil-quant'])
  const supply = model.cards[0].metrics!
  expect(supply.find(item => item.label === '美国原油产量')!.value).toBe('14,202')
  expect(supply.find(item => item.label === '美国原油产量')!.detail).toBe('千桶/日 · 12-11 · 周 -13')
  expect(supply.find(item => item.label.startsWith('OPEC+'))!.pending).toBe(true)
  const demand = model.cards[1].metrics!
  expect(demand.find(item => item.label === '炼厂产能利用率')!.value).toBe('96.9%')
  expect(demand.find(item => item.label === '炼厂产能利用率')!.detail).toBe('% · 12-11 · 周 -0.8')
  expect(demand.find(item => item.label === '炼厂原油净投入')!.value).toBe('17,170')
  expect(demand.find(item => item.label === '炼厂原油净投入')!.detail).toBe('千桶/日 · 12-11 · 周 -272')
  const inventory = model.cards[2].metrics!
  expect(inventory[0].value).toBe('422,481')
  expect(inventory[0].detail).toBe('千桶 · 12-11 · 周 -2,074')
  expect(inventory[1].value).toBe('263,108')
  expect(inventory[1].detail).toContain('周 -3,964')
  const curve = model.cards[3].metrics!
  const spread = curve.find(item => item.label === 'Brent−WTI 价差')!
  expect(spread.value).toBe('5.60 美元/桶')
  expect(spread.detail).toContain('5年')
  const term = curve.find(item => item.label === '期限结构')!
  expect(term.pending).toBe(true)
  expect(term.value).toBe('待接入')
  expect(model.summary).toContain('EIA 商业原油库存 422,481 千桶（周 -2,074）')
  expect(model.summary).toContain('Brent−WTI 价差 5.60 美元/桶')
  expect(model.summary).toContain('美国原油产量 14,202 千桶/日（周 -13）')
  expect(model.summary).toContain('炼厂产能利用率 96.9%（周 -0.8）')
})

it('没有数据时不编数字：读数显示「—」/「未取到」，待接入照常保留', () => {
  const model = buildFramework('XAUUSD.FXCM', {})
  const macro = model.cards[0].metrics!
  expect(macro.every(item => item.value === '—' && item.detail === '未取到')).toBe(true)
  const quant = model.cards[3]
  expect(quant.meter).toBeUndefined()
  expect(quant.metrics!.find(item => item.label === '金银比')!.value).toBe('—')
  expect(model.cards[2].kind).toBe('pending')
  const oil = buildFramework('DCOILWTICO', {})
  expect(oil.cards[2].metrics![0].value).toBe('—')
  expect(oil.cards[2].metrics![0].detail).toBe('未取到（EIA）')
})

let host: HTMLDivElement | undefined

afterEach(() => { host?.remove(); host = undefined; vi.restoreAllMocks() })

it('组件渲染：按当前序列画出该族思维导图与卡片', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const data = goldData()
  vi.spyOn(api, 'pbcioObservations').mockImplementation(async (_dataset, params) => {
    const symbol = String(params?.symbol ?? '')
    return { symbol, dataset: 'series', rows: data[symbol] ?? [], summary: {}, generation: 1 }
  })
  host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  await act(async () => {
    root.render(<QueryClientProvider client={client}><CommodityFramework symbol="XAUUSD.FXCM" /></QueryClientProvider>)
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(host.querySelector('[aria-label="黄金分析框架思维导图"]')).not.toBeNull()
  expect(host.textContent).toContain('黄金分析框架')
  expect(host.textContent).toContain('金融属性 · 保值')
  expect(host.textContent).toContain('2.81%')
  expect(host.textContent).toContain('金银比')
  expect(host.textContent).toContain('待接入')
  expect(host.textContent).toContain('不构成投资建议')
  await act(async () => root.unmount())
})
