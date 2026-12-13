import { useLocation } from 'react-router-dom'
import type { AssistantContext } from '@/custom/assistant/client'
import { useResearchContext } from '@/lib/researchContext'
import { PageActionsMenu, useAssistantAvailability } from './ui'

/**
 * 页级 AI 入口（覆盖有 page_id、无 ResearchHeader 的缺口页）。
 * 按钮「AI 本页动作 ▾」+ 锚定面板、chips（POST /api/custom/assistant/suggests
 * 按 page_id 实时生成）与门禁脚注全部复用 ui.tsx 的 PageActionsMenu；
 * 本组件只做两件事：
 * 1) 上下文解析 — 本路由已注册的研究上下文优先（含更高 priority 的子页注册，
 *    如回测策略级），否则回落最小 { page_id }，保证 chips 仍按页生成；
 * 2) 模型未配置时渲染同款禁用按钮（与 ResearchHeader 门禁文案一致）。
 */
export function AiPageActions({ pageId }: { pageId: string }) {
  const location = useLocation()
  const live = useResearchContext()
  const assistant = useAssistantAvailability()
  const assistantReady = assistant.data?.configured === true
  const context: AssistantContext = live && live.route === location.pathname ? live : { page_id: pageId }
  if (!assistantReady) {
    return (
      <button
        type="button"
        disabled
        title="配置模型后方可使用页面 AI"
        className="pbcio-button min-h-9 rounded-md border border-[#2563EB] px-3 py-1.5 text-sm font-semibold text-[#2563EB] hover:bg-[#2563EB]/10 disabled:opacity-50"
      >
        AI 本页动作 <span aria-hidden="true">▾</span>
      </button>
    )
  }
  return <PageActionsMenu context={context} ready />
}
