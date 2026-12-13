// @vitest-environment jsdom
// task-69 验收（规格 ux-dm-v3v4-spec.md §5 用例 7）：
// 400 中文错误 role=alert 直显；成功后 invalidate 作业查询并回传任务 id。
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResearchSource } from '@/lib/pbcioTypes'
import { QK } from '@/lib/queryKeys'
import { SyncFormQuick } from './SyncFormQuick'

const mocks = vi.hoisted(() => ({ sync: vi.fn() }))
vi.mock('@/lib/api', () => ({
  api: {
    pbcioSync: mocks.sync,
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

async function pickSource(name: string) {
  await act(async () => {
    const select = node.querySelectorAll('select')[0]!
    select.value = name
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function click(text: string) {
  let target: HTMLButtonElement | undefined
  await vi.waitFor(() => {
    target = [...node.querySelectorAll('button')].find(el => el.textContent?.trim() === text)
    expect(target).toBeTruthy()
  })
  await act(async () => target!.click())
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
})

it('用例7 400 中文 role=alert；成功 invalidate 作业查询并回传任务 id', async () => {
  const onSubmitDone = vi.fn()
  mocks.sync.mockRejectedValueOnce({ message: '请先在数据源中启用该来源' })
  await mount(<SyncFormQuick sources={[SOURCE]} onSubmitDone={onSubmitDone} />)
  await pickSource('tushare')
  await click('提交补数')
  await vi.waitFor(() =>
    expect(node.querySelector('[role="alert"]')?.textContent).toContain('请先在数据源中启用该来源'),
  )
  expect(onSubmitDone).not.toHaveBeenCalled()

  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  mocks.sync.mockResolvedValueOnce({ jobs: [{ id: 'job-1' }, { id: 'job-2' }] })
  await click('提交补数')
  await vi.waitFor(() =>
    expect(node.querySelector('[role="status"]')?.textContent).toContain('已提交 2 个任务'),
  )
  expect(mocks.sync).toHaveBeenLastCalledWith(
    'tushare',
    'daily',
    { start_date: expect.any(String), end_date: expect.any(String) },
    1,
  )
  expect(invalidate).toHaveBeenCalledWith({ queryKey: QK.pbcioJobs })
  expect(onSubmitDone).toHaveBeenCalledWith(['job-1', 'job-2'])
})
