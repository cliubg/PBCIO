// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Overview } from './Strategies'
import { WINDOW_POINTS, marketPoints, median, windowStats } from './marketStats'
import { api, pbcioFirstSuccessUrl } from '@/lib/api'
import type { ResearchRow } from '@/lib/pbcioTypes'

let host: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.spyOn(api, 'pbcioCoverage').mockResolvedValue({ datasets: [], generation: 1 })
  vi.spyOn(api, 'pbcioQuant').mockResolvedValue({ strategies: [] })
  vi.spyOn(api, 'pbcioFavorites').mockResolvedValue({ symbols: [] })
  vi.spyOn(api, 'pbcioCatalog').mockResolvedValue({ items: [], total: 0 })
  vi.spyOn(api, 'pbcioJobs').mockResolvedValue({ jobs: [] })
  vi.spyOn(api, 'pbcioObservations').mockResolvedValue({ symbol: '', dataset: '', generation: 1, source: '', summary: {}, rows: [] })
  vi.spyOn(api, 'pbcioSamples').mockResolvedValue({
    schema_version: 1,
    active_bundle_id: 'pbcio-demo-2026-12-01-v1',
    provider_id: 'pbcio.demo.bundle',
    provider_kind: 'bundled_sample',
    data_origin: 'synthetic',
    as_of: '2026-12-01',
    read_only: true,
    network_required: false,
    credential_required: false,
    tasks: [],
    health: { status: 'ready' },
  })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ configured: false }), { status: 200, headers: { 'content-type': 'application/json' } })))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 构造一条日线：days 个交易日，线性斜坡使首日 100、末日 100*(1+growth)，窗口收益≈growth。 */
function dailyRows(symbol: string, source: string, days: number, growth: number, lastDate = '2026-12-15'): ResearchRow[] {
  const end = Date.parse(lastDate + 'T00:00:00Z')
  const daysAscending: string[] = []
  let offset = 0
  while (daysAscending.length < days) {
    const day = new Date(end - offset * 86400000).toISOString().slice(0, 10)
    offset += 1
    if (day.endsWith('7') || day.endsWith('1')) continue // 模拟休市
    daysAscending.push(day)
  }
  daysAscending.reverse()
  return daysAscending.map((date, index) => ({ symbol, date, close: 100 * (1 + growth * index / (days - 1)), source }))
}

function seriesRows(symbol: string, source: string, days: number, growth: number, lastDate = '2026-12-15'): ResearchRow[] {
  return dailyRows(symbol, source, days, growth, lastDate).map(row => ({ ...row, close: undefined, value: row.close as number }))
}

/** 12 项资产：各给不同收益，排名可预测；波动由线性收盘决定。 */
const ASSETS: { symbol: string; source: string; growth: number }[] = [
  { symbol: '000300.SH', source: 'tushare', growth: -0.21 },
  { symbol: '000905.SH', source: 'tushare', growth: -0.26 },
  { symbol: '000688.SH', source: 'tushare', growth: -0.31 },
  { symbol: 'HSI.HK', source: 'eastmoney', growth: -0.04 },
  { symbol: 'HSTECH.HK', source: 'hsi', growth: -0.18 },
  { symbol: 'SPX.US', source: 'yahoo', growth: -0.03 },
  { symbol: 'NDX.US', source: 'yahoo', growth: -0.1 },
  { symbol: 'H11001.CSI', source: 'tushare', growth: 0.02 },
  { symbol: '518880.SH', source: 'tushare', growth: -0.13 },
  { symbol: 'DCOILWTICO', source: 'eia', growth: 0.04 },
  { symbol: 'DXY', source: 'eastmoney', growth: 0.04 },
  { symbol: 'CFETS_USDCNY.CN', source: 'chinamoney', growth: -0.01 },
]

