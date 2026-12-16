// @vitest-environment jsdom
// task-89: /monitor 触发记录空态 = 真状态(按已配置规则数与当前筛选口径派生),
// 批A 占位串「暂无触发记录」不得再出现 (task80 走查 ⑥ 判 FAIL 的唯一命中)。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Monitor } from '@/custom/monitor/Page'

// 扩展注册表在测试中未冻结 → 各读取点统一返回空 (P3PageContext 同款先例)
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

const BANNED = '暂无触发记录'

let host: HTMLDivElement
let root: Root
let client: QueryClient

function json(data: unknown) {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** 定向打桩: 告警/规则两接口按用例返回, 其余请求照 P3 先例一律失败 */
function stubFetch(rules: unknown[]) {
  vi.stubGlobal('fetch', vi.fn((input: unknown) => {
    const url = String(input)
    if (url.includes('/api/monitor-rules') && !url.includes('/options') && !url.includes('/seed')) {
      return Promise.resolve(json({ rules }))
    }
    if (url.includes('/api/alerts') && !url.includes('/seed')) {
      return Promise.resolve(json({ alerts: [], total: 0 }))
    }
    return Promise.reject(new Error(`network disabled in test: ${url}`))
  }))
}

/**
 * 等目标文本出现 — vi.waitFor 按真实时钟轮询 (默认断言重试, 超时带最后一次断言错误)。
 * 不能用固定轮数的 act 微冲刷: React Query 结算通知走 setTimeout(0), 再经 React
 * 渲染落 DOM, 慢环境 (CI 满载) 下轮数会先于通知送达耗尽 — 2026-12-14 main 与
 * 2026-12-16 PR114 两次 CI 复现都烧满 60 轮仍停在骨架屏 (14-17ms 内跑完全部轮次)。
 * 断言语义不变: 必须出现的目标子串, 失败时仍带实际文本。
 */
async function waitForText(sub: string) {
  await vi.waitFor(() => expect(host.textContent).toContain(sub), { timeout: 4000, interval: 25 })
}

async function renderMonitor() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/monitor']}>
          <Monitor />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
}

/** 规则 mock 最小字段: scope='all' 走 displayName 分支; conditions 必填 (卡片第二行无条件访问) */
function rules(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `r${i + 1}`,
    name: i === 0 ? '价格监控 · 演示' : '市场监控 · 演示',
    type: i === 0 ? 'price' : 'market',
    enabled: true,
    scope: 'all',
    conditions: [],
  }))
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // jsdom 未实现 window.scrollTo (CI 日志相邻报错来源), 打桩消噪 (StockPreview 同款先例)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('EventSource', NoopEventSource)
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false },
  }))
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
})

it('空规则: 真状态「还没有配置监控规则」+ 行动指引, 不出现批A 占位串', async () => {
  stubFetch([])
  await renderMonitor()
  await waitForText('还没有配置监控规则。')
  expect(host.textContent).toContain('在右侧「监控规则」点 + 新建一条')
  expect(host.textContent).not.toContain(BANNED)
})

it('已有规则: 显示已配置条数 + 近 7 天真实口径', async () => {
  stubFetch(rules(2))
  await renderMonitor()
  await waitForText('已配置 2 条监控规则,近 7 天还没有命中记录。')
  expect(host.textContent).not.toContain(BANNED)
})

it('切筛选: 空态口径跟随当前筛选 (价格/涨跌)', async () => {
  stubFetch(rules(2))
  await renderMonitor()
  await waitForText('已配置 2 条监控规则,近 7 天还没有命中记录。')
  // 点击前等筛选按钮挂上 — vi.waitFor 只在回调抛错时重试, 找不到必须 throw 才会继续等
  const tab = await vi.waitFor(() => {
    const btn = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '价格/涨跌')
    if (!btn) throw new Error('filter tab 未挂载')
    return btn
  }, { timeout: 4000, interval: 25 })
  await act(async () => { tab.click() })
  await waitForText('已配置 2 条监控规则,近 7 天「价格/涨跌」筛选下还没有命中记录。')
  expect(host.textContent).not.toContain(BANNED)
})
