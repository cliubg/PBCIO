// @vitest-environment jsdom
// AI P2 — ai-coverage-inventory.md §5 items 12-15: 六页 + 低优先页上下文注册。
// 断言每页渲染后发布 research context 携带对应 page_id (后端 allowlist 已同步)。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getResearchContext, setResearchContext } from '@/lib/researchContext'
import { Dashboard } from './Dashboard'
import { AnalysisDetail } from './AnalysisDetail'
import { Watchlist } from './Watchlist'
import { Screener } from './Screener'
import { Factors } from './Factors'
import { Backtest } from './Backtest'
import { Branding } from './Branding'
import { Dev } from './Dev'
import { Onboarding } from './Onboarding'

// 扩展注册表在测试中未冻结 → 各读取点统一返回空（Dashboard.status.test 等同款先例）
vi.mock('@/extensions/registry', () => ({
  getFrontendExtensionRoutes: () => [],
  getFrontendExtensionNavigation: () => [],
  getFrontendExtensionSlots: () => [],
  getFrontendSlotRegistrations: () => [],
}))

class NoopEventSource {
  constructor(_url: string) {}
  addEventListener() {}
  removeEventListener() {}
  close() {}
  dispatchEvent() { return false }
}

let host: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('EventSource', NoopEventSource)
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false },
  }))
  // 网络全部失败 → 各页停在未加载态, 只验证上下文注册不受数据影响
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network disabled in P2PageContext test'))))
  setResearchContext(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  client.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setResearchContext(null)
})

async function render(element: ReactElement, route = '/') {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[route]}>
          {element}
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
  // 等挂载 effect 与失败的 query settle
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
}

it('Dashboard 注册 asset.market.environment', async () => {
  await render(<Dashboard />, '/market-dashboard')
  expect(getResearchContext()).toMatchObject({ page_id: 'asset.market.environment' })
})

it('分析详情注册 research.analysis 并带 menu_id', async () => {
  await render(
    <Routes><Route path="/analysis/:menuId" element={<AnalysisDetail />} /></Routes>,
    '/analysis/industry',
  )
  expect(getResearchContext()).toMatchObject({ page_id: 'research.analysis' })
  expect(getResearchContext()?.filters).toMatchObject({ menu_id: 'industry' })
})

it('自选注册 research.watchlist', async () => {
  await render(<Watchlist />, '/watchlist')
  expect(getResearchContext()).toMatchObject({ page_id: 'research.watchlist' })
})

it('策略页注册 research.screener', async () => {
  await render(<Screener />, '/screener')
  expect(getResearchContext()).toMatchObject({ page_id: 'research.screener' })
})

it('因子页注册 research.factors', async () => {
  await render(<Factors />, '/factors')
  expect(getResearchContext()).toMatchObject({ page_id: 'research.factors' })
})

it('回测页注册 strategy.backtest 并升格 run_backtest', async () => {
  await render(<Backtest />, '/backtest')
  expect(getResearchContext()).toMatchObject({
    page_id: 'strategy.backtest',
    action_ids: ['run_backtest'],
  })
})

it('视觉风格预览补 page_id', async () => {
  await render(<Branding />, '/branding')
  expect(getResearchContext()).toMatchObject({ page_id: 'branding.workspace' })
})

it('系统工具补 page_id', async () => {
  await render(<Dev />, '/dev')
  expect(getResearchContext()).toMatchObject({ page_id: 'dev.workspace' })
})

it('新手引导补 page_id', async () => {
  await render(<Onboarding />, '/onboarding')
  expect(getResearchContext()).toMatchObject({ page_id: 'onboarding.workspace' })
})