function mockMarketObservations() {
  vi.mocked(api.pbcioObservations).mockImplementation(async (dataset: string, params?: Record<string, string | number>) => {
    const symbol = String(params?.symbol ?? '')
    const spec = ASSETS.find(item => item.symbol === symbol)
    if (symbol === '000001.SH') {
      return { symbol, dataset, generation: 1, source: 'tushare', summary: {}, rows: seriesRows(symbol, 'tushare', WINDOW_POINTS, 0.05) }
    }
    if (symbol === 'XAUUSD.FXCM' || symbol === 'XAGUSD.FXCM') {
      return { symbol, dataset, generation: 1, source: 'fxcm', summary: {}, rows: seriesRows(symbol, 'fxcm', 35, 0) }
    }
    if (spec) {
      return { symbol, dataset, generation: 1, source: spec.source, summary: {}, rows: dataset === 'series' ? seriesRows(symbol, spec.source, WINDOW_POINTS + 6, spec.growth) : dailyRows(symbol, spec.source, WINDOW_POINTS + 6, spec.growth) }
    }
    return { symbol, dataset, generation: 1, source: '', summary: {}, rows: [] }
  })
}

it('shows a clickable offline sample entry on the overview', async () => {
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}><Overview /></QueryClientProvider>
    </MemoryRouter>,
  ))
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)))

  const link = host.querySelector<HTMLAnchorElement>('a[aria-label="打开离线样本研究"]')
  expect(link).not.toBeNull()
  expect(link?.getAttribute('href')).toBe(pbcioFirstSuccessUrl())
  expect(link?.getAttribute('href')).toContain('data_mode=sample')
  expect(link?.getAttribute('href')).toContain('bundle_id=pbcio-demo-2026-12-01-v1')
  expect(host.textContent).toContain('离线样本研究')
  expect(host.textContent).toContain('无需私人密钥或 AI')
  // 离线样本已降级进页底折叠（默认收起）。
  const fold = host.querySelector<HTMLDetailsElement>('[aria-label="后台管理"]')
  expect(fold).not.toBeNull()
  expect(fold?.open).toBe(false)
  expect(fold?.contains(link)).toBe(true)
})

async function mountOverview() {
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}><Overview /></QueryClientProvider>
    </MemoryRouter>,
  ))
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

function positions(selectors: string[]): number[] {
  const all = Array.from(host.querySelectorAll('*'))
  return selectors.map(selector => {
    const node = host.querySelector(selector)
    expect(node, '缺少段位: ' + selector).not.toBeNull()
    return all.indexOf(node!)
  })
}

