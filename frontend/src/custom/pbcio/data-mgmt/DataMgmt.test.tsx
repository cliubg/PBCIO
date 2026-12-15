// @vitest-environment jsdom
// task-27 数据管理页 v1 验收矩阵（实现规格 ux-dm-impl-spec.md §8.2 八条）：
// 1) config 键值与水位超期徽章；2) 状态徽章三态；3) 空态三段；
// 4) 计划开关全量 PUT（23 条只翻目标项）；5) 同步 400 中文内联直显；
// 6) 作业窗口过滤与 dispatched 文案；7) +08 时间格式；8) 重试仅 failed 行。
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResearchSource } from '@/lib/pbcioTypes'
import { DM, daysBehind, fmtPbcioTime } from './config'
import {
  DataPlansPage,
  DataSourcesPage,
  JobFlow,
  PlanTable,
  QuotaBlock,
  SourceCard,
  StatusBadge,
  SyncFormV2,
  WatermarkRow,
} from './DataMgmt'

const mocks = vi.hoisted(() => ({
  sources: vi.fn(),
  coverage: vi.fn(),
  jobs: vi.fn(),
  job: vi.fn(),
  sync: vi.fn(),
  schedules: vi.fn(),
  retry: vi.fn(),
  testSource: vi.fn(),
  usage: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  api: {
    pbcioSources: mocks.sources,
    pbcioCoverage: mocks.coverage,
    pbcioJobs: mocks.jobs,
    pbcioJob: mocks.job,
    pbcioSync: mocks.sync,
    pbcioSchedules: mocks.schedules,
    pbcioRetry: mocks.retry,
    pbcioTestSource: mocks.testSource,
    pbcioUsage: mocks.usage,
  },
}))

const SOURCE: ResearchSource = {
  name: 'tushare',
  display_name: 'Tushare',
  datasets: ['daily', 'fund_nav'],
  config_fields: [],
  config: {},
  enabled: true,
  configured: true,
}

