// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { AssistantContext, QuickSuggest } from '@/custom/assistant/client'
import { PageActionsMenu, chipIntentTag } from './ui'

const mocks = vi.hoisted(() => ({ fetchSuggests: vi.fn(), openAssistant: vi.fn(), sendMessage: vi.fn() }))

vi.mock('@/custom/assistant/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/custom/assistant/client')>()),
  fetchAssistantSuggests: (context?: AssistantContext) => mocks.fetchSuggests(context) as Promise<QuickSuggest[]>,
}))

vi.mock('@/custom/assistant/store', async importOriginal => ({
  ...(await importOriginal<typeof import('@/custom/assistant/store')>()),
  openAssistant: mocks.openAssistant,
  sendMessage: mocks.sendMessage,
}))

const CONTEXT: AssistantContext = {
  page: '指数研究',
  page_id: 'asset.index.detail',
  symbol: '000300.SH',
  start_date: '2025-12-11',
  end_date: '2026-12-11',
}

const CHIPS: QuickSuggest[] = [
  { id: 'index-current', label: '解释当前指数', prompt: 'P1', group: '当前页面' },
  { id: 'index-compare', label: '比较当前指数', prompt: 'P2', group: '当前页面' },
  { id: 'index-coverage', label: '检查指数数据覆盖', prompt: 'P3', group: '当前页面' },
  { id: 'action-research_retry_job', label: '准备重试失败任务', prompt: 'P4', group: '下一步', action_id: 'research_retry_job', intent_kind: 'action', available: true },
]

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  mocks.fetchSuggests.mockReset()
  mocks.openAssistant.mockReset()
  mocks.sendMessage.mockReset()
  mocks.fetchSuggests.mockResolvedValue(CHIPS)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function renderMenu(ready = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <PageActionsMenu context={CONTEXT} ready={ready} />
      </QueryClientProvider>
    </MemoryRouter>,
  ))
}

function openButton(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button[aria-haspopup]')
  if (!button) throw new Error('入口按钮未渲染')
  return button
}

it('chipIntentTag 按 intent_kind 与 id/group 给出色标', () => {
  expect(chipIntentTag({ id: 'a', label: 'l', prompt: 'p', intent_kind: 'action', action_id: 'x' })).toEqual({ text: '动作', action: true })
  expect(chipIntentTag({ id: 'a', label: 'l', prompt: 'p', intent_kind: 'guide' }).text).toBe('指南')
  expect(chipIntentTag({ id: 'index-compare', label: 'l', prompt: 'p' }).text).toBe('对比')
  expect(chipIntentTag({ id: 'index-coverage', label: 'l', prompt: 'p' }).text).toBe('数据')
  expect(chipIntentTag({ id: 'source-check', label: 'l', prompt: 'p', group: '数据与来源' }).text).toBe('数据')
  expect(chipIntentTag({ id: 'page-guide', label: 'l', prompt: 'p' }).text).toBe('指南')
  expect(chipIntentTag({ id: 'index-current', label: 'l', prompt: 'p' }).text).toBe('分析')
})

