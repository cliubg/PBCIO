import { useLocation } from 'react-router-dom'
import type { AssistantContext } from '@/custom/assistant/client'
import { useResearchContext } from '@/lib/researchContext'
import { PageActionsMenu, useAssistantAvailability } from './ui'
import { BringToWorkspaceButton } from './BringToWorkspaceButton'

/**
 * 页级 AI 入口（覆盖有 page_id、无 ResearchHeader 的缺口页）。
 * 顶栏单按钮「AI 分析与动作」+ 锚定面板（固定分析项 + 本页 chips）、
 * 门禁按钮全部复用 ui.tsx 的 PageActionsMenu（批次 9 双按钮合并后全站同一入口）；
 * 本组件只做上下文解析——本路由已注册的研究上下文优先（含更高 priority 的子页注册，
 * 如回测策略级），否则回落最小 { page_id }，保证 chips 仍按页生成。
 */
export function AiPageActions({ pageId }: { pageId: string }) {
  const location = useLocation()
  const live = useResearchContext()
  const assistant = useAssistantAvailability()
  const assistantReady = assistant.data?.configured === true
  const context: AssistantContext = live && live.route === location.pathname ? live : { page_id: pageId }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <BringToWorkspaceButton context={context} />
      <PageActionsMenu context={context} ready={assistantReady} />
    </div>
  )
}
