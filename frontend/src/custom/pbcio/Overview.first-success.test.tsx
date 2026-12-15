// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Overview } from './Strategies'
import { api, pbcioFirstSuccessUrl } from '@/lib/api'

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

it('批次2 九段骨架：工作总览段位齐全且按序，页头带数据模式徽标与来源锚点', async () => {
  vi.mocked(api.pbcioCoverage).mockResolvedValue({
    generation: 1,
    datasets: [
      { dataset: 'daily', source: 'tushare', entities: 10, rows: 100, first_date: '2023-01-03', last_date: '2026-12-11', oldest_entity_date: '2023-01-03', updated_at: '2026-12-14T02:00:00Z' },
      { dataset: 'index_daily', source: 'tushare', entities: 5, rows: 50, first_date: '2023-01-03', last_date: '2026-12-10', oldest_entity_date: '2023-01-03', updated_at: '2026-12-14T02:00:00Z' },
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

  // 段 1 页面头：数据模式徽标 + AI 单按钮 + 来源与口径锚点。
  const header = host.querySelector('header')!
  expect(header.textContent).toContain('已发布数据')
  expect(header.textContent).toContain('AI 分析与动作')
  expect(header.querySelector('a[href="#page-sources"]')).not.toBeNull()

  // 段位齐全且按序（段 2 对象栏 → 段 3 结论 → 段 4 主证据 → 段 5 辅助 → 段 9 下一步 → 段 6/7 页底折叠）。
  const order = positions([
    '[role="tablist"]',
    '[aria-label="当前结论"]',
    '[aria-label="最近任务成败占比"]',
    '[aria-label="待处理事项"]',
    '[aria-label="资产研究"]',
    '[aria-label="六套量化策略"]',
    '[aria-label="下一步"]',
    '[aria-label="解释与限制"]',
    '[aria-label="来源与口径"]',
  ])
  expect(order).toEqual([...order].sort((left, right) => left - right))

  // 段 3 结论：一句话主结论 + 指标 + 截止日状态标签。
  const conclusion = host.querySelector('[aria-label="当前结论"]')!
  expect(conclusion.textContent).toContain('已发布数据 2 个数据集可用，覆盖截至 2026-12-11；最近 2 项任务有 1 项失败或部分完成。')
  expect(conclusion.textContent).toContain('截至 2026-12-11')
  expect(conclusion.textContent).toContain('数据集')
  expect(conclusion.textContent).toContain('待处理任务')

  // 段 4 主证据：占比条悬停显数。
  const bar = host.querySelector('[aria-label="最近任务成败占比"] .flex[title]')!
  expect(bar.getAttribute('title')).toBe('完成 1 项，失败或部分 1 项')

  // 段 9 下一步（前置待处理卡 + 页底链接行）。
  const todo = host.querySelector('[aria-label="待处理事项"]')!
  expect(todo.textContent).toContain('1 项失败或部分完成')
  expect(todo.querySelector('a[href="/research/tasks"]')).not.toBeNull()
  expect(host.querySelector('[aria-label="下一步"] a[href="/research/strategies"]')).not.toBeNull()

  // 段 7 来源与口径折叠：锚点目标在位，展开见最后成功日。
  const sources = host.querySelector<HTMLDetailsElement>('#page-sources')!
  expect(sources).not.toBeNull()
  sources.open = true
  expect(sources.textContent).toContain('覆盖最后成功日 2026-12-11')
})

it('批次2 空态红线：无失败不渲染待处理、策略 0 行不渲染折叠、结论全空整段隐藏', async () => {
  await mountOverview()
  expect(host.querySelector('[aria-label="当前结论"]')).toBeNull()
  expect(host.querySelector('[aria-label="最近任务成败占比"]')).toBeNull()
  expect(host.querySelector('[aria-label="待处理事项"]')).toBeNull()
  expect(host.querySelector('[aria-label="六套量化策略"]')).toBeNull()
  // 页底折叠区两个 Tab 常驻，页头锚点可达；首任务入口不受影响。
  expect(host.querySelector('[aria-label="解释与限制"]')).not.toBeNull()
  expect(host.querySelector('#page-sources')).not.toBeNull()
  expect(host.querySelector('a[aria-label="打开离线样本研究"]')).not.toBeNull()
})

it('批次2 error 四要素：覆盖接口失败给哪项失败、还能用什么、最后成功与恢复动作', async () => {
  vi.mocked(api.pbcioCoverage).mockRejectedValue(new Error('503 覆盖服务不可用'))
  await mountOverview()
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull())
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('数据覆盖状态读取失败：503 覆盖服务不可用')
  expect(alert.textContent).toContain('还能用：首任务入口与资产研究入口照常可用')
  expect(alert.textContent).toContain('最后成功：')
  expect(alert.textContent).toContain('恢复：')
  const retry = Array.from(alert.querySelectorAll('button')).find(button => button.textContent === '重试')!
  expect(retry).toBeTruthy()
})
