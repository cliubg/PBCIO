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
  // 整改批次 4：字段口径改用户说法、去 · 装饰，数值真值不变
  expect(text).toContain('已启用计划的总数')
  expect(text).toContain('今日成功完成的作业')
  expect(text).toContain('失败作业可一键重跑')
  expect(text).toContain('运行中和排队中的作业')
  expect(text).not.toContain('·')
  expect(text).not.toContain('status=')
  expect(text).not.toContain('enabled ')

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
  // 整改批次 4：表头去 · 装饰
  expect(node.textContent).toContain('数据源、数据集')
  expect(node.textContent).not.toContain('·')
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

it('整改5 水位表数据集列走 dataset_labels 中文标签，缺词条回退原键，补数链接留原始键', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T02:00:00Z'))
  mocks.sources.mockResolvedValue({
    sources: [{
      ...sourceWith([
        { dataset: 'fund_nav', last_date: '2026-09-01', rows: 50 },
        { dataset: 'top_list', last_date: '2026-12-13', rows: 30 },
      ]),
      dataset_labels: { fund_nav: '基金净值' },
    }],
    routes: {},
    schedules: [],
    generation: 1,
  })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  await mount(<DataStatusPage />)
  await vi.waitFor(() => expect(node.querySelectorAll('[data-element="water-row"]').length).toBe(2))
  const rows = [...node.querySelectorAll('[data-element="water-row"]')]
  // 落后的 fund_nav 置顶：数据集列显示中文标签
  expect(rows[0]!.textContent).toContain('基金净值')
  expect(rows[0]!.textContent).not.toContain('fund_nav')
  // 缺词条回退原键（top_list 不在该源 dataset_labels）
  expect(rows[1]!.textContent).toContain('top_list')
  // 补数链接仍用原始键（功能参数不译）
  const link = rows[0]!.querySelector('a')
  expect(link?.getAttribute('href')).toContain('dataset=fund_nav')
})

it('task-91 API 失败：错误态给原因 + 重试按钮，点重试重新拉取；组件级 retry:false 立即出错', async () => {
  // 故意用默认客户端（retry=3, 首次退避 1s）：若组件未覆盖 retry:false，
  // 错误要 ~3s 后才出现，下面固定 60 轮微秒冲刷内出不来错误就会失败。
  qc = new QueryClient()
  const boom = new Error('503 研究任务执行服务不可用')
  mocks.sources.mockRejectedValue(boom)
  mocks.jobs.mockRejectedValue(boom)
  await mount(<DataStatusPage />)
  // act 内轮询 (vi.waitFor 在 act 外轮询会触发 React act 警告)
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 60 && !check(); i++) await act(async () => { await Promise.resolve() })
  }
  await until(() => node.querySelector('[role="alert"]') !== null)
  const alert = node.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('503 研究任务执行服务不可用')
  const retryBtn = [...alert.querySelectorAll('button')].find(button => button.textContent === '重试')
  expect(retryBtn).toBeTruthy()
  const callsBefore = mocks.sources.mock.calls.length
  await act(async () => { retryBtn!.click() })
  await until(() => mocks.sources.mock.calls.length > callsBefore)
  expect(mocks.sources.mock.calls.length).toBeGreaterThan(callsBefore)
  // 冲刷点重试后的结算, 避免其状态更新落在测试收尾的 act 之外
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve() })
})


it('周期口径：周度/月末按周期放宽容忍；停用计划不再报水位过期', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T02:00:00Z')) // 12-14 10:00 (+08)
  const plans = [
    { id: 'p-weekly', label: '美元兑人民币 H.10 周度更新', enabled: true, interval_minutes: 1440, priority: 1, request: { source: 'fed_h10', dataset: 'series', params: {} } },
    { id: 'p-month', label: '恒生/国企指数月末估值更新', enabled: true, interval_minutes: 1440, priority: 1, request: { source: 'hsi', dataset: 'index_valuation', params: {} } },
    { id: 'p-daily', label: 'WTI 库欣现货日度更新', enabled: true, interval_minutes: 1440, priority: 1, request: { source: 'eia', dataset: 'series', params: {} } },
    { id: 'p-off', label: '恒生指数日度更新（Yahoo）', enabled: false, interval_minutes: 1440, priority: 1, request: { source: 'yahoo', dataset: 'daily', params: {} } },
    { id: 'p-siblis', label: '境外指数估值月末更新（siblis HSI.HK）', enabled: true, interval_minutes: 1440, priority: 1, request: { source: 'siblis', dataset: 'index_valuation', params: {} } },
  ]
  mocks.sources.mockResolvedValue({
    sources: [],
    routes: {},
    schedules: plans,
    plan_coverage: {
      'p-weekly': { scope: 'symbol', last_date: '2026-12-08' }, // 落后 6 天，周度容忍 10 天
      'p-month': { scope: 'source_dataset', last_date: '2026-11-30' }, // 落后 14 天，月末容忍 45 天
      'p-daily': { scope: 'symbol', last_date: '2026-12-08' }, // 落后 6 天，日度阈值 3 天 → 水位过期
      'p-off': { scope: 'symbol', last_date: '2026-12-11' }, // 已停用 → 不报过期
      'p-siblis': { scope: 'symbol', last_date: '2026-09-30' }, // siblis 免费层季末快照：落后 75 天仍在 200 天容忍内
    },
    generation: 1,
  })
  mocks.jobs.mockResolvedValue({ jobs: [job({ id: 'j-other', created_at: '2026-12-14T01:00:00Z' })] })
  await mount(<DataStatusPage />)
  await vi.waitFor(() => expect(node.querySelectorAll('[data-element="status-row"]').length).toBe(5))
  const rowOf = (id: string) => [...node.querySelectorAll('[data-element="status-row"]')].find(row => row.textContent?.includes(id))!
  expect(rowOf('p-weekly').getAttribute('data-state')).toBe('normal')
  expect(rowOf('p-month').getAttribute('data-state')).toBe('normal')
  expect(rowOf('p-daily').getAttribute('data-state')).toBe('stale')
  expect(rowOf('p-daily').textContent).toContain('水位过期')
  expect(rowOf('p-off').getAttribute('data-state')).toBe('disabled')
  expect(rowOf('p-off').textContent).toContain('已停用')
  expect(rowOf('p-off').textContent).not.toContain('水位过期')
  expect(rowOf('p-siblis').getAttribute('data-state')).toBe('normal')
})