const JOB_BASE = {
  request: { source: 'tushare', dataset: 'daily', params: {} },
  started_at: null,
  finished_at: null,
  error: null,
  result: null,
  attempts: 1,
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

async function click(text: string) {
  let target: HTMLButtonElement | undefined
  await vi.waitFor(() => {
    target = [...node.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
    expect(target).toBeTruthy()
  })
  await act(async () => target!.click())
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.values(mocks).forEach((fn) => fn.mockReset())
  mocks.usage.mockResolvedValue({ date: '2026-12-13', apiCallsToday: 0, apiQuotaLimit: 100000, sources: {} })
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  qc?.clear()
  node.innerHTML = ''
  vi.useRealTimers()
})

it('config 键值、水位落后天数与超期徽章', async () => {
  expect([DM.refresh_interval_sec, DM.stale_warn_days, DM.quota_warn_pct, DM.jobs_summary_window_h]).toEqual([30, 3, 80, 24])
  expect(daysBehind('2026-09-01', new Date('2026-12-11'))).toBe(101)
  // 只伪造 Date：水位徽章按系统日历日判定，真实定时器不受影响。
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  await mount(<WatermarkRow lastDate="2026-09-01" dateRole="行情交易日" />)
  expect(node.textContent).toContain('落后 101 天')
  expect(node.querySelector('.text-warning')).toBeTruthy()
  await mount(<WatermarkRow lastDate="2026-12-08" />)
  expect(node.textContent).not.toContain('落后')
  expect(node.querySelector('.text-warning')).toBeNull()
})

it('状态徽章三态：成功绿 / 权限失败红 / 未启用灰', async () => {
  await mount(
    <>
      <StatusBadge displayStatus="succeeded" checkedAt="2026-12-12T15:59:04Z" />
      <StatusBadge displayStatus="permission_failed" error="凭证缺失" />
      <StatusBadge displayStatus="not_enabled" />
    </>,
  )
  const badges = [...node.querySelectorAll('span[data-status]')]
  expect(badges).toHaveLength(3)
  expect(badges[0]!.className).toContain('text-bear')
  expect(badges[0]!.textContent).toContain('测试通过 12-12 23:59 (+08)')
  expect(badges[1]!.className).toContain('text-danger')
  expect(badges[1]!.textContent).toContain('权限失败')
  expect(badges[2]!.className).toContain('text-secondary')
  expect(badges[2]!.textContent).toBe('未启用')
})

it('空态三段：无水位隐藏、额度缺字段隐藏、数据源空数组一句提示', async () => {
  await mount(<SourceCard source={SOURCE} pages={[]} onTest={vi.fn()} onSync={vi.fn()} />)
  expect(node.textContent).not.toContain('水位')
  await mount(<QuotaBlock />)
  expect(node.textContent).toBe('')
  mocks.sources.mockResolvedValue({ sources: [], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({ datasets: [], generation: 1 })
  await mount(<DataSourcesPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('数据源未初始化'))
})

it('计划开关全量 PUT：23 条计划只翻目标项', async () => {
  const plans = Array.from({ length: 23 }, (_, index) => ({
    id: `plan-${index + 1}`,
    label: `计划${index + 1}`,
    enabled: true,
    interval_minutes: 60,
    priority: 1,
    request: { source: 'tushare', dataset: 'daily', params: {} },
  }))
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: plans, generation: 1 })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  mocks.schedules.mockResolvedValue({})
  await mount(<DataPlansPage />)
  let toggles: HTMLInputElement[] = []
  await vi.waitFor(() => {
    toggles = [...node.querySelectorAll<HTMLInputElement>('input[type="checkbox"][aria-label^="启用 "]')]
    expect(toggles).toHaveLength(23)
  })
  await act(async () => toggles[6]!.click())
  await vi.waitFor(() => expect(mocks.schedules).toHaveBeenCalledTimes(1))
  const sent = mocks.schedules.mock.calls[0]![0] as typeof plans
  expect(sent).toHaveLength(23)
  expect(sent[6]!.enabled).toBe(false)
  expect(sent.filter((_, index) => index !== 6)).toEqual(plans.filter((_, index) => index !== 6))
})

it('同步 400 中文错误内联直显', async () => {
  mocks.sources.mockResolvedValue({ sources: [], routes: {}, schedules: [], generation: 1 })
  mocks.sync.mockRejectedValue({ message: '请先在数据源中启用该来源' })
  await mount(<SyncFormV2 fixedSource="tushare" sources={[SOURCE]} onDone={vi.fn()} />)
  await click('立即同步')
  await vi.waitFor(() =>
    expect(node.querySelector('[role="alert"]')?.textContent).toContain('请先在数据源中启用该来源'),
  )
})

it('作业窗口过滤：30 小时前不渲染，dispatched 显示终态文案', async () => {
  const jobs = [
    { ...JOB_BASE, id: 'job-old', status: 'succeeded', created_at: new Date(Date.now() - 30 * 3600_000).toISOString() },
    { ...JOB_BASE, id: 'job-fan', status: 'dispatched', created_at: new Date(Date.now() - 60 * 60_000).toISOString() },
  ]
  await mount(<JobFlow jobs={jobs} windowHours={DM.jobs_summary_window_h} onRetry={vi.fn()} onExpand={vi.fn()} />)
  expect(node.textContent).not.toContain('job-old')
  expect(node.textContent).toContain('分批任务已结束')
})

it('+08 时间格式', () => {
  expect(fmtPbcioTime('2026-12-12T15:59:04Z')).toBe('12-12 23:59 (+08)')
})

it('重试按钮仅 failed 行渲染并回调任务 id', async () => {
  const onRetry = vi.fn()
  const jobs = [
    { ...JOB_BASE, id: 'job-succ', status: 'succeeded', created_at: new Date(Date.now() - 60 * 60_000).toISOString() },
    { ...JOB_BASE, id: 'job-fail', status: 'failed', created_at: new Date(Date.now() - 60 * 60_000).toISOString() },
  ]
  await mount(<JobFlow jobs={jobs} windowHours={DM.jobs_summary_window_h} onRetry={onRetry} onExpand={vi.fn()} />)
  const rows = [...node.querySelectorAll('[data-element="job-row"]')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.textContent).not.toContain('失败可重试')
  const retry = [...rows[1]!.querySelectorAll('button')].find((el) => el.textContent === '失败可重试')
  expect(retry).toBeTruthy()
  await act(async () => retry!.click())
  expect(onRetry).toHaveBeenCalledWith('job-fail')
})

it('task-47 额度实数：接 /usage 显示调用/上限，限额缺失时按现行为隐藏', async () => {
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({ datasets: [], generation: 1 })
  mocks.usage.mockResolvedValue({
    date: '2026-12-13',
    apiCallsToday: 1234,
    apiQuotaLimit: 100000,
    sources: { tushare: { calls: 1234, dailyLimit: 100000, perMinuteLimit: 200, remaining: 98766 } },
  })
  await mount(<DataSourcesPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('当日 API 调用 1234 / 100000 次'))
  expect(mocks.usage).toHaveBeenCalledTimes(1)

  // 无有效额度（null）→ 整块隐藏，页面其余部分照常。
  mocks.usage.mockResolvedValue({ date: '2026-12-13', apiCallsToday: 5, apiQuotaLimit: null, sources: {} })
  qc.clear()
  await mount(<DataSourcesPage />)
  await vi.waitFor(() => expect(mocks.sources).toHaveBeenCalled())
  expect(node.textContent).not.toContain('当日 API 调用')
})

// ——— 整改批次 1（数据源页 UX，方案记录 quality-20261214/数据源页整改_批次1.md）———

it('整改 1-④ 落后行带后果短句与去同步动作，未启用时禁用并提示', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  const onSync = vi.fn()
  await mount(<WatermarkRow lastDate="2026-09-01" onSync={onSync} syncDisabled />)
  expect(node.textContent).toContain('落后 101 天，这期间的新数据查不到')
  const blocked = [...node.querySelectorAll('button')].find((el) => el.textContent === '去同步')!
  expect(blocked).toBeTruthy()
  expect(blocked.disabled).toBe(true)
  expect(blocked.title).toBe('启用后可同步')
  await mount(<WatermarkRow lastDate="2026-09-01" onSync={onSync} />)
  const ready = [...node.querySelectorAll('button')].find((el) => el.textContent === '去同步')!
  expect(ready.disabled).toBe(false)
  await act(async () => ready.click())
  expect(onSync).toHaveBeenCalledTimes(1)
})

