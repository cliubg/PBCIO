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
    EIA_OPEC_CRUDE: [{ date: '2026-08-01', value: 25065.9 }],
    STEO_COPS_OPEC: [{ date: '2026-12-01', value: 0.01 }],
    INDPRO: [{ date: '2026-10-01', value: 102.4152 }, { date: '2026-11-01', value: 102.2902 }],
  }
}

it('按品种族分派请求：黄金/白银/原油各取各的序列', () => {
  expect(frameworkFamily('XAUUSD.FXCM')).toBe('gold')
  expect(frameworkFamily('XAGUSD.FXCM')).toBe('silver')
  expect(frameworkFamily('DCOILWTICO')).toBe('oil')
  const goldRequests = frameworkRequests('XAUUSD.FXCM')
  const gold = goldRequests.map(item => item.symbol)
  expect(gold).toContain('XAGUSD.FXCM')
  expect(gold).toContain('DCOILWTICO')
  expect(gold).not.toContain('WCESTUS1')
  expect(gold).toEqual(expect.arrayContaining(['DFII10', 'DGS10', 'DGS2', 'T10YIE', 'VIXCLS', 'DXY', 'CFETS_USDCNY.CN', 'CFTC_GOLD', 'AU2702.SHF', 'AU2706.SHF', 'GCZ26.CMX', 'GCJ27.CMX']))
  expect(goldRequests.filter(item => item.dataset === 'futures_daily').map(item => item.symbol)).toEqual(['AU2702.SHF', 'AU2706.SHF'])
  const silver = frameworkRequests('XAGUSD.FXCM').map(item => item.symbol)
  expect(silver).toContain('XAUUSD.FXCM')
  expect(silver).toContain('CFTC_SILVER')
  expect(silver).not.toContain('WCESTUS1')
  const oilRequests = frameworkRequests('DCOILWTICO')
  const oil = oilRequests.map(item => item.symbol)
  expect(oil).toEqual(expect.arrayContaining(['WCESTUS1', 'WCSSTUS1', 'WCRFPUS2', 'WCRRIUS2', 'WPULEUS3', 'WGFUPUS2', 'WKJUPUS2', 'WDIUPUS2', 'DCOILBRENTEU', 'SC2702.INE', 'SC2712.INE', 'CLF27.NYM', 'CLX27.NYM', 'EIA_OPEC_CRUDE', 'STEO_COPS_OPEC', 'INDPRO']))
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
  const fallback = seriesPoints([{ date: '2026-01-01', value: 5 }])
  expect(percentile5y(fallback)).toBeNull()
})

