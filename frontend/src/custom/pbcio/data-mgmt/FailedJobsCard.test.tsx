// @vitest-environment jsdom
// task-69 验收（规格 ux-dm-v3v4-spec.md §5 用例 5）：0 失败整块隐藏；
// 2 行渲染（窗口外与非失败态不计）且回调任务 id。
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FailedJobsCard } from './FailedJobsCard'
import type { JobSummary } from './shared'

function failedJob(id: string, hoursAgo = 1): JobSummary {
  return {
    id,
    status: 'failed',
    created_at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(),
    request: { source: 'tushare', dataset: 'daily', params: {} },
    started_at: null,
    finished_at: null,
    error: '凭证缺失',
    result: null,
    attempts: 2,
    error_category: 'permission',
  }
}

const node = document.createElement('div')
document.body.appendChild(node)
let root: Root | undefined

async function mount(element: ReactElement) {
  if (!root) root = createRoot(node)
  const current = root
  await act(async () => current.render(element))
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

it('用例5 0 失败 → null；2 行渲染且回调任务 id', async () => {
  const onRetry = vi.fn()
  const onDetail = vi.fn()
  await mount(<FailedJobsCard jobs={[]} onRetry={onRetry} onDetail={onDetail} />)
  expect(node.textContent).toBe('')

  const jobs: JobSummary[] = [
    failedJob('job-a'),
    failedJob('job-b'),
    failedJob('job-old', 30), // 窗口（24h）外不计
    { ...failedJob('job-succ'), status: 'succeeded' }, // 非失败态不计
  ]
  await mount(<FailedJobsCard jobs={jobs} onRetry={onRetry} onDetail={onDetail} />)
  const rows = [...node.querySelectorAll('[data-element="failed-row"]')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.textContent).toContain('job-a')
  expect(rows[0]!.textContent).toContain('凭证缺失')
  // 整改批次 2：错误摘要与请求列换逗号/顿号，整行无 · 装饰。
  expect(rows[0]!.textContent).toContain('permission，凭证缺失')
  expect(rows[0]!.textContent).toContain('tushare、daily')
  expect(rows[0]!.textContent).not.toContain('·')
  const retry = [...rows[0]!.querySelectorAll('button')].find(el => el.textContent === '一键重跑')
  expect(retry).toBeTruthy()
  await act(async () => retry!.click())
  expect(onRetry).toHaveBeenCalledWith('job-a')
  const detail = [...rows[0]!.querySelectorAll('button')].find(el => el.textContent === '详情')
  await act(async () => detail!.click())
  expect(onDetail).toHaveBeenCalledWith('job-a')
})
