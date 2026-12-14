// @vitest-environment jsdom
// task-69 验收（规格 ux-dm-v3v4-spec.md §5 用例 1/2/6）：
// 1) planGroup 分组纯函数；2) 耗时 formatDuration/jobDuration；
// 6) RunsTable 高亮「刚提交」与 detail 展开、默认窗 0 行隐藏。
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunsTable, formatDuration, jobDuration, planGroup } from './RunsTable'
import type { JobSummary, ScheduleRow } from './shared'

const PLANS: ScheduleRow[] = [{
  id: 'plan-a',
  label: 'A股日线',
  enabled: true,
  interval_minutes: 60,
  priority: 1,
  request: { source: 'tushare', dataset: 'daily', params: {} },
}]

function job(over: Partial<JobSummary>): JobSummary {
  return {
    id: 'job-1',
    status: 'succeeded',
    created_at: new Date(Date.now() - 60 * 60_000).toISOString(),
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

async function mount(element: ReactElement) {
  if (!root) root = createRoot(node)
  const current = root
  await act(async () =>
    current.render(
      <MemoryRouter>
        {element}
      </MemoryRouter>,
    ),
  )
  await act(async () => {})
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  node.innerHTML = ''
})

it('用例1 planGroup：计划命中与手工补数兜底', () => {
  expect(planGroup(job({}), PLANS)).toEqual({
    key: 'plan-a',
    label: 'A股日线',
    sub: 'plan-a（tushare、daily）',
  })
  const manual = planGroup(job({ request: { source: 'eastmoney', dataset: 'fund_nav', params: {} } }), PLANS)
  expect(manual.key).toBe('__manual__')
  expect(manual.label).toBe('手工补数与临时任务')
  expect(manual.sub).toBe('无匹配计划，来自手工补数或临时提交')
})

it('用例2 耗时：秒 / 分秒 / 时分 / 未开始与 running', () => {
  expect(formatDuration(1500)).toBe('1.5s')
  expect(formatDuration(90_000)).toBe('1m30s')
  expect(formatDuration(3_660_000)).toBe('1h1m')
  expect(formatDuration(-5)).toBe('—')
  expect(jobDuration(job({ started_at: null }))).toBe('—')
  expect(jobDuration(job({ started_at: '2026-12-14T01:00:00Z', finished_at: '2026-12-14T01:00:02Z' }))).toBe('2.0s')
  expect(jobDuration(
    job({ started_at: '2026-12-14T01:00:00Z', finished_at: null }),
    Date.parse('2026-12-14T01:01:00Z'),
  )).toBe('1m0s')
})

it('用例6 高亮「刚提交」与 detail 展开，收起回调 onExpand(null)', async () => {
  const onExpand = vi.fn()
  const onRetry = vi.fn()
  const jobs = [job({ id: 'job-fail', status: 'failed', error: '凭证缺失' })]
  const detail = job({ id: 'job-fail', status: 'failed', attempts: 3, error: '凭证缺失', error_category: 'permission' })
  await mount(
    <RunsTable
      jobs={jobs}
      plans={PLANS}
      highlightId="job-fail"
      expandedId="job-fail"
      detail={detail}
      onExpand={onExpand}
      onRetry={onRetry}
      windowHours={24}
    />,
  )
  const row = node.querySelector('[data-job="job-fail"]')
  expect(row?.className).toContain('bg-[#eff6ff]')
  expect(row?.textContent).toContain('刚提交')
  const detailRow = node.querySelector('[data-element="runs-detail"]')
  expect(detailRow?.textContent).toContain('已尝试 3 次')
  expect(detailRow?.textContent).toContain('错误类别 permission')
  expect(detailRow?.textContent).toContain('凭证缺失')
  // 整改批次 2：详情展开不再甩 k=v 字段转储与 · 装饰。
  expect(detailRow?.textContent).not.toContain('attempts=')
  expect(detailRow?.textContent).not.toContain('·')
  const collapse = [...node.querySelectorAll('button')].find(el => el.textContent === '收起')
  expect(collapse).toBeTruthy()
  await act(async () => collapse!.click())
  expect(onExpand).toHaveBeenCalledWith(null)
  // failed 行有「重跑」回调 id
  const retry = [...node.querySelectorAll('button')].find(el => el.textContent === '重跑')
  await act(async () => retry!.click())
  expect(onRetry).toHaveBeenCalledWith('job-fail')
})

it('默认窗 0 行整块隐藏；扩窗 0 行给一句最小提示', async () => {
  await mount(<RunsTable jobs={[]} plans={PLANS} onExpand={vi.fn()} onRetry={vi.fn()} windowHours={24} />)
  expect(node.textContent).toBe('')
  await mount(<RunsTable jobs={[]} plans={PLANS} onExpand={vi.fn()} onRetry={vi.fn()} windowHours={168} />)
  // 整改批次 2：窗口口径按实际 windowHours 报，带下一步。
  expect(node.textContent).toContain('近 7 天没有运行记录')
  expect(node.textContent).toContain('手工补数提交后会出现在这里')
})