it('整改 1-④ 去同步按水位数据集定向提交，立即同步提交后出任务链接', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({
    datasets: [
      { dataset: 'daily', source: 'tushare', entities: 1, rows: 10, first_date: '2026-01-01', last_date: '2026-08-01', updated_at: '2026-12-10T01:00:00Z' },
      { dataset: 'fund_nav', source: 'tushare', entities: 1, rows: 5, first_date: '2026-01-01', last_date: '2026-09-01', updated_at: '2026-12-10T01:00:00Z' },
    ],
    generation: 1,
  })
  mocks.sync.mockResolvedValue({ job: { id: 'job-1' } })
  await mount(<DataSourcesPage />)
  await click('去同步')
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledWith('tushare', 'fund_nav', {}, 1))
  await vi.waitFor(() => expect(node.textContent).toContain('已给 Tushare 提交同步任务 1 个'))
  const link = [...node.querySelectorAll('a')].find((el) => el.textContent?.includes('查看进度与回执'))!
  expect(link.getAttribute('href')).toContain('/research/tasks?job=job-1')
  // B-内部字段外露：概览不再展示 generation 计数。
  expect(node.textContent).not.toContain('generation')
})

it('整改 1-③ 未启用卡给先测通再启用引导，未测试卡给测试引导，配置深链到该源', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  const disabled: ResearchSource = { ...SOURCE, enabled: false }
  mocks.sources.mockResolvedValue({ sources: [disabled], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({ datasets: [], generation: 1 })
  await mount(<DataSourcesPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('先测通再启用'))
  const syncButton = [...node.querySelectorAll('button')].find((el) => el.textContent === '同步全部（2 个数据集）')!
  expect(syncButton.disabled).toBe(true)
  expect(syncButton.title).toBe('启用后可同步')
  const config = [...node.querySelectorAll('a')].find((el) => el.textContent === '配置')!
  expect(config.getAttribute('href')).toContain('/settings?tab=data-sources&source=tushare')
  await mount(<SourceCard source={SOURCE} pages={[]} onTest={vi.fn()} onSync={vi.fn()} />)
  expect(node.textContent).toContain('还没测过连接')
})

it('整改 1-② 数据集 chips 走来源中文标签，回退原键', async () => {
  await mount(
    <SourceCard
      source={{ ...SOURCE, dataset_labels: { daily: '历史日线', fund_nav: '基金净值' } }}
      pages={['个股行情']}
      onTest={vi.fn()}
      onSync={vi.fn()}
    />,
  )
  expect(node.textContent).toContain('历史日线')
  expect(node.textContent).toContain('基金净值')
  expect(node.textContent).not.toContain('daily')
})

// ——— 整改批次 2（更新任务页 UX，方案记录 quality-20261214/数据源页整改_批次2.md）———

it('整改2 PlanTable 表底给动作说明，PUT /schedules 口径收进技术细节折叠，全表无 · 装饰', async () => {
  const plans = [{ id: 'plan-1', label: '日线补数', enabled: true, interval_minutes: 60, priority: 1, request: { source: 'tushare', dataset: 'daily', params: {} } }]
  await mount(<PlanTable plans={plans} planCoverage={{}} onToggle={vi.fn()} onRun={vi.fn()} />)
  const main = [...node.querySelectorAll('p')].find((el) => el.textContent?.startsWith('启用开关即时更新计划'))!
  expect(main.textContent).toBe('启用开关即时更新计划，只改这一项，不影响其他计划。')
  const details = node.querySelector('details')!
  expect(details.querySelector('summary')?.textContent).toBe('技术细节')
  expect(details.textContent).toContain('PUT /schedules')
  expect(node.textContent).not.toContain('·')
})

it('整改2 任务页错误态四要素：哪项失败、还能用什么、怎么恢复', async () => {
  mocks.sources.mockRejectedValue(new Error('后端服务没有响应'))
  mocks.jobs.mockResolvedValue({ jobs: [] })
  await mount(<DataPlansPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('更新计划与任务记录没能加载出来'))
  expect(node.textContent).toContain('后端服务没有响应')
  expect(node.textContent).toContain('数据源页仍可测试连接、立即同步和查看水位')
  const retry = [...node.querySelectorAll('button')].find((el) => el.textContent === '重试')!
  expect(retry).toBeTruthy()
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  await act(async () => retry.click())
  await vi.waitFor(() => expect(node.textContent).toContain('手工补数'))
})

it('整改2 任务页操作失败错误态换口吻，重试后页面恢复', async () => {
  const plans = [{ id: 'plan-1', label: '计划1', enabled: true, interval_minutes: 60, priority: 1, request: { source: 'tushare', dataset: 'daily', params: {} } }]
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: plans, generation: 1 })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  mocks.schedules.mockRejectedValue(new Error('保存失败'))
  await mount(<DataPlansPage />)
  let toggle: HTMLInputElement | null = null
  await vi.waitFor(() => {
    toggle = node.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="启用 "]')
    expect(toggle).toBeTruthy()
  })
  await act(async () => toggle!.click())
  await vi.waitFor(() => expect(node.textContent).toContain('刚才的改动没有保存成功'))
  expect(node.textContent).toContain('数据源页仍可测试连接、立即同步和查看水位')
  mocks.schedules.mockResolvedValue({})
  const retry = [...node.querySelectorAll('button')].find((el) => el.textContent === '重试')!
  await act(async () => retry.click())
  await vi.waitFor(() => expect(node.querySelector('input[type="checkbox"]')).toBeTruthy())
})

