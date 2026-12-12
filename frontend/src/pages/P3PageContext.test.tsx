// @vitest-environment jsdom
// AI P3 — ai-coverage-inventory.md §5 item16: 旧 TSP 13 页 route 级 page_id 注册。
// 断言每页渲染后发布 research context 携带对应 page_id (后端 allowlist 已同步,
// action_ids 本单不下发 → 恒为 [])。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getResearchContext, setResearchContext } from '@/lib/researchContext'
import { Financials } from '@/custom/financials/Page'
import { StockAnalysis } from '@/custom/stock-analysis/Page'
import { EngineResearch } from '@/custom/tivelo/Page'
import { Monitor } from '@/custom/monitor/Page'
import { ReviewPage } from '@/custom/review/Page'
import { Regime } from '@/custom/market-regime/Page'
import { ConceptAnalysis } from '@/custom/concept-analysis/Page'
import { Paper } from '@/custom/paper/Page'
import { Signals } from '@/custom/signals/Page'
import { IndustryAnalysis } from '@/custom/industry-analysis/Page'
import { AbnormalMoves } from '@/custom/abnormal/Page'
import { LimitUpLadder } from '@/custom/limit-ladder/Page'
import { Lots } from '@/custom/lots/Page'

// 扩展注册表在测试中未冻结 → 各读取点统一返回空 (P2PageContext 同款先例)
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
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network disabled in P3PageContext test'))))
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

async function renderPage(element: ReactElement, route: string) {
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

const P3_CASES: { name: string; route: string; element: ReactElement; pageId: string }[] = [
  { name: '财务页注册', route: '/financials', element: <Financials />, pageId: 'tsp.financials' },
  { name: '个股分析页注册', route: '/stock-analysis', element: <StockAnalysis />, pageId: 'tsp.stock_analysis' },
  { name: '引擎研究页注册', route: '/research/engines', element: <EngineResearch />, pageId: 'tsp.research_engines' },
  { name: '监控页注册', route: '/monitor', element: <Monitor />, pageId: 'tsp.monitor' },
  { name: '复盘页注册', route: '/review', element: <ReviewPage />, pageId: 'tsp.review' },
  { name: '市场环境页注册', route: '/regime', element: <Regime />, pageId: 'tsp.regime' },
  { name: '概念板块页注册', route: '/concept-analysis', element: <ConceptAnalysis />, pageId: 'tsp.concept_analysis' },
  { name: '模拟盘页注册', route: '/paper', element: <Paper />, pageId: 'tsp.paper' },
  { name: '信号库页注册', route: '/signals', element: <Signals />, pageId: 'tsp.signals' },
  { name: '行业板块页注册', route: '/industry-analysis', element: <IndustryAnalysis />, pageId: 'tsp.industry_analysis' },
  { name: '异动监控页注册', route: '/abnormal', element: <AbnormalMoves />, pageId: 'tsp.abnormal' },
  { name: '连板梯队页注册', route: '/limit-ladder', element: <LimitUpLadder />, pageId: 'tsp.limit_ladder' },
  { name: '持仓提醒页注册', route: '/lots', element: <Lots />, pageId: 'tsp.lots' },
]

for (const item of P3_CASES) {
  it(item.name + ' ' + item.pageId, async () => {
    await renderPage(item.element, item.route)
    expect(getResearchContext()).toMatchObject({
      page_id: item.pageId,
      action_ids: [],
      route: item.route,
    })
  })
}