async function openPanel() {
  await act(async () => openButton().click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

it('未配置模型时只渲染禁用入口，可及文案写清分析与动作', async () => {
  await renderMenu(false)
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  const button = host.querySelector<HTMLButtonElement>('button')
  expect(button?.disabled).toBe(true)
  expect(button?.textContent).toContain('AI 分析与动作')
  expect(button?.getAttribute('aria-label')).toBe('分析本页内容或执行本页动作')
  expect(button?.title).toBe('配置模型后方可使用页面 AI')
  expect(mocks.fetchSuggests).not.toHaveBeenCalled()
})

it('合并入口按钮 title 与 aria-label 写清「分析本页内容或执行本页动作」', async () => {
  await renderMenu()
  const button = openButton()
  expect(button.textContent).toContain('AI 分析与动作')
  expect(button.getAttribute('aria-label')).toBe('分析本页内容或执行本页动作')
  expect(button.title).toBe('分析本页内容或执行本页动作')
  expect(button.getAttribute('aria-haspopup')).toBe('true')
  expect(button.getAttribute('aria-expanded')).toBe('false')
})

it('展开面板显示头行、计数、上下文行、chips 与来源脚注', async () => {
  await renderMenu()
  await openPanel()
  const dialog = host.querySelector('[role="dialog"]')
  expect(dialog).not.toBeNull()
  const text = dialog?.textContent || ''
  expect(text).toContain('AI 本页可做')
  expect(text).toContain('3 建议 + 1 动作')
  expect(text).toContain('page_id=asset.index.detail')
  expect(text).toContain('symbol=000300.SH')
  expect(text).toContain('区间 2025-12-11 至 2026-12-11')
  expect(text).toContain('建议按本页上下文实时生成')
  expect(text).toContain('解释当前指数')
  expect(text).toContain('比较当前指数')
  expect(text).toContain('检查指数数据覆盖')
  expect(text).toContain('准备重试失败任务')
  expect(text).toContain('PAGE_ACTION_ALLOWLIST')
  expect(mocks.fetchSuggests).toHaveBeenCalledTimes(1)
  const chips = Array.from(host.querySelectorAll<HTMLElement>('[role="dialog"] button'))
  const actionChip = chips.find(chip => chip.textContent?.includes('准备重试失败任务'))
  expect(actionChip?.querySelector('span')?.className).toContain('#FFF4ED')
  expect(actionChip?.querySelector('span')?.className).toContain('#C2410C')
  const normalChip = chips.find(chip => chip.textContent?.includes('解释当前指数'))
  expect(normalChip?.querySelector('span')?.className).toContain('#EEF2FF')
})

it('整改4 标题与上下文行去装饰，内部字段收进技术细节折叠', async () => {
  await renderMenu()
  await openPanel()
  const dialog = host.querySelector('[role="dialog"]')!
  // 标题与上下文行只留中文短语：无 ·/｜ 装饰、无 k=v 内部字段
  expect(dialog.querySelector('b')?.textContent).toBe('AI 本页可做')
  const ctxLine = [...dialog.querySelectorAll('div')].find(el => el.textContent?.endsWith('建议按本页上下文实时生成'))!
  expect(ctxLine?.textContent).toBe('指数研究，标的 000300.SH，区间 2025-12-11 至 2026-12-11。建议按本页上下文实时生成')
  expect(ctxLine?.textContent).not.toContain('page_id=')
  expect(ctxLine?.textContent).not.toContain('symbol=')
  // 内部字段真值收在技术细节折叠，不丢口径
  const tech = host.querySelector('[aria-label="技术细节"]')!
  expect(tech.textContent).toContain('page_id=asset.index.detail')
  expect(tech.textContent).toContain('symbol=000300.SH')
  expect(tech.textContent).toContain('start_date=2025-12-11')
  // 全面板无 ｜ 与 · 装饰（chips 生成逻辑不受影响）
  expect(dialog.textContent).not.toContain('｜')
  expect(dialog.textContent).not.toContain('·')
  expect(mocks.fetchSuggests).toHaveBeenCalledTimes(1)
})

it('页脚主句无装饰符号与接口路径，技术细节折叠保留真值', async () => {
  await renderMenu()
  await openPanel()
  const tech = host.querySelector('[aria-label="技术细节"]')
  expect(tech).not.toBeNull()
  const footer = tech!.parentElement
  expect(footer?.textContent).toContain('⌘K 打开助手。建议按本页内容生成，最多 6 条；动作执行前会先确认。')
  expect(footer?.textContent).toContain('POST /api/custom/assistant/suggests')
  expect(footer?.textContent).toContain('PAGE_ACTION_ALLOWLIST')
  // 页脚主句与折叠文案均不含 ｜ 与 · 装饰（面板上下文行不属页脚，不在本断言范围）。
  expect(footer?.textContent).not.toContain('｜')
  expect(footer?.textContent).not.toContain('·')
})

it('点选 chip 关闭面板并把 prompt 交给抽屉', async () => {
  await renderMenu()
  await openPanel()
  const chips = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
  const target = chips.find(chip => chip.textContent?.includes('解释当前指数'))
  expect(target).toBeDefined()
  await act(async () => target?.click())
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(mocks.sendMessage).toHaveBeenCalledWith('P1')
  expect(mocks.openAssistant).toHaveBeenCalledTimes(1)
})

it('接口返回 0 条时面板仍给固定分析项，不渲染本页动作 chips', async () => {
  mocks.fetchSuggests.mockResolvedValue([])
  await renderMenu()
  await openPanel()
  const dialog = host.querySelector('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(openButton().textContent).toContain('AI 分析与动作')
  expect(dialog?.textContent).toContain('分析当前内容')
  expect(dialog?.textContent).not.toContain('解释当前指数')
  expect(dialog?.textContent).not.toContain('建议 +')
})

it('分组呈现：固定分析项与本页动作菜单项都保留', async () => {
  await renderMenu()
  await openPanel()
  const dialog = host.querySelector('[role="dialog"]')!
  const captions = [...dialog.querySelectorAll('div')]
    .filter(el => el.textContent === '分析当前内容' || el.textContent === '本页动作')
    .map(el => el.textContent)
  expect(captions).toEqual(['分析当前内容', '本页动作'])
  const labels = [...dialog.querySelectorAll<HTMLButtonElement>('button')].map(button => button.textContent)
  expect(labels.some(text => text?.includes('分析当前内容'))).toBe(true)
  expect(labels.some(text => text?.includes('解释当前指数'))).toBe(true)
  expect(labels.some(text => text?.includes('比较当前指数'))).toBe(true)
  expect(labels.some(text => text?.includes('检查指数数据覆盖'))).toBe(true)
  expect(labels.some(text => text?.includes('准备重试失败任务'))).toBe(true)
})

it('点选固定分析项按 W9 三段结构 prompt 发送（结论 / 依据 / 限制与数据边界 + 数字只引用页面已有数据）', async () => {
  await renderMenu()
  await openPanel()
  const fixed = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(button => button.textContent?.includes('分析当前内容'))
  expect(fixed).toBeDefined()
  await act(async () => fixed?.click())
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(mocks.sendMessage).toHaveBeenCalledWith('请基于当前页面选中的对象、期间、币种和已发布真实数据做研究分析，按固定三段输出：一、结论：先给判断；二、依据：逐条引用页面已有数据的字段与数值，标明实际日期与来源，说明数据缺口；三、限制与数据边界：写明口径、截止日与不能推出的结论。每个数字必须来自页面已有数据，不许编造页面上没有的数字，不许引用内部字段（数据版本号、文件路径）；页面没有的数字直接写「页面未提供」。')
  // 三段骨架与数字引用约束的结构性钉子（改 prompt 时两处断言一起更新）
  const sent = String(mocks.sendMessage.mock.calls[0]?.[0] ?? '')
  expect(sent).toContain('按固定三段输出')
  expect(sent).toContain('一、结论')
  expect(sent).toContain('二、依据')
  expect(sent).toContain('三、限制与数据边界')
  expect(sent).toContain('每个数字必须来自页面已有数据')
  expect(sent).toContain('不许编造')
  expect(mocks.openAssistant).toHaveBeenCalledTimes(1)
})

it('动作 chip 按 available 过滤，建议 chip 不可用时置灰', async () => {
  mocks.fetchSuggests.mockResolvedValue([
    { id: 'index-current', label: '解释当前指数', prompt: 'P1', group: '当前页面', available: false },
    { id: 'action-research_retry_job', label: '准备重试失败任务', prompt: 'P4', group: '下一步', action_id: 'research_retry_job', intent_kind: 'action', available: false },
  ])
  await renderMenu()
  await openPanel()
  const text = host.querySelector('[role="dialog"]')?.textContent || ''
  expect(text).toContain('1 建议 + 0 动作')
  expect(text).not.toContain('准备重试失败任务')
  const suggestion = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find(chip => chip.textContent?.includes('解释当前指数'))
  expect(suggestion?.disabled).toBe(true)
})

it('Esc 关闭面板', async () => {
  await renderMenu()
  await openPanel()
  expect(host.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(host.querySelector('[role="dialog"]')).toBeNull()
})