it('整改2 任务页空态四要素与配置深链', async () => {
  mocks.sources.mockResolvedValue({ sources: [], routes: {}, schedules: [], generation: 1 })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  await mount(<DataPlansPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('数据源未初始化'))
  expect(node.textContent).toContain('更新计划与任务记录都是空的')
  expect(node.textContent).toContain('数据覆盖页')
  const link = [...node.querySelectorAll('a')].find((el) => el.textContent === '打开数据源配置')!
  expect(link.getAttribute('href')).toContain('/settings?tab=data-sources')
})

// ——— 整改批次 4（数据源管理遗留收口，方案记录 quality-20261214/数据源页整改_批次4.md）———

it('整改4 多数据集水位展开：默认只显最新，落后但非最新的折叠态标警示，展开见全部并可收起', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  mocks.sources.mockResolvedValue({
    sources: [{ ...SOURCE, dataset_labels: { daily: '历史日线', fund_nav: '基金净值' } }],
    routes: {},
    schedules: [],
    generation: 1,
  })
  mocks.coverage.mockResolvedValue({
    datasets: [
      { dataset: 'daily', source: 'tushare', entities: 1, rows: 10, first_date: '2026-01-01', last_date: '2026-08-01', updated_at: '2026-12-10T01:00:00Z' },
      { dataset: 'fund_nav', source: 'tushare', entities: 1, rows: 5, first_date: '2026-01-01', last_date: '2026-09-01', updated_at: '2026-12-10T01:00:00Z' },
    ],
    generation: 1,
  })
  await mount(<DataSourcesPage />)
  let toggle: HTMLButtonElement | null = null
  await vi.waitFor(() => {
    toggle = node.querySelector<HTMLButtonElement>('[data-element="watermark-toggle"]')
    expect(toggle).toBeTruthy()
  })
  // 默认只显最新（基金净值 2026-09-01），旧水位日期不显形
  expect(node.textContent).toContain('基金净值水位2026-09-01')
  expect(node.textContent).not.toContain('2026-08-01')
  expect(toggle!.textContent).toBe('查看全部数据集水位（2）')
  expect(toggle!.getAttribute('aria-expanded')).toBe('false')
  // 落后但非最新的数据集在折叠态就给警示
  expect(node.textContent).toContain('1 个落后')
  await act(async () => toggle!.click())
  // 展开见全部数据集水位，落后项带后果短句
  expect(toggle!.getAttribute('aria-expanded')).toBe('true')
  expect(toggle!.textContent).toBe('收起')
  expect(node.textContent).toContain('历史日线')
  expect(node.textContent).toContain('2026-08-01')
  expect(node.textContent).toContain('落后 132 天，这期间的新数据查不到')
  await act(async () => toggle!.click())
  expect(node.textContent).not.toContain('2026-08-01')
})

