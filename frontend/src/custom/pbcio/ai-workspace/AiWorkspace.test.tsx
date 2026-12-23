// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompassCompare, CompassScore, ResearchTask } from './api'
import { toolLabel } from './AssistantPanel'

const api = vi.hoisted(() => ({
  fetchTasks: vi.fn(),
  fetchCompassSnapshots: vi.fn(),
  fetchCompassCompare: vi.fn(),
  createTask: vi.fn(),
  updateTask: vi.fn(),
  appendTaskDecision: vi.fn(),
}))

vi.mock('./api', () => api)
vi.mock('@/custom/assistant/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/custom/assistant/client')>()),
  fetchAssistantStatus: async () => ({ configured: false, provider: 'test', model: 'test-model', supports_tools: true }),
  assistantChatStream: async function* () { /* 测试界面不发起真实流式请求 */ },
  decideAssistantAction: async () => ({ ok: true, call_id: 'c1', decision: 'approved' as const, duplicate: false }),
}))

import { AiWorkspace } from '../AiWorkspace'

function score(name: string, quad: CompassScore['quad'], win: number, odds: number, dims: Partial<CompassScore> = {}): CompassScore {
  return {
    name, display_name: name === '核心美债' ? '美债' : name, 胜率: win, 赔率: odds, quad,
    quad_name: ({ M1: '高胜率高赔率', M2: '高胜率低赔率', M3: '低胜率高赔率', M4: '低胜率低赔率' } as const)[quad],
    quad_action: '', 动量: 0.5, 基本面: 0, 流动性: 0.5, 反转: 0.5, 便宜: 0.5, ...dims,
  }
}

const COMPARE: CompassCompare = {
  from_date: '2025-12-31', to_date: '2026-12-18', method_id: 'asset_compass', method_version: 'asset_compass_v2_median', data_cutoff: '2026-12-18',
  changed_groups: [],
  assets: [
    { name: '中债综合', display_name: '中债综合', from: score('中债综合', 'M3', 0.20, 0.82, { 动量: 0.02, 流动性: 0.86, 便宜: 0.18 }), to: score('中债综合', 'M1', 0.40, 0.77, { 动量: 0.37, 流动性: 0.05, 便宜: 0.00 }), win_change: 0.2, odds_change: -0.05, quad_changed: true },
    { name: '核心美债', display_name: '美债', from: score('核心美债', 'M4', 0.37, 0.15, { 动量: 0.46, 流动性: 0.02, 反转: 0.09, 便宜: 0.68 }), to: score('核心美债', 'M1', 0.24, 0.73, { 动量: 0.26, 流动性: 0.39, 反转: 0.71, 便宜: 0.97 }), win_change: -0.13, odds_change: 0.58, quad_changed: true },
    { name: '沪深300', display_name: '沪深300', from: score('沪深300', 'M1', 0.73, 0.30, { 动量: 0.85, 反转: 0.29, 便宜: 0.39 }), to: score('沪深300', 'M4', 0.11, 0.21, { 动量: 0.06, 反转: 0.17, 便宜: 0.54 }), win_change: -0.62, odds_change: -0.09, quad_changed: true },
    { name: '恒生指数', display_name: '恒生指数', from: score('恒生指数', 'M4', 0.45, 0.15), to: score('恒生指数', 'M4', 0.09, 0.18), win_change: -0.36, odds_change: 0.03, quad_changed: false },
  ],
}
const TASK: ResearchTask = {
  id: 'task-1', title: '资产罗盘跨期对比', goal: '比较两期变化', method: 'asset_compass', method_version: 'asset_compass_v2_median',
  params: { from_date: '2025-12-31', to_date: '2026-12-18' }, data_cutoff: '2026-12-18', status: 'active', decisions: [],
}
const SNAPSHOTS = { dates: ['2025-12-31', '2026-12-18'], latest: '2026-12-18', method_id: 'asset_compass', method_version: 'asset_compass_v2_median', data_cutoff: '2026-12-18' }

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  api.fetchTasks.mockReset().mockResolvedValue({ tasks: [TASK] })
  api.fetchCompassSnapshots.mockReset().mockResolvedValue(SNAPSHOTS)
  api.fetchCompassCompare.mockReset().mockResolvedValue(COMPARE)
  api.createTask.mockReset()
  api.updateTask.mockReset().mockResolvedValue({ task: TASK, ok: true })
  api.appendTaskDecision.mockReset().mockResolvedValue({ task: { ...TASK, status: 'saved', decisions: [{ note: '保存' }] }, ok: true })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function flush(times = 4) {
  for (let i = 0; i < times; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function render(path = '/ai-workspace') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}><AiWorkspace /></QueryClientProvider>
      </MemoryRouter>,
    )
  })
  await flush()
}