it('黄金框架：双属性分支、真实读数、商品属性待接入', () => {
  const model = buildFramework('XAUUSD.FXCM', goldData())
  expect(model.family).toBe('gold')
  expect(model.title).toBe('黄金分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['金融属性 · 保值', '金融属性 · 避险', '商品属性', '比价与量化', '资金与持仓'])
  expect(model.cards.map(card => card.key)).toEqual(['gold-macro', 'gold-haven', 'gold-goods', 'gold-quant', 'gold-flows', 'gold-risk'])
  expect(model.cards.map(card => card.no)).toEqual(['01', '02', '03', '04', '05', '06'])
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
  const term = quant.metrics!.find(item => item.label === '期限结构 · COMEX 黄金')!
  expect(term.value).toBe('升水 1.64%')
  expect(term.sub).toBe('近月 GCZ26 3659.1 / 远月 GCJ27 3719.0 美元/盎司')
  expect(term.detail).toBe('12-18 · 原生曲线')
  const flows = model.cards[4].metrics!
  expect(flows[0].label).toBe('COMEX 黄金非商业净多头')
  expect(flows[0].value).toBe('+168,557')
  expect(flows[0].detail).toBe('12-16 · 周 +844 · 总持仓 365,321')
  const risk = model.cards[5].metrics!
  expect(risk.map(item => item.label)).toEqual(['20 日年化波动率', '60 日年化波动率', '近 1 年最大回撤'])
  expect(model.summary).toContain('实际利率 2.81%')
  expect(model.summary).toContain('金银比 86.44')
  expect(model.summary).toContain('COMEX 黄金期限结构升水 1.64%')
  expect(model.summary).toContain('COMEX 黄金非商业净多头 +168,557 张（周 +844）')
  expect(model.summary).toContain('待接入')
})

it('白银框架：货币 + 工业 + 供给 + 比价，金银比用黄金/白银共同日期', () => {
  const data = goldData()
  data['XAGUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 40 : 20 + index * (22.338 / 299))
  data['XAUUSD.FXCM'] = daily('2024-01-01', 300, index => index === 299 ? 3457.6 : 1000 + index * (2659.79 / 299))
  data.CFTC_SILVER = [{ date: '2026-12-16', value: 13527, net_change: 542, open_interest: 112728 }]
  const model = buildFramework('XAGUSD.FXCM', data)
  expect(model.title).toBe('白银分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['货币属性', '工业属性', '供给', '比价与量化', '资金与持仓'])
  expect(model.cards.map(card => card.key)).toEqual(['silver-money', 'silver-industry', 'silver-supply', 'silver-quant', 'silver-flows', 'silver-risk'])
  expect(model.cards.map(card => card.no)).toEqual(['01', '02', '03', '04', '05', '06'])
  expect(model.cards[1].kind).toBe('pending')
  expect(model.cards[2].kind).toBe('pending')
  const ratio = model.cards[3].metrics!.find(item => item.label === '金银比')!
  expect(ratio.value).toBe('86.44')
  const flows = model.cards[4].metrics![0]
  expect(flows.value).toBe('+13,527')
  expect(flows.detail).toBe('12-16 · 周 +542 · 总持仓 112,728')
  expect(model.summary).toContain('COMEX 白银非商业净多头 +13,527 张（周 +542）')
})

it('原油框架：库存接 EIA 周度、Brent−WTI 价差、期限结构待接入', () => {
  const model = buildFramework('DCOILWTICO', oilData())
  expect(model.title).toBe('原油分析框架')
  expect(model.branches.map(branch => branch.title)).toEqual(['供给', '需求', '库存', '价差与结构', '宏观与量化'])
  expect(model.cards.map(card => card.key)).toEqual(['oil-supply', 'oil-demand', 'oil-inventory', 'oil-curve', 'oil-macro', 'oil-quant'])
  const supply = model.cards[0].metrics!
  expect(supply.find(item => item.label === '美国原油产量')!.value).toBe('14,202')
  expect(supply.find(item => item.label === '美国原油产量')!.detail).toBe('千桶/日 · 12-11 · 周 -13')
  const opecMetric = supply.find(item => item.label === 'OPEC 原油产量（12 国合计）')!
  expect(opecMetric.value).toBe('25,066')
  expect(opecMetric.detail).toBe('千桶/日 · 2026-08 · 12 国合计')
  const spareMetric = supply.find(item => item.label === 'OPEC 剩余产能')!
  expect(spareMetric.value).toBe('0.01')
  expect(spareMetric.detail).toBe('百万桶/日 · 2026-12 · STEO 预估')
  expect(supply.find(item => item.label === '地缘事件')!.pending).toBe(true)
  const demand = model.cards[1].metrics!
  expect(demand.find(item => item.label === '炼厂产能利用率')!.value).toBe('96.9%')
  expect(demand.find(item => item.label === '炼厂产能利用率')!.detail).toBe('% · 12-11 · 周 -0.8')
  expect(demand.find(item => item.label === '炼厂原油净投入')!.value).toBe('17,170')
  expect(demand.find(item => item.label === '炼厂原油净投入')!.detail).toBe('千桶/日 · 12-11 · 周 -272')
  expect(demand.find(item => item.label === '汽油产品供应')!.value).toBe('8,457')
  expect(demand.find(item => item.label === '汽油产品供应')!.detail).toBe('千桶/日 · 12-11 · 周 -102')
  expect(demand.find(item => item.label === '航煤产品供应')!.value).toBe('1,575')
  expect(demand.find(item => item.label === '航煤产品供应')!.detail).toBe('千桶/日 · 12-11 · 周 -418')
  expect(demand.find(item => item.label === '馏分油产品供应')!.value).toBe('3,809')
  expect(demand.find(item => item.label === '馏分油产品供应')!.detail).toBe('千桶/日 · 12-11 · 周 +657')
  const growth = demand.find(item => item.label === '全球增长 · 美国工业产出')!
  expect(growth.value).toBe('102.29')
  expect(growth.detail).toBe('2026-11 · 月 -0.1%')
  const inventory = model.cards[2].metrics!
  expect(inventory[0].value).toBe('422,481')
  expect(inventory[0].detail).toBe('千桶 · 12-11 · 周 -2,074')
  expect(inventory[1].value).toBe('263,108')
  expect(inventory[1].detail).toContain('周 -3,964')
  const curve = model.cards[3].metrics!
  const spread = curve.find(item => item.label === 'Brent−WTI 价差')!
  expect(spread.value).toBe('5.60 美元/桶')
  expect(spread.detail).toContain('5年')
  const term = curve.find(item => item.label === '期限结构 · NYMEX WTI')!
  expect(term.value).toBe('远月贴水 12.2%')
  expect(term.sub).toBe('近月 CLF27 81.60 / 远月 CLX27 71.62 美元/桶')
  expect(term.detail).toBe('12-18 · 原生曲线')
  expect(model.summary).toContain('EIA 商业原油库存 422,481 千桶（周 -2,074）')
  expect(model.summary).toContain('Brent−WTI 价差 5.60 美元/桶')
  expect(model.summary).toContain('美国原油产量 14,202 千桶/日（周 -13）')
  expect(model.summary).toContain('炼厂产能利用率 96.9%（周 -0.8）')
  expect(model.summary).toContain('汽油产品供应 8,457 千桶/日')
  expect(model.summary).toContain('OPEC 原油产量 25,066 千桶/日')
  expect(model.summary).toContain('WTI 期限结构远月贴水 12.2%')
  expect(model.summary).toContain('地缘事件只做定性，OPEC 以外成员国产量待接入')
})

it('没有数据时不编数字：读数显示「—」/「未取到」，待接入照常保留', () => {
  const model = buildFramework('XAUUSD.FXCM', {})
  const macro = model.cards[0].metrics!
  expect(macro.every(item => item.value === '—' && item.detail === '未取到')).toBe(true)
  const quant = model.cards[3]
  expect(quant.meter).toBeUndefined()
  expect(quant.metrics!.find(item => item.label === '金银比')!.value).toBe('—')
  expect(quant.metrics!.find(item => item.label === '期限结构')!.pending).toBe(true)
  expect(model.cards[2].kind).toBe('pending')
  expect(model.cards[4].metrics![0].value).toBe('—')
  expect(model.cards[4].metrics![0].detail).toBe('未取到（CFTC）')
  const oil = buildFramework('DCOILWTICO', {})
  expect(oil.cards[2].metrics![0].value).toBe('—')
  expect(oil.cards[2].metrics![0].detail).toBe('未取到（EIA）')
  expect(oil.cards[3].metrics!.find(item => item.label === '期限结构')!.pending).toBe(true)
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
