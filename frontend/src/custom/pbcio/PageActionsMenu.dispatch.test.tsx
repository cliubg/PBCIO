// @vitest-environment jsdom
// 热修1 回归(2026-12-15): 「AI 分析与动作」菜单项点击必须真正发起请求(mock fetch 断言被调用),
// 走真实 assistant store 链路(补上下文 → 开抽屉 → POST /api/custom/assistant/chat);
// 生成中置灰给可见反馈, 不再静默吞点击。附 clampChatHistory 发出前硬上限。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { AssistantContext, QuickSuggest } from '@/custom/assistant/client'
import { clampChatHistory, type ChatHistoryMessage } from '@/custom/assistant/client'
import { PageActionsMenu } from './ui'

const mocks = vi.hoisted(() => ({ fetchSuggests: vi.fn(), fetch: vi.fn() }))

vi.mock('@/custom/assistant/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/custom/assistant/client')>()),
  fetchAssistantSuggests: (context?: AssistantContext) => mocks.fetchSuggests(context) as Promise<QuickSuggest[]>,
}))

const CONTEXT: AssistantContext = {
  page: '指数研究',
  page_id: 'asset.index.detail',
  symbol: '000300.SH',
}

const CHIPS: QuickSuggest[] = [
  { id: 'index-current', label: '解释当前指数', prompt: 'P1', group: '当前页面' },
]

function ndjsonResponse(lines: string[]) {
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const line of lines) controller.enqueue(encoder.encode(line + '\n'))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })
}

/** 挂起中的 /chat 响应(测「生成中」态), 测试末尾放行。 */
let pendingChat: { promise: Promise<Response>; release: (r: Response) => void } | null = null

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  pendingChat = null
  mocks.fetchSuggests.mockReset()
  mocks.fetch.mockReset()
  mocks.fetchSuggests.mockResolvedValue(CHIPS)
  mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/custom/assistant/chat')) {
      if (pendingChat) return pendingChat.promise
      return ndjsonResponse(['{"type":"done"}'])
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', mocks.fetch)
})

afterEach(async () => {
  if (pendingChat) {
    pendingChat.release(ndjsonResponse(['{"type":"done"}']))
    pendingChat = null
  }
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function renderMenu() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <PageActionsMenu context={CONTEXT} ready />
      </QueryClientProvider>
    </MemoryRouter>,
  ))
}

async function openPanel() {
  const button = host.querySelector<HTMLButtonElement>('button[aria-haspopup]')
  await act(async () => button?.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function menuItem(label: string): HTMLButtonElement {
  const target = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(button => button.textContent?.includes(label))
  if (!target) throw new Error(`菜单项未渲染: ${label}`)
  return target
}

function chatBodies(): { messages: ChatHistoryMessage[] }[] {
  return mocks.fetch.mock.calls
    .filter(([input]) => String(input).includes('/api/custom/assistant/chat'))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { messages: ChatHistoryMessage[] })
}

it('点选固定分析项真正发起请求: 补上下文、开抽屉、prompt 进 POST /chat', async () => {
  const { getAssistantSnapshot } = await import('@/custom/assistant/store')
  await renderMenu()
  await openPanel()
  await act(async () => menuItem('分析当前内容').click())
  await act(async () => { await vi.waitFor(() => expect(chatBodies().length).toBe(1)) })
  const body = chatBodies()[0]
  expect(body.messages.some(m => m.content.includes('请基于当前页面选中的对象、期间、币种和已发布真实数据做研究分析'))).toBe(true)
  // W9: 固定分析 prompt 的三段结构与数字引用约束必须原样进请求体
  const sent = body.messages.find(m => m.content.includes('请基于当前页面选中的对象'))?.content ?? ''
  expect(sent).toContain('按固定三段输出')
  expect(sent).toContain('三、限制与数据边界')
  expect(sent).toContain('每个数字必须来自页面已有数据')
  expect(getAssistantSnapshot().open).toBe(true)
  // 抽屉消息已落会话(用户可见, 不是「点了没反应」)
  const active = getAssistantSnapshot().sessions.find(s => s.id === getAssistantSnapshot().activeId)
  expect(active?.messages.some(m => m.role === 'user')).toBe(true)
  // 面板随点选关闭
  expect(host.querySelector('[role="dialog"]')).toBeNull()
})

it('点选本页动作 chip 同样走原链路发起请求', async () => {
  await renderMenu()
  await openPanel()
  await act(async () => menuItem('解释当前指数').click())
  await act(async () => { await vi.waitFor(() => expect(chatBodies().length).toBe(1)) })
  expect(chatBodies()[0].messages.some(m => m.content === 'P1')).toBe(true)
})

it('生成中菜单项置灰并说明原因, 不静默吞点击; 发送完成后恢复', async () => {
  const { sendMessage, getAssistantSnapshot } = await import('@/custom/assistant/store')
  let release!: (r: Response) => void
  const promise = new Promise<Response>(resolve => { release = resolve })
  pendingChat = { promise, release }
  await act(async () => { sendMessage('先发起一轮生成') })
  expect(getAssistantSnapshot().sending).toBe(true)
  await renderMenu()
  await openPanel()
  const fixed = menuItem('分析当前内容')
  expect(fixed.disabled).toBe(true)
  expect(fixed.title).toBe('生成中，完成后可再次发起')
  await act(async () => fixed.click())
  expect(chatBodies().length).toBe(1) // 置灰点击不追加请求
  // 放行挂起请求, 发送完成后菜单项恢复可点
  release(ndjsonResponse(['{"type":"done"}']))
  pendingChat = null
  await act(async () => { await vi.waitFor(() => expect(getAssistantSnapshot().sending).toBe(false)) })
})

it('clampChatHistory 发出前硬上限: 条数/正文/思考超限截断并标注', () => {
  const long: ChatHistoryMessage = { role: 'user', content: '问' }
  const bloated: ChatHistoryMessage = {
    role: 'assistant',
    content: '答'.repeat(21000),
    reasoning_content: '思'.repeat(30000),
    reasoning_context: 'profile',
  }
  const clamped = clampChatHistory([long, bloated])
  expect(clamped).toHaveLength(2)
  expect(clamped[1].content.length).toBeLessThanOrEqual(20010)
  expect(clamped[1].content.endsWith('…[已截断]')).toBe(true)
  expect(clamped[1].reasoning_content!.length).toBeLessThanOrEqual(8000)
  expect(clamped[1].reasoning_content!.startsWith('…[思考已截断]')).toBe(true)
  expect(clamped[1].reasoning_context).toBe('profile')
  const many = Array.from({ length: 250 }, (_, i) => ({ role: 'user' as const, content: `m${i}` }))
  expect(clampChatHistory(many)).toHaveLength(200)
  expect(clampChatHistory(many).at(-1)!.content).toBe('m249')
})
