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
  DGS10: daily('2026-10-25', 25, index => index === 4 ? 4.84 : index === 24 ? 4.90 : 4.85),
  DGS2: daily('2026-10-25', 25, index => index === 4 ? 4.46 : index === 24 ? 4.71 : 4.55),
  T10YIE: daily('2026-10-25', 25, index => index === 4 ? 2.05 : index === 24 ? 2.13 : 2.08),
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
    'AU2702.SHF': [{ date: '2026-12-18', value: 794.08 }],
    'AU2706.SHF': [{ date: '2026-12-18', value: 797.98 }],
    'GCZ26.CMX': [{ date: '2026-12-18', value: 3659.1 }],
    'GCJ27.CMX': [{ date: '2026-12-18', value: 3719.0 }],
    CFTC_GOLD: [{ date: '2026-12-16', value: 168557, net_change: 844, open_interest: 365321 }],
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
    WGFUPUS2: [
      { date: '2026-12-04', value: 8559 },
      { date: '2026-12-11', value: 8457 },
    ],
    WKJUPUS2: [
      { date: '2026-12-04', value: 1993 },
      { date: '2026-12-11', value: 1575 },
    ],
    WDIUPUS2: [
      { date: '2026-12-04', value: 3152 },
      { date: '2026-12-11', value: 3809 },
    ],
    'SC2702.INE': [{ date: '2026-12-18', value: 582.4 }],
    'SC2712.INE': [{ date: '2026-12-18', value: 519.3 }],
    'CLF27.NYM': [{ date: '2026-12-18', value: 81.6 }],
    'CLX27.NYM': [{ date: '2026-12-18', value: 71.62 }],
    EIA_OPEC_CRUDE: [
      { date: '2026-07-01', value: 25868 },
      { date: '2026-08-01', value: 25065.9 },
    ],
    COPS_OPEC: [
      { date: '2026-11-01', value: 0.02 },
      { date: '2026-12-01', value: 0.01 },
    ],
    INDPRO: [{ date: '2026-10-01', value: 102.4152 }, { date: '2026-11-01', value: 102.2902 }],
  }
}

it('按品种族分派请求：黄金/白银/原油各取各的序列', () => {
  expect(frameworkFamily('XAUUSD.FXCM')).toBe('gold')
  expect(frameworkFamily('XAGUSD.FXCM')).toBe('silver')
  expect(frameworkFamily('DCOILWTICO')).toBe('oil')
  const goldRequests = frameworkRequests('XAUUSD.FXCM')
  const gold = goldRequests.map(item => item.symbol)
  expect(gold).toEqual(expect.arrayContaining(['XAGUSD.FXCM', 'DCOILWTICO', 'DFII10', 'DGS10', 'DGS2', 'T10YIE', 'VIXCLS', 'DXY', 'CFETS_USDCNY.CN', 'CFTC_GOLD', 'AU2702.SHF', 'AU2706.SHF', 'GCZ26.CMX', 'GCJ27.CMX']))
  expect(gold).not.toContain('WCESTUS1')
  expect(goldRequests.filter(item => item.dataset === 'futures_daily').map(item => item.symbol)).toEqual(['AU2702.SHF', 'AU2706.SHF'])
  const silver = frameworkRequests('XAGUSD.FXCM').map(item => item.symbol)
  expect(silver).toEqual(expect.arrayContaining(['XAUUSD.FXCM', 'CFTC_SILVER']))
  const oilRequests = frameworkRequests('DCOILWTICO')
  const oil = oilRequests.map(item => item.symbol)
  expect(oil).toEqual(expect.arrayContaining(['WCESTUS1', 'WCSSTUS1', 'WCRFPUS2', 'WCRRIUS2', 'WPULEUS3', 'WGFUPUS2', 'WKJUPUS2', 'WDIUPUS2', 'DCOILBRENTEU', 'SC2702.INE', 'SC2712.INE', 'CLF27.NYM', 'CLX27.NYM', 'EIA_OPEC_CRUDE', 'COPS_OPEC', 'INDPRO']))
  expect(oilRequests.filter(item => item.dataset === 'futures_daily').map(item => item.symbol)).toEqual(['SC2702.INE', 'SC2712.INE'])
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
  expect(percentile5y(seriesPoints([{ date: '2026-01-01', value: 5 }]))).toBeNull()
})