it('总览改版：首屏先答全市场——Hero/四象限/表现条/市场卡按序，后台管理降级页底折叠', async () => {
  mockMarketObservations()
  vi.mocked(api.pbcioCoverage).mockResolvedValue({
    generation: 1,
    datasets: [
      { dataset: 'daily', source: 'tushare', entities: 10, rows: 100, first_date: '2023-01-03', last_date: '2026-12-15', oldest_entity_date: '2023-01-03', updated_at: '2026-12-15T02:00:00Z' },
    ],
  })
  vi.mocked(api.pbcioJobs).mockResolvedValue({
    jobs: [
      { id: 'j1', request: { source: 'tushare', dataset: 'daily', params: {} }, status: 'succeeded', created_at: '2026-12-14T00:00:00Z', started_at: '2026-12-14T00:30:00Z', finished_at: '2026-12-14T01:00:00Z', error: null, result: null, attempts: 1 },
      { id: 'j2', request: { source: 'tushare', dataset: 'daily', params: {} }, status: 'failed', created_at: '2026-12-14T00:00:00Z', started_at: '2026-12-14T00:30:00Z', finished_at: '2026-12-14T01:00:00Z', error: '连接超时', result: null, attempts: 1 },
    ],
  })
  vi.mocked(api.pbcioQuant).mockResolvedValue({
    strategies: [{ id: 'V3', name: 'V3 策略', status: 'HEALTHY', input_as_of: '2026-12-11', reason: '' }],
  })
  await mountOverview()

  // 段位齐全且按序：市场块在前，后台管理折叠在后，口径折叠常驻。
  const order = positions([
    '[role="tablist"]',
    '[aria-label="全市场核心结论"]',
    '[aria-label="近半年风险收益四象限"]',
    '[aria-label="资产表现条"]',
    '[aria-label="市场状态"]',
    '[aria-label="资产研究快捷入口"]',
    '[aria-label="后台管理"]',
    '[aria-label="解释与限制"]',
    '[aria-label="来源与口径"]',
  ])
  expect(order).toEqual([...order].sort((left, right) => left - right))

  // Hero：12 项资产收益中位数（数值与页面图同源，用同一统计函数复算）。
  const hero = host.querySelector('[aria-label="全市场核心结论"]')!
  const returns = ASSETS.map(spec => (windowStats(marketPoints(dailyRows(spec.symbol, spec.source, WINDOW_POINTS + 6, spec.growth))).returnPct as number))
  const expectedMedian = median(returns)!
  expect(hero.textContent).toContain('12 项资产近半年收益中位数')
  expect(hero.textContent).toContain(expectedMedian.toFixed(1) + '%')
  expect(hero.textContent).toContain('中位年化波动')

  // 四象限：12 个可点击散点（族色资产，名称+数值+截止日）。
  const quadrant = host.querySelector('[aria-label="近半年风险收益四象限"]')!
  const svg = quadrant.querySelector('svg[aria-label="近半年收益波动四象限散点图"]')!
  expect(svg.querySelectorAll('a[href^="/research/"]')).toHaveLength(12)
  expect(quadrant.textContent).toContain('近半年风险收益分化')
  expect(quadrant.textContent).toContain('数据缺口（未入图）')
  expect(quadrant.textContent).toContain('伦敦金现货')
  expect(quadrant.textContent).toContain('伦敦银')

  // 表现条：12 行按收益降序，首行=最高收益（原油/美元指数并列第一档）。
  const bars = host.querySelector('[aria-label="资产表现条"]')!
  const barLinks = bars.querySelectorAll('a[href^="/research/"]')
  expect(barLinks).toHaveLength(12)
  const topNames = ['美元指数', '原油WTI']
  expect(topNames).toContain(barLinks[0].querySelector('span')!.textContent)
  expect(bars.textContent).toContain('领跑')
  expect(bars.textContent).toContain('垫底')

  // 市场卡：三卡齐（A股/港股/美股），带涨跌幅。
  const cards = host.querySelector('[aria-label="市场状态"]')!
  expect(cards.textContent).toContain('A股')
  expect(cards.textContent).toContain('上证指数')
  expect(cards.textContent).toContain('恒生指数')
  expect(cards.textContent).toContain('标普500')
  expect(cards.textContent).toContain('收盘')

  // 后台管理折叠：离线样本 / 待处理事项 / 任务成败 / 六套量化策略都在折叠区内。
  const fold = host.querySelector('[aria-label="后台管理"]')!
  expect(fold.textContent).toContain('待处理事项')
  expect(fold.textContent).toContain('1 项失败或部分完成')
  expect(fold.textContent).toContain('任务成败')
  expect(fold.textContent).toContain('成功 1')
  expect(fold.textContent).toContain('六套量化策略')
  expect(fold.textContent).toContain('V3 策略')
  expect(fold.querySelector('a[href="/research/tasks"]')).not.toBeNull()

  // 来源页脚一行小灰字。
  expect(host.textContent).toContain('资料来源：本地 API')
})

it('总览改版空态：行情全缺不渲染市场块，任务无失败不渲染任务成败行，策略 0 行不渲染折叠块', async () => {
  vi.mocked(api.pbcioObservations).mockResolvedValue({ symbol: '', dataset: '', generation: 1, source: '', summary: {}, rows: [] })
  await mountOverview()
  expect(host.querySelector('[aria-label="全市场核心结论"]')).toBeNull()
  expect(host.querySelector('[aria-label="近半年风险收益四象限"]')).toBeNull()
  expect(host.querySelector('[aria-label="资产表现条"]')).toBeNull()
  expect(host.querySelector('[aria-label="市场状态"]')).toBeNull()
  // 页底折叠区两个口径 Tab 常驻，后台管理折叠常驻，页头锚点可达。
  expect(host.querySelector('[aria-label="解释与限制"]')).not.toBeNull()
  expect(host.querySelector('#page-sources')).not.toBeNull()
  expect(host.querySelector('[aria-label="后台管理"]')).not.toBeNull()
  expect(host.querySelector('a[aria-label="打开离线样本研究"]')).not.toBeNull()
  expect(host.querySelector('[aria-label="任务成败"]')).toBeNull()
  expect(host.querySelector('[aria-label="六套量化策略"]')).toBeNull()
})

