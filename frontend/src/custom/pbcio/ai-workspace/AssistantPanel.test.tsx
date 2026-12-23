// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompassCompare, ResearchTask } from './api'
import type { PanelMessage } from './AssistantPanel'

const mocks = vi.hoisted(() => ({ stream: vi.fn(), decide: vi.fn() }))
vi.mock('@/custom/assistant/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/custom/assistant/client')>()),
  fetchAssistantStatus: async () => ({ configured: true, provider: 'test', model: 'deepseek-flash', supports_tools: true }),
  assistantChatStream: (...args: unknown[]) => mocks.stream(...args),
  decideAssistantAction: (...args: unknown[]) => mocks.decide(...args),
}))

import { AssistantPanel } from './AssistantPanel'

const TASK: ResearchTask = { id: 'task-1', title: '资产罗盘跨期对比', params: { from_date: '2025-12-31', to_date: '2026-12-18' } }
const COMPARE = {
  from_date: '2025-12-31', to_date: '2026-12-18', method_id: 'asset_compass', method_version: 'v2',
  changed_groups: [], data_cutoff: '2026-12-18',
  assets: [
    { name: '中债综合', display_name: '中债综合', from: { quad: 'M3', quad_name: '低胜率高赔率' }, to: { quad: 'M1', quad_name: '高胜率高赔率' }, win_change: 0.2, odds_change: -0.05, quad_changed: true },
    { name: '核心美债', display_name: '美债', from: { quad: 'M4', quad_name: '低胜率低赔率' }, to: { quad: 'M1', quad_name: '高胜率高赔率' }, win_change: -0.13, odds_change: 0.58, quad_changed: true },
  ],
} as unknown as CompassCompare

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  mocks.stream.mockReset(); mocks.decide.mockReset().mockResolvedValue({ ok: true, call_id: 'c1', decision: 'denied', duplicate: false })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

function flush() {
  return act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function Harness() {
  const [messages, setMessages] = useState<PanelMessage[]>([])
  return <AssistantPanel task={TASK} compare={COMPARE} range={{ from: '2025-12-31', to: '2026-12-18' }} messages={messages} setMessages={setMessages} />
}

async function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>)
  })
  await flush()
}

describe('AI 协作面板', () => {
  it('流式展示工具标签和正文，并把页面上下文传给助手', async () => {
    mocks.stream.mockImplementation(async function* () {
      yield { type: 'tool_call', call_id: 'c1', name: 'compass_compare_snapshots', args: {} }
      yield { type: 'tool_call', call_id: 'c2', name: 'research_data', args: {} }
      yield { type: 'tool_call', call_id: 'c3', name: 'research_data', args: {} }
      yield { type: 'tool_result', call_id: 'c1', name: 'compass_compare_snapshots', ok: true, summary: '已比较', elapsed_ms: 12 }
      yield { type: 'tool_result', call_id: 'c2', name: 'research_data', ok: true, summary: '已读取', elapsed_ms: 12 }
      yield { type: 'tool_result', call_id: 'c3', name: 'research_data', ok: true, summary: '已读取', elapsed_ms: 12 }
      yield { type: 'delta', content: '## 结论\n**两期对比已完成。**\n- 市场环境有所变化' }
      yield { type: 'done' }
    })
    await renderPanel()
    expect(host.textContent).toContain('中债综合为什么升级，市场发生了什么')
    const follow = [...host.querySelectorAll('button')].find(button => button.textContent === '中债综合为什么升级，市场发生了什么')!
    await act(async () => { follow.click() })
    await flush()
    expect(host.textContent).toContain('比较两期快照')
    expect(host.textContent).toContain('读取研究数据 2 次')
    expect(host.textContent).not.toContain('research_data')
    expect(host.querySelector('h2')?.textContent).toContain('结论')
    expect(host.querySelector('strong')?.textContent).toBe('两期对比已完成。')
    expect(host.textContent).toContain('市场环境有所变化')
    expect(host.textContent).not.toContain('## 结论')
    const body = mocks.stream.mock.calls[0][0] as { context: Record<string, unknown> }
    expect(body.context.page_id).toBe('ai.workspace')
    expect(body.context.action_ids).toEqual(['compass_save_decision'])
  })

  it('动作确认卡展示风险说明，取消调用决策端点且不执行', async () => {
    mocks.stream.mockImplementation(async function* () {
      yield { type: 'tool_call', call_id: 'c2', name: 'compass_save_decision', args: {} }
      yield { type: 'action_confirm', call_id: 'c2', name: 'compass_save_decision', label: '保存资产罗盘研究结论', risk: '将把本次结论写入研究任务', expires_in: 120 }
      yield { type: 'done' }
    })
    await renderPanel()
    const follow = [...host.querySelectorAll('button')].find(button => button.textContent === '中债综合为什么升级，市场发生了什么')!
    await act(async () => { follow.click() })
    await flush()
    expect(host.textContent).toContain('保存资产罗盘研究结论，需要你的确认')
    expect(host.textContent).toContain('将把本次结论写入研究任务')
    const cancel = [...host.querySelectorAll('button')].find(button => button.textContent === '取消')!
    await act(async () => { cancel.click() })
    await flush()
    expect(mocks.decide).toHaveBeenCalledWith('c2', false)
  })
})
