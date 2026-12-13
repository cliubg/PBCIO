// @vitest-environment jsdom
// task-69 验收（规格 ux-dm-v3v4-spec.md §5 用例 3/4）：
// 3) 今日结果按 +08 归属（昨日不计、跨日边界计入）与 0 job 全 0 + 最小空态；
// 4) 水位落后置顶加橙左缘、无 last_date 行不渲染。
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResearchCoverage, ResearchJob, ResearchSource } from '@/lib/pbcioTypes'
import { DataStatusPage, jobDay08, today08 } from './DataStatus'

const mocks = vi.hoisted(() => ({
  sources: vi.fn(),
  jobs: vi.fn(),
  retry: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  api: {
    pbcioSources: mocks.sources,
    pbcioJobs: mocks.jobs,
    pbcioRetry: mocks.retry,
  },
}))

const PLAN = {
  id: 'plan-a',
  label: 'A股日线',
  enabled: true,
  interval_minutes: 60,
  priority: 1,
  request: { source: 'tushare', dataset: 'daily', params: {} },
}

function sourceWith(coverage: Partial<ResearchCoverage>[]): ResearchSource {
  return {
    name: 'tushare',
    display_name: 'Tushare',
    datasets: ['daily', 'fund_nav'],
    config_fields: [],
    config: {},
    enabled: true,
    configured: true,
    coverage: coverage.map(item => ({
      dataset: 'daily',
      source: 'tushare',
      entities: 1,
      rows: 100,
      first_date: '2026-01-01',
      last_date: '2026-12-13',
      oldest_entity_date: '2026-01-01',
      updated_at: '2026-12-13T16:00:00Z',
      ...item,
    })) as ResearchCoverage[],
  }
}

function job(over: Partial<ResearchJob>): ResearchJob {
  return {
    id: 'job-1',
    status: 'succeeded',
    created_at: '2026-12-14T01:00:00Z',
    request: { source: 'tushare', dataset: 'daily', params: {} },
    started_at: null,
    finished_at: null,
    error: null,
    result: null,
    attempts: 1,
    ...over,
  }
}

const node = document.createElement('div')
document.body.appendChild(node)
let root: Root | undefined
let qc: QueryClient

async function mount(element: ReactElement) {
  if (!root) root = createRoot(node)
  const current = root
  await act(async () =>
    current.render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>{element}</QueryClientProvider>
      </MemoryRouter>,
    ),
  )
  await act(async () => {})
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.values(mocks).forEach(fn => fn.mockReset())
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  qc?.clear()
  node.innerHTML = ''
  vi.useRealTimers()
})

it('用例3 今日结果按 +08 归属；0 job 全 0 + 暂无运行记录', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T02:00:00Z')) // 12-14 10:00 (+08)
  // 跨日边界：15:59:59Z=12-13 23:59:59(+08) 昨日；16:00:00Z=12-14 00:00(+08) 今日
  expect(jobDay08('2026-12-13T15:59:59Z')).toBe('2026-12-13')
  expect(jobDay08('2026-12-13T16:00:00Z')).toBe('2026-12-14')
  expect(jobDay08('not-a-date')).toBeNull()
  expect(today08()).toBe('2026-12-14')

  mocks.sources.mockResolvedValue({ sources: [sourceWith([])], routes: {}, schedules: [PLAN], generation: 1 })
  mocks.jobs.mockResolvedValue({
    jobs: [
      job({ id: 'j-today', status: 'succeeded', created_at: '2026-12-14T01:00:00Z' }),
      job({ id: 'j-yesterday', status: 'succeeded', created_at: '2026-12-13T15:59:59Z' }),
      job({ id: 'j-boundary', status: 'failed', created_at: '2026-12-13T16:00:00Z' }),
    ],
  })
  await mount(<DataStatusPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('今日执行'))
  const text = node.textContent ?? ''
  expect(text).toContain('今日应跑1个计划')
  expect(text).toContain('已完成1/ 1') // j-yesterday 不计入今日
  expect(text).toContain('失败1个') // j-boundary（+08 今日 00:00）计入
  expect(text).toContain('1 / 1') // 计划行今日结果（1 成功 / enabled 1）
  expect(node.querySelector('[data-element="status-row"][data-state="failed"]')).toBeTruthy()

  // 0 job：统计全 0 + 最小空态，计划表不渲染
  mocks.sources.mockResolvedValue({ sources: [], routes: {}, schedules: [], generation: 1 })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  qc.clear()
  await mount(<DataStatusPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('暂无运行记录'))
  const zero = node.textContent ?? ''
  expect(zero).toContain('0个计划')
  expect(zero).toContain('0/ 0')
  expect(zero).toContain('失败0个')
  expect(zero).toContain('运行中0个')
  expect(node.querySelector('[data-element="status-row"]')).toBeNull()
})

it('用例4 水位落后置顶加橙左缘；无 last_date 行不渲染', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T02:00:00Z'))
  mocks.sources.mockResolvedValue({
    sources: [sourceWith([
      { dataset: 'daily', last_date: '2026-12-13', rows: 100 },
      { dataset: 'fund_nav', last_date: '2026-09-01', rows: 50 },
      { dataset: 'index_valuation', last_date: null, rows: 10 },
    ])],
    routes: {},
    schedules: [],
    generation: 1,
  })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  await mount(<DataStatusPage />)
  await vi.waitFor(() => expect(node.querySelectorAll('[data-element="water-row"]').length).toBe(2))
  const rows = [...node.querySelectorAll('[data-element="water-row"]')]
  // 落后 104 天（>3）置顶加橙左缘
  expect(rows[0]!.textContent).toContain('fund_nav')
  expect(rows[0]!.textContent).toContain('104 天')
  expect(rows[0]!.textContent).toContain('落后')
  expect(rows[0]!.querySelector('td')!.className).toContain('shadow-[inset_2.5px_0_0_#F79009]')
  expect(rows[1]!.textContent).toContain('daily')
  expect(rows[1]!.textContent).toContain('正常')
  // 无 last_date 整行不渲染
  expect(node.textContent).not.toContain('index_valuation')
})