describe('AI 工作台页面', () => {
  it('渲染任务列表、结论、图表、证据表和操作按钮', async () => {
    await render()
    const text = host.textContent ?? ''
    expect(text).toContain('AI 工作台')
    expect(text).toContain('资产罗盘跨期对比')
    expect(text).toContain('高胜率高赔率组从 沪深300 切换到 中债综合、美债')
    expect(text).toContain('两期位置变化')
    expect(text).toContain('两期分组变化')
    expect(text).toContain('主要驱动')
    expect(host.querySelector('svg[aria-label="两期胜率与赔率位置变化图"]')).not.toBeNull()
    const link = [...host.querySelectorAll('a')].find(item => item.textContent?.includes('打开资产罗盘页'))
    expect(link?.getAttribute('href')).toBe('/?tab=compass&snap=2026-12-18')
    expect(host.querySelector('select[aria-label="对比起始日期"]')).not.toBeNull()
  })

  it('保存确认取消不写，确认后写决策并更新任务状态', async () => {
    await render()
    const saveButton = [...host.querySelectorAll('button')].find(item => item.textContent === '保存为研究任务')!
    await act(async () => { saveButton.click() })
    expect(host.querySelector('[role="dialog"][aria-label="保存确认"]')).not.toBeNull()
    const cancel = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === '取消')!
    await act(async () => { cancel.click() })
    expect(api.appendTaskDecision).not.toHaveBeenCalled()
    await act(async () => { saveButton.click() })
    const confirm = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === '确认保存')!
    await act(async () => { confirm.click() })
    await flush()
    expect(api.appendTaskDecision).toHaveBeenCalledTimes(1)
    const [taskId, payload] = api.appendTaskDecision.mock.calls[0]
    expect(taskId).toBe('task-1')
    expect(payload.conclusion).toContain('高胜率高赔率组从 沪深300 切换到 中债综合、美债')
    expect(host.textContent).toContain('已保存到研究任务，并记入决策日志。')
  })

  it('新建任务对话框提交日期和目标并调用创建接口', async () => {
    api.createTask.mockResolvedValue({ task: { ...TASK, id: 'task-2', params: { from_date: '2025-12-31', to_date: '2026-12-18' } }, ok: true })
    await render()
    const newButton = [...host.querySelectorAll('button')].find(item => item.textContent === '新建研究任务')!
    await act(async () => { newButton.click() })
    expect(host.querySelector('[role="dialog"][aria-label="新建研究任务"]')).not.toBeNull()
    const submit = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === '开始分析')!
    await act(async () => { submit.click() })
    await flush()
    expect(api.createTask).toHaveBeenCalledTimes(1)
    expect(api.createTask.mock.calls[0][0].method).toBe('asset_compass')
    expect(api.createTask.mock.calls[0][0].params).toEqual({ from_date: '2025-12-31', to_date: '2026-12-18' })
  })

  it('带入页面上下文时自动打开新建任务并带入研究目标', async () => {
    await render('/ai-workspace?from_page=%E8%B5%84%E4%BA%A7%E7%BD%97%E7%9B%98&from_page_id=overview.home&snap=2026-12-18&goal=%E5%AF%B9%E6%AF%94%E4%B8%A4%E6%9C%9F')
    const dialog = host.querySelector('[role="dialog"][aria-label="新建研究任务"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('资产罗盘')
    expect((host.querySelector('textarea[aria-label="研究目标"]') as HTMLTextAreaElement).value).toBe('对比两期')
  })

  it('工具标签把内部名称翻成中文', () => {
    expect(toolLabel('compass_compare_snapshots')).toBe('比较两期快照')
    expect(toolLabel('compass_explain_asset', { asset: '中债综合' })).toBe('解释资产 中债综合')
    expect(toolLabel('compass_get_snapshot', { date: '2026-12-18' })).toBe('查询快照 2026-12-18')
  })
})

describe('AI 工作台异常状态', () => {
  it('比较接口失败时显示错误和重试按钮，不展示旧结论', async () => {
    api.fetchCompassCompare.mockRejectedValue(new Error('未找到快照日期 2024-01-01'))
    await render()
    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('资产罗盘数据读取失败')
    expect(alert?.textContent).toContain('未找到快照日期 2024-01-01')
    expect(host.textContent).not.toContain('两期分组变化')
    expect([...host.querySelectorAll('button')].some(button => button.textContent === '重试')).toBe(true)
  })
})