it('整改4 展开行去同步按各自数据集定向提交，标签走 dataset_labels 同一口径', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  const onSync = vi.fn()
  await mount(
    <SourceCard
      source={{ ...SOURCE, dataset_labels: { daily: '历史日线', fund_nav: '基金净值' } }}
      pages={[]}
      watermark={{ dataset: 'fund_nav', lastDate: '2026-09-01' }}
      watermarks={[
        { dataset: 'fund_nav', lastDate: '2026-09-01' },
        { dataset: 'daily', lastDate: '2026-08-01' },
      ]}
      onTest={vi.fn()}
      onSync={onSync}
    />,
  )
  const toggle = node.querySelector<HTMLButtonElement>('[data-element="watermark-toggle"]')!
  await act(async () => toggle.click())
  // 展开后最新行带数据集标签，各落后行的去同步按各自数据集定向
  expect(node.textContent).toContain('基金净值水位2026-09-01')
  const syncs = [...node.querySelectorAll('button')].filter((el) => el.textContent === '去同步')
  expect(syncs).toHaveLength(2)
  await act(async () => syncs[0]!.click())
  await act(async () => syncs[1]!.click())
  expect(onSync.mock.calls).toEqual([['fund_nav'], ['daily']])
})

it('整改4 PlanTable 请求列走 dataset_labels 中文标签（与数据源卡同口径），缺词条回退原键', async () => {
  const plans = [
    { id: 'plan-1', label: '日线补数', enabled: true, interval_minutes: 60, priority: 1, request: { source: 'tushare', dataset: 'daily', params: {} } },
    { id: 'plan-2', label: '榜单', enabled: true, interval_minutes: 60, priority: 1, request: { source: 'tushare', dataset: 'top_list', params: {} } },
  ]
  await mount(
    <PlanTable
      plans={plans}
      planCoverage={{}}
      sources={[{ ...SOURCE, dataset_labels: { daily: '历史日线', fund_nav: '基金净值' } }]}
      onToggle={vi.fn()}
      onRun={vi.fn()}
    />,
  )
  const rows = [...node.querySelectorAll('[data-element="plan-row"]')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.textContent).toContain('Tushare、历史日线')
  expect(rows[0]!.textContent).not.toContain('daily')
  // dataset_labels 缺词条回退原始键，真值保留（批次 5 已给 top_list=龙虎榜词条，
  // 此例 fixture 不含该词条，钉前端回退路径）
  expect(rows[1]!.textContent).toContain('Tushare、top_list')
})

