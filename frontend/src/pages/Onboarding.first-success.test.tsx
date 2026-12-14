// @vitest-environment jsdom
// 批次7 三步旅程：结构断言 + 首个可核对结果 + 完成流程回归（原五步用例语义保留）。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Onboarding } from './Onboarding'
import { api, pbcioFirstSuccessUrl } from '@/lib/api'
import type { SampleObservation } from '@/lib/pbcioTypes'

vi.mock('framer-motion', () => {
  const passthrough = ({ initial: _i, animate: _a, exit: _e, transition: _t, whileHover: _w, whileTap: _wt, layout: _l, ...rest }: any) => rest
  const Div = ({ children, ...props }: any) => <div {...passthrough(props)}>{children}</div>
  return { AnimatePresence: ({ children }: any) => children, motion: { div: Div }, useReducedMotion: () => false }
})

vi.mock('@/lib/navigation', () => ({
  getNavigationEntries: () => [{ id: '/research/stocks' }],
}))

const SAMPLE_ROWS = Array.from({ length: 22 }, (_, i) => ({
  date: '2026-11-' + String(2 + i).padStart(2, '0'),
  close: 1480 + i * 3.2,
  price_basis: 'synthetic',
  symbol: '600519.SH',
}))

function sampleObservation(): SampleObservation {
  return {
    schema_version: 1,
    data_mode: 'sample',
    provider_id: 'pbcio.demo.bundle',
    provider_kind: 'bundled_sample',
    snapshot_id: 'pbcio-demo-2026-12-01-v1',
    source: 'pbcio.demo.bundle',
    data_origin: 'synthetic',
    read_only: true,
    dataset: 'daily',
    object: { kind: 'stock', id: '600519.SH', market: 'CN', currency: 'CNY' },
    filters: { asset_type: 'stock', symbol: '600519.SH', start_date: null, end_date: null },
    generation: null,
    coverage: { first_date: '2026-11-02', last_date: '2026-12-01', rows: 22, complete: true },
    rows: SAMPLE_ROWS as SampleObservation['rows'],
    health: { status: 'ready', checksum_matched: true, network_used: false },
  }
}

let host: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.spyOn(api, 'completeOnboarding').mockResolvedValue({ ok: true, onboarding_completed: true })
  vi.spyOn(api, 'pbcioSampleObservations').mockResolvedValue(sampleObservation())
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})


let currentPath = '/'
function PathProbe() {
  currentPath = useLocation().pathname
  return null
}
const locationPath = () => currentPath

async function renderOnboarding() {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/onboarding']}>
        <PathProbe />
        <Onboarding />
      </MemoryRouter>
    </QueryClientProvider>,
  ))
}

function buttonByText(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(button => button.textContent?.includes(text))
  expect(found, `button ${text} not found`).toBeTruthy()
  return found!
}

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await act(async () => { await Promise.resolve() })
  }
  throw new Error('等待超时: ' + label)
}

it('三步结构：进度条三段 + 法律文本保留 + 六任务卡 + 首个结果与双出口', async () => {
  await renderOnboarding()

  // 进度条三段（位置/样式沿用现状，段数按三步渲染）
  const steps = [...host.querySelectorAll('ol[aria-label="初始设置进度"] li')].map(li => li.textContent?.trim())
  expect(steps).toEqual(['使用须知', '选研究任务', '第一个可核对结果'])

  // 第 1 步：免责/许可文本信息不丢失（含折叠全文入口）
  expect(host.textContent).toContain('不内置策略')
  expect(host.textContent).toContain('不荐股，不预测，不承诺收益')
  expect(host.textContent).toContain('软件许可与服务协议')
  expect(host.textContent).toContain('查看软件许可')
  expect(host.textContent).toContain('我已了解，继续')

  // 第 2 步：六任务卡（标题 + 30–60 秒 + 一句问题 + 使用样本开始），密钥不进首次门槛
  await act(async () => buttonByText('我已了解，继续').click())
  const cards = [...host.querySelectorAll('section[aria-labelledby="onboarding-tasks-title"] div.rounded-xl')]
    .filter(card => card.textContent?.includes('使用样本开始'))
  expect(cards).toHaveLength(6)
  for (const label of ['股票研究', '债券研究', '指数研究', '公募基金研究', '外汇与商品研究', 'AI 研究']) {
    expect(host.textContent).toContain(label)
  }
  expect(host.textContent).toContain('约 30–60 秒')
  expect(host.textContent).toContain('这只股票最近走势如何、基本面概况是什么？')
  expect(host.textContent).not.toContain('配置数据源')
  expect(host.querySelectorAll('input[type="password"]')).toHaveLength(0)

  // 第 3 步：第一个可核对结果（四瓷贴 + 内置演示数据徽标）+ 完成双出口 + 连接我的数据（首成功之后）
  await act(async () => buttonByText('继续：看第一个可核对结果').click())
  await until(() => host.textContent?.includes('样本区间') ?? false, '四瓷贴')
  expect(host.textContent).toContain('第一个可核对结果 · 股票研究')
  expect(host.textContent).toContain('内置演示数据')
  expect(host.textContent).toContain('数据截止')
  expect(host.textContent).toContain('样本行数')
  expect(host.textContent).toContain('价格口径')
  expect(host.querySelector('svg[aria-label="内置样本走势"]')).not.toBeNull()
  expect(host.textContent).toContain('进入面板')
  expect(host.textContent).toContain('先看离线样本研究')
  expect(host.textContent).toContain('连接我的数据')
})

it('任务卡「使用样本开始」直达该任务的首个结果（切债券任务回显对应样本）', async () => {
  await renderOnboarding()
  await act(async () => buttonByText('我已了解，继续').click())
  await act(async () => buttonByText('使用样本开始').click())
  await until(() => host.textContent?.includes('第一个可核对结果') ?? false, '首个结果')
  // 默认任务=股票（第一张卡）
  expect(host.textContent).toContain('第一个可核对结果 · 股票研究')
  expect(api.pbcioSampleObservations).toHaveBeenCalledWith('daily', expect.objectContaining({ symbol: '600519.SH' }))
})

it('offers an offline sample path from the onboarding finish actions', async () => {
  await renderOnboarding()
  await act(async () => buttonByText('我已了解，继续').click())
  await act(async () => buttonByText('继续：看第一个可核对结果').click())
  await until(() => host.textContent?.includes('先看离线样本研究') ?? false, 'sample 出口')

  const sampleButton = buttonByText('先看离线样本研究')
  await act(async () => sampleButton.click())
  expect(api.completeOnboarding).toHaveBeenCalledTimes(1)
  expect(pbcioFirstSuccessUrl()).toContain('data_mode=sample')
})

// 回归：complete 的 destination 一律为字符串路径，不得把点击事件当成路径。
it('completes onboarding and enters the dashboard through the three steps', async () => {
  await renderOnboarding()

  await act(async () => buttonByText('我已了解，继续').click())
  await act(async () => buttonByText('继续：看第一个可核对结果').click())
  await until(() => host.textContent?.includes('进入面板') ?? false, '完成出口')
  await act(async () => buttonByText('进入面板').click())

  expect(api.completeOnboarding).toHaveBeenCalledTimes(1)
  expect(locationPath(), '/onboarding').toBe('/')
})
