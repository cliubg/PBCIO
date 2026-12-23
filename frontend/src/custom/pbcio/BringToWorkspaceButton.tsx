import { useLocation, useNavigate } from 'react-router-dom'
import type { AssistantContext } from '@/custom/assistant/client'

function compassContext(context: AssistantContext, pathname: string): boolean {
  return context.page_id === 'overview.home' || context.page_id === 'overview.compass' || pathname === '/'
}

export function workspaceUrlFromContext(context: AssistantContext, pathname: string, search: string): string {
  const live = new URLSearchParams(search)
  const params = new URLSearchParams()
  const page = context.page || pathname
  params.set('from_page', page)
  if (context.page_id) params.set('from_page_id', context.page_id)
  if (context.symbol) params.set('from_symbol', context.symbol)
  const snap = live.get('snap') || (typeof context.filters?.snap === 'string' ? context.filters.snap : '')
  if (snap) params.set('snap', snap)
  if (context.start_date) params.set('from_date', context.start_date)
  if (context.end_date) params.set('to_date', context.end_date)
  if (compassContext(context, pathname)) {
    params.set('goal', '对比两期分组变化，找出高胜率高赔率资产，并解释主要驱动。')
  } else {
    params.set('goal', `基于${page}当前页面发起研究任务。`)
  }
  return '/ai-workspace?' + params.toString()
}

export function BringToWorkspaceButton({ context }: { context: AssistantContext }) {
  const location = useLocation()
  const navigate = useNavigate()
  if (location.pathname === '/ai-workspace') return null
  return (
    <button
      type="button"
      className="pbcio-button pb-bring-workspace min-h-9 rounded-md px-3 py-1.5 text-sm font-semibold"
      title="把当前页面上下文带入 AI 工作区"
      onClick={() => navigate(workspaceUrlFromContext(context, location.pathname, location.search))}
    >
      带入 AI 工作区
    </button>
  )
}