it('总览改版缺口标注：不足 121 个日频点的资产不入图、不参与计算，列入缺口说明', async () => {
  // 恒生科技只给 60 个点（不足半年），其余齐全。
  vi.mocked(api.pbcioObservations).mockImplementation(async (dataset: string, params?: Record<string, string | number>) => {
    const symbol = String(params?.symbol ?? '')
    const spec = ASSETS.find(item => item.symbol === symbol)
    if (symbol === 'HSTECH.HK') {
      return { symbol, dataset, generation: 1, source: 'hsi', summary: {}, rows: dailyRows(symbol, 'hsi', 60, -0.18) }
    }
    if (symbol === '000001.SH') {
      return { symbol, dataset, generation: 1, source: 'tushare', summary: {}, rows: dailyRows(symbol, 'tushare', WINDOW_POINTS, 0.05) }
    }
    if (symbol === 'XAUUSD.FXCM' || symbol === 'XAGUSD.FXCM') {
      return { symbol, dataset, generation: 1, source: 'fxcm', summary: {}, rows: seriesRows(symbol, 'fxcm', 35, 0) }
    }
    if (spec) {
      return { symbol, dataset, generation: 1, source: spec.source, summary: {}, rows: dataset === 'series' ? seriesRows(symbol, spec.source, WINDOW_POINTS + 6, spec.growth) : dailyRows(symbol, spec.source, WINDOW_POINTS + 6, spec.growth) }
    }
    return { symbol, dataset, generation: 1, source: '', summary: {}, rows: [] }
  })
  await mountOverview()
  const quadrant = host.querySelector('[aria-label="近半年风险收益四象限"]')!
  expect(quadrant.querySelectorAll('a[href^="/research/"]')).toHaveLength(11)
  const gaps = Array.from(quadrant.querySelectorAll('span')).filter(node => node.textContent === '缺数据')
  expect(gaps).toHaveLength(3) // 恒生科技 + 伦敦金 + 伦敦银
  expect(quadrant.textContent).toContain('恒生科技')
  expect(quadrant.textContent).toContain('仅 60 个交易日')
})

it('批次2 error 四要素：覆盖接口失败给哪项失败、还能用什么、最后成功与恢复动作', async () => {
  vi.mocked(api.pbcioCoverage).mockRejectedValue(new Error('503 覆盖服务不可用'))
  await mountOverview()
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull())
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('数据覆盖状态读取失败：503 覆盖服务不可用')
  expect(alert.textContent).toContain('还能用：市场行情与资产研究入口照常可用')
  expect(alert.textContent).toContain('最后成功：')
  expect(alert.textContent).toContain('恢复：')
  const retry = Array.from(alert.querySelectorAll('button')).find(button => button.textContent === '重试')!
  expect(retry).toBeTruthy()
})


it('伦敦金现货/伦敦银历史够 121 个交易日后自动进入总览四象限（资产数变 14）', async () => {
  mockMarketObservations()
  const base = vi.mocked(api.pbcioObservations).getMockImplementation()!
  vi.mocked(api.pbcioObservations).mockImplementation(async (dataset, params) => {
    const symbol = String(params?.symbol ?? '')
    if (symbol === 'XAUUSD.FXCM' || symbol === 'XAGUSD.FXCM') {
      return { symbol, dataset, generation: 1, source: 'tushare', summary: {}, rows: seriesRows(symbol, 'tushare', WINDOW_POINTS + 6, 0.08) }
    }
    return base(dataset, params)
  })
  await mountOverview()
  const hero = host.querySelector('[aria-label="全市场核心结论"]')!
  expect(hero.textContent).toContain('14 项资产近半年收益中位数')
  const quadrant = host.querySelector('[aria-label="近半年风险收益四象限"]')!
  expect(quadrant.querySelectorAll('svg a[href^="/research/"]')).toHaveLength(14)
  expect(quadrant.textContent).toContain('伦敦金现货')
  expect(quadrant.textContent).toContain('伦敦银')
  expect(quadrant.textContent).not.toContain('数据缺口（未入图）')
  const bars = host.querySelector('[aria-label="资产表现条"]')!
  expect(bars.querySelectorAll('a[href^="/research/"]')).toHaveLength(14)
})