// ——— 热修2（测试连接反馈 + 任务页加载性能，方案记录 quality-20261214/热修2_测试连接与tasks性能.md）———

it('热修2-a 测试回执字段归一：status/message 映射徽章，旧 display_status 仍优先', async () => {
  await mount(
    <SourceCard
      source={{ ...SOURCE, connection_test: { status: 'succeeded', checked_at: '2026-12-12T15:59:04Z', message: '测试通过，已获取测试数据' } }}
      pages={[]}
      onTest={vi.fn()}
      onSync={vi.fn()}
    />,
  )
  expect(node.textContent).toContain('测试通过 12-12 23:59 (+08)')
  expect(node.textContent).not.toContain('还没测过连接')

  await mount(
    <SourceCard
      source={{ ...SOURCE, connection_test: { status: 'failed', error_category: 'upstream', message: '上游超时' } }}
      pages={[]}
      onTest={vi.fn()}
      onSync={vi.fn()}
    />,
  )
  expect(node.textContent).toContain('上游失败，上游超时')

  await mount(
    <SourceCard
      source={{ ...SOURCE, connection_test: { display_status: 'permission_failed', error: '凭证缺失' } }}
      pages={[]}
      onTest={vi.fn()}
      onSync={vi.fn()}
    />,
  )
  expect(node.textContent).toContain('权限失败，凭证缺失')
})

it('热修2-a 测试连接即时反馈：点击进测试中态，成功绿勾带耗时，失败红字原因可重试', async () => {
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({ datasets: [], generation: 1 })
  let resolveTest: (value: unknown) => void = () => {}
  mocks.testSource.mockImplementation(() => new Promise((resolve) => { resolveTest = resolve }))
  await mount(<DataSourcesPage />)
  await click('测试连接')
  // 点击立即进入 loading 态：按钮转圈文案 + 卡上状态行
  await vi.waitFor(() => {
    expect(node.textContent).toContain('测试中')
    expect(node.textContent).toContain('正在测试连接，马上给结果')
  })
  await act(async () => resolveTest({ status: 'succeeded', message: '测试通过，已获取测试数据', checked_at: '2026-12-15T01:00:00Z' }))
  await vi.waitFor(() => expect(node.textContent).toContain('测试通过，耗时'))
  expect(node.textContent).toContain('测试通过 12-15 09:00 (+08)')
  // 失败：红字原因 + 按钮变「重试测试」，整页不进错误态
  mocks.testSource.mockRejectedValue(new Error('连接超时'))
  await click('测试连接')
  await vi.waitFor(() => expect(node.textContent).toContain('测试失败：连接超时'))
  expect(node.querySelector('[role="alert"]')?.className).toContain('text-danger')
  expect(node.querySelector('[data-element="source-card"]')).toBeTruthy()
  expect(node.textContent).not.toContain('数据源页仍可测试连接')
  // 失败可重试：再点一次能重新发起并给出成功结果
  mocks.testSource.mockResolvedValue({ status: 'succeeded', message: '测试通过，已获取测试数据', checked_at: '2026-12-15T02:00:00Z' })
  await click('重试测试')
  await vi.waitFor(() => expect(node.textContent).toContain('测试通过，耗时'))
})

it('热修2-b 任务页渐进加载：jobs 未返回先出手工补数与计划区，运行历史给骨架，返回后给已加载条数', async () => {
  mocks.sources.mockResolvedValue({
    sources: [SOURCE],
    routes: {},
    schedules: [{ id: 'plan-1', label: '日线补数', enabled: true, interval_minutes: 60, priority: 1, request: { source: 'tushare', dataset: 'daily', params: {} } }],
    generation: 1,
  })
  let resolveJobs: (value: unknown) => void = () => {}
  mocks.jobs.mockImplementation(() => new Promise((resolve) => { resolveJobs = resolve }))
  await mount(<DataPlansPage />)
  // jobs 慢不再拦整页：补数表单与更新计划区先可用
  await vi.waitFor(() => expect(node.textContent).toContain('手工补数'))
  expect(node.textContent).toContain('日线补数')
  expect(node.textContent).toContain('正在读取任务记录')
  expect(node.querySelector('[data-element="runs-skeleton"]')).toBeTruthy()
  resolveJobs({
    jobs: [{ ...JOB_BASE, id: 'job-1', status: 'succeeded', created_at: new Date(Date.now() - 60 * 60_000).toISOString() }],
  })
  await vi.waitFor(() => expect(node.textContent).toContain('已加载 1 条任务记录'))
  expect(node.textContent).toContain('运行历史（1）')
  expect(node.querySelector('[data-element="runs-skeleton"]')).toBeNull()
})