it('黄金框架：每个子项带边际变化、含义、利多/利空，且不出现待接入占位', () => {
  const model = buildFramework('XAUUSD.FXCM', goldData())
  expect(model.title).toBe('黄金分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['金融属性 · 保值', '金融属性 · 避险', '比价与量化', '资金与持仓'])
  expect(model.cards.map(card => card.key)).toEqual(['gold-macro', 'gold-haven', 'gold-quant', 'gold-flows', 'gold-risk'])

  const macro = model.cards[0].metrics
  const realRate = macro.find(item => item.label === '美国 10 年期实际利率')!
  expect(realRate.value).toBe('2.81%')
  expect(realRate.detail).toContain('+21bp')
  expect(realRate.signal).toBe('bear')
  expect(realRate.meaning).toContain('利空黄金')
  const dxy = macro.find(item => item.label === '美元指数')!
  expect(dxy.value).toBe('105.95')
  expect(dxy.detail).toContain('20日 +')
  expect(dxy.signal).toBe('bear')
  const curve = macro.find(item => item.label === '美债 10Y−2Y 利差')!
  expect(curve.value).toBe('+0.19')
  expect(curve.detail).toContain('20日 -19bp')
  expect(curve.signal).toBe('bull')
  expect(curve.meaning).toContain('偏多黄金')
  const breakeven = macro.find(item => item.label === '10 年期盈亏平衡通胀')!
  expect(breakeven.value).toBe('2.13%')
  expect(breakeven.detail).toContain('20日 +8bp')
  expect(breakeven.signal).toBe('bull')
  expect(breakeven.meaning).toContain('利多黄金')

  const haven = model.cards[1].metrics
  const vix = haven.find(item => item.label === 'VIX 恐慌指数')!
  expect(vix.detail).toContain('-4.41')
  expect(vix.signal).toBe('bear')
  expect(vix.meaning).toContain('利空黄金')
  expect(haven.find(item => item.label === '美元兑人民币中间价')!.signal).toBe('bear')

  const quant = model.cards[2]
  expect(quant.meter!.value).toBe(100)
  expect(quant.meter!.signal).toBe('bear')
  expect(quant.meter!.meaning).toContain('估值偏高')
  expect(quant.meter!.label).toBe('5 年价格分位（估值）')
  const gs = quant.metrics.find(item => item.label === '金银比')!
  expect(gs.value).toBe('86.44')
  expect(gs.signal).toBe('neutral')
  expect(quant.metrics.find(item => item.label === '金油比')!.value).toBe('47.1')
  const term = quant.metrics.find(item => item.label === '期限结构 · COMEX 黄金')!
  expect(term.value).toBe('升水 1.64%')
  expect(term.sub).toBe('近月 GCZ26 3659.1 / 远月 GCJ27 3719.0 美元/盎司')
  expect(term.detail).toBe('12-18 · 原生曲线')
  expect(term.signal).toBe('neutral')
  expect(term.meaning).toContain('中性')

  const flows = model.cards[3].metrics[0]
  expect(flows.value).toBe('+168,557')
  expect(flows.detail).toBe('12-16 · 周 +844 · 总持仓 365,321')
  expect(flows.signal).toBe('bull')
  expect(flows.meaning).toContain('边际利多')

  const risk = model.cards[4].metrics
  expect(risk.map(item => item.label)).toEqual(['20 日年化波动率', '60 日年化波动率', '近 1 年最大回撤'])
  expect(risk.every(item => item.signal === 'neutral' && item.meaning)).toBe(true)

  expect(model.summary).toContain('利多')
  expect(model.summary).toContain('利空')
  expect(model.summary).toContain('主要利多')
  expect(model.summary).toContain('5 年 100.0% 分位')
  expect(model.summary).not.toContain('待接入')
  for (const card of model.cards) for (const metric of card.metrics) {
    expect(metric.meaning, `${metric.label} 缺少含义`).toBeTruthy()
    expect(metric.signal, `${metric.label} 缺少方向`).toBeDefined()
  }
})

it('白银框架：货币 + 比价量化 + 持仓，金银比按相对估值给方向', () => {
  const data = goldData()
  data['XAGUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 40 : 20 + index * (22.338 / 299))
  data['XAUUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 3457.6 : 1000 + index * (2659.79 / 299))
  data.CFTC_SILVER = [{ date: '2026-12-16', value: 13527, net_change: 542, open_interest: 112728 }]
  const model = buildFramework('XAGUSD.FXCM', data)
  expect(model.title).toBe('白银分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['货币属性', '比价与量化', '资金与持仓'])
  expect(model.cards.map(card => card.key)).toEqual(['silver-money', 'silver-quant', 'silver-flows', 'silver-risk'])
  expect(model.cards.every(card => card.metrics.length > 0)).toBe(true)
  const ratio = model.cards[1].metrics.find(item => item.label === '金银比')!
  expect(ratio.value).toBe('86.44')
  expect(ratio.signal).toBeDefined()
  expect(ratio.meaning).toContain('金银比')
  const flows = model.cards[2].metrics[0]
  expect(flows.value).toBe('+13,527')
  expect(flows.detail).toBe('12-16 · 周 +542 · 总持仓 112,728')
  expect(flows.signal).toBe('bull')
  expect(model.summary).not.toContain('待接入')
})

it('原油框架：供给/需求/库存/价差/宏观，每项带周度或月度边际变化与方向', () => {
  const model = buildFramework('DCOILWTICO', oilData())
  expect(model.title).toBe('原油分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['供给', '需求', '库存', '价差与结构', '宏观与量化'])
  expect(model.cards.map(card => card.key)).toEqual(['oil-supply', 'oil-demand', 'oil-inventory', 'oil-curve', 'oil-macro', 'oil-quant', 'oil-risk'])

  const supply = model.cards[0].metrics
  const us = supply.find(item => item.label === '美国原油产量')!
  expect(us.value).toBe('14,202')
  expect(us.detail).toBe('千桶/日 · 12-11 · 周 -13')
  expect(us.signal).toBe('bull')
  expect(us.meaning).toContain('供给收缩，利多原油')
  const opec = supply.find(item => item.label === 'OPEC 原油产量（12 国合计）')!
  expect(opec.value).toBe('25,066')
  expect(opec.detail).toBe('千桶/日 · 2026-08 · 12 国合计')
  expect(opec.signal).toBe('bull')
  expect(opec.meaning).toContain('OPEC 减产')
  const spare = supply.find(item => item.label === 'OPEC 剩余产能')!
  expect(spare.value).toBe('0.01')
  expect(spare.detail).toBe('百万桶/日 · 2026-12 · STEO 预估')
  expect(spare.signal).toBe('bull')

  const demand = model.cards[1].metrics
  const util = demand.find(item => item.label === '炼厂产能利用率')!
  expect(util.value).toBe('96.9%')
  expect(util.detail).toBe('% · 12-11 · 周 -0.8')
  expect(util.signal).toBe('bear')
  expect(demand.find(item => item.label === '汽油产品供应')!.value).toBe('8,457')
  expect(demand.find(item => item.label === '汽油产品供应')!.signal).toBe('bear')
  expect(demand.find(item => item.label === '馏分油产品供应')!.value).toBe('3,809')
  expect(demand.find(item => item.label === '馏分油产品供应')!.signal).toBe('bull')
  const growth = demand.find(item => item.label === '全球增长 · 美国工业产出')!
  expect(growth.value).toBe('102.29')
  expect(growth.detail).toBe('指数 · 2026-11')
  expect(growth.signal).toBe('bear')
  expect(growth.meaning).toContain('全球增长代理回落')

  const inventory = model.cards[2].metrics
  expect(inventory[0].value).toBe('422,481')
  expect(inventory[0].detail).toBe('千桶 · 12-11 · 周 -2,074')
  expect(inventory[0].signal).toBe('bull')
  expect(inventory[1].value).toBe('263,108')
  expect(inventory[1].detail).toBe('千桶 · 12-11 · 周 -3,964')
  expect(inventory[1].signal).toBe('bear')

  const curve = model.cards[3].metrics
  const spread = curve.find(item => item.label === 'Brent−WTI 价差')!
  expect(spread.value).toBe('5.60')
  expect(spread.signal).toBe('neutral')
  const term = curve.find(item => item.label === '期限结构 · NYMEX WTI')!
  expect(term.value).toBe('远月贴水 12.2%')
  expect(term.sub).toBe('近月 CLF27 81.60 / 远月 CLX27 71.62 美元/桶')
  expect(term.detail).toBe('12-18 · 原生曲线')
  expect(term.signal).toBe('bull')
  expect(term.meaning).toContain('利多原油')

  expect(model.cards[4].metrics.map(item => item.label)).toEqual(['美元指数', '美国 10 年期实际利率', 'VIX 恐慌指数'])
  expect(model.cards[5].meter!.value).toBe(100)
  expect(model.cards[5].meter!.signal).toBe('bear')
  expect(model.cards[5].metrics.find(item => item.label === '60 日变化')!.signal).toBe('bull')
  expect(model.cards[6].metrics.every(item => item.signal === 'neutral')).toBe(true)

  expect(model.summary).toContain('利多')
  expect(model.summary).toContain('利空')
  expect(model.summary).not.toContain('待接入')
  for (const card of model.cards) for (const metric of card.metrics) {
    expect(metric.meaning, `${metric.label} 缺少含义`).toBeTruthy()
    expect(metric.signal, `${metric.label} 缺少方向`).toBeDefined()
  }
})

it('没有数据时不编数字：读数显示「—」，不显示待接入占位文案', () => {
  const model = buildFramework('XAUUSD.FXCM', {})
  expect(model.cards.length).toBe(5)
  const macro = model.cards[0].metrics
  expect(macro.every(item => item.value === '—' && item.detail === '未取到')).toBe(true)
  expect(model.cards[2].meter).toBeUndefined()
  expect(model.cards[2].metrics.find(item => item.label === '金银比')!.value).toBe('—')
  expect(model.cards[3].metrics[0].value).toBe('—')
  expect(model.summary).not.toContain('待接入')
  const oil = buildFramework('DCOILWTICO', {})
  expect(oil.cards[2].metrics[0].value).toBe('—')
  expect(oil.cards[2].metrics[0].detail).toBe('未取到')
  expect(oil.cards[3].metrics.find(item => item.label.startsWith('期限结构'))!.value).toBe('—')
})

let host: HTMLDivElement | undefined

afterEach(() => { host?.remove(); host = undefined; vi.restoreAllMocks() })

it('组件渲染：画出思维导图、方向标签与解释文案', async () => {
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
  expect(host.textContent).toContain('利多')
  expect(host.textContent).toContain('利空')
  expect(host.textContent).toContain('实际利率上行')
  expect(host.textContent).toContain('5 年价格分位（估值）')
  expect(host.textContent).toContain('不构成投资建议')
  expect(host.textContent).not.toContain('待接入')
  await act(async () => root.unmount())
})