it('热修2-b 任务记录单独失败只影响任务区块，计划与补数仍可用且可重试', async () => {
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  mocks.jobs.mockRejectedValue(new Error('任务接口超时'))
  await mount(<DataPlansPage />)
  await vi.waitFor(() => expect(node.textContent).toContain('任务记录没能加载出来'))
  expect(node.textContent).toContain('任务接口超时')
  expect(node.textContent).toContain('手工补数')
  mocks.jobs.mockResolvedValue({ jobs: [] })
  const retry = [...node.querySelectorAll('button')].find((el) => el.textContent === '重试')!
  expect(retry).toBeTruthy()
  await act(async () => retry.click())
  await vi.waitFor(() => expect(node.textContent).toContain('已加载 0 条任务记录'))
})

// ——— 横切遗留收口（quality-20261214 批次 1/4 遗留 + 热修 3 遗留 3）———

it('横切遗留2 多数据集源「同步全部」逐个提交该源全部已启用数据集并回执任务数，单数据集源文案与行为不变', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  mocks.sources.mockResolvedValue({ sources: [SOURCE], routes: {}, schedules: [], generation: 1 })
  mocks.coverage.mockResolvedValue({
    datasets: [
      { dataset: 'daily', source: 'tushare', entities: 1, rows: 10, first_date: '2026-01-01', last_date: '2026-12-08', updated_at: '2026-12-10T01:00:00Z' },
      { dataset: 'fund_nav', source: 'tushare', entities: 1, rows: 5, first_date: '2026-01-01', last_date: '2026-12-10', updated_at: '2026-12-10T01:00:00Z' },
    ],
    generation: 1,
  })
  mocks.sync.mockImplementation((_source: string, dataset: string) => Promise.resolve({ job: { id: `job-${dataset}` } }))
  await mount(<DataSourcesPage />)
  // 按钮文案如实报数量：两个数据集的源不再叫「立即同步」
  let syncAll: HTMLButtonElement | undefined
  await vi.waitFor(() => {
    syncAll = [...node.querySelectorAll('button')].find((el) => el.textContent === '同步全部（2 个数据集）')
    expect(syncAll).toBeTruthy()
  })
  expect([...node.querySelectorAll('button')].some((el) => el.textContent === '立即同步')).toBe(false)
  await act(async () => syncAll!.click())
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(2))
  expect(mocks.sync.mock.calls.map((call) => call[1]).sort()).toEqual(['daily', 'fund_nav'])
  mocks.sync.mock.calls.forEach((call) => expect(call).toEqual([expect.anything(), expect.anything(), {}, 1]))
  // 沿批次 1 反馈模式：任务总数 + 任务深链
  await vi.waitFor(() => expect(node.textContent).toContain('已给 Tushare 提交同步任务 2 个'))
  const link = [...node.querySelectorAll('a')].find((el) => el.textContent?.includes('查看进度与回执'))!
  expect(link.getAttribute('href')).toContain('/research/tasks?job=job-daily')
  // 单数据集源：文案与行为都保持原样
  qc.clear()
  mocks.sources.mockResolvedValue({ sources: [{ ...SOURCE, datasets: ['daily'] }], routes: {}, schedules: [], generation: 1 })
  mocks.sync.mockClear()
  await mount(<DataSourcesPage />)
  let single: HTMLButtonElement | undefined
  await vi.waitFor(() => {
    single = [...node.querySelectorAll('button')].find((el) => el.textContent === '立即同步')
    expect(single).toBeTruthy()
  })
  await act(async () => single!.click())
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1))
  expect(mocks.sync.mock.calls[0]).toEqual(['tushare', 'daily', {}, 1])
})
