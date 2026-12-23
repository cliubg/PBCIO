import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  assistantChatStream,
  decideAssistantAction,
  type AssistantContext,
  type ChatHistoryMessage,
} from '@/custom/assistant/client'
import { MarkdownRenderer } from '@/components/financials/MarkdownRenderer'
import { useAssistantAvailability } from '../ui'
import type { CompassCompare, ResearchTask } from './api'
import { buildInsight, buildSuggestions } from './model'

export interface PanelTool {
  callId: string
  name: string
  label: string
  status: 'running' | 'ok' | 'error' | 'awaiting' | 'denied'
}

export interface PanelMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  tools?: PanelTool[]
  ts: number
}

const TOOL_LABELS: Record<string, string> = {
  compass_list_snapshots: '查询快照列表',
  compass_get_snapshot: '查询快照',
  compass_compare_snapshots: '比较两期快照',
  compass_explain_asset: '解释资产',
  compass_task_create: '创建研究任务',
  compass_task_get: '读取研究任务',
  compass_task_update: '更新研究任务',
  compass_save_decision: '保存研究结论',
  get_market_overview: '查询市场总览',
  get_indices: '查询指数行情',
  get_sector_rotation: '查询板块轮动',
  get_regime: '查询市场环境',
  get_abnormal: '查询异动监控',
  research_catalog: '检索研究目录',
  research_data: '读取研究数据',
  research_analysis: '研究计算',
  research_status: '查询数据状态',
  get_stock_daily: '查询个股日线',
  get_stock_quote: '查询个股行情',
  get_stock_analysis: '个股关键价位分析',
  get_financials: '查询财务报表',
}

export function toolLabel(name: string, args: Record<string, unknown> = {}): string {
  const base = TOOL_LABELS[name] ?? name
  if (name === 'compass_get_snapshot' && typeof args.date === 'string' && args.date) return `${base} ${args.date}`
  if (name === 'compass_explain_asset' && typeof args.asset === 'string' && args.asset) return `${base} ${args.asset}`
  return base
}

function groupedTools(tools: PanelTool[]): Array<{ key: string; label: string; count: number; status: PanelTool['status'] }> {
  const groups = new Map<string, { key: string; label: string; count: number; status: PanelTool['status'] }>()
  const rank: Record<PanelTool['status'], number> = { error: 5, denied: 4, awaiting: 3, running: 2, ok: 1 }
  for (const tool of tools) {
    const key = tool.label || tool.name
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, { key, label: tool.label, count: 1, status: tool.status })
    } else {
      existing.count += 1
      if (rank[tool.status] > rank[existing.status]) existing.status = tool.status
    }
  }
  return [...groups.values()]
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

export function AssistantPanel({
  task,
  compare,
  range,
  messages,
  setMessages,
  focusSignal,
  onTaskRefresh,
}: {
  task: ResearchTask | null
  compare?: CompassCompare
  range: { from: string; to: string }
  messages: PanelMessage[]
  setMessages: Dispatch<SetStateAction<PanelMessage[]>>
  focusSignal?: number
  onTaskRefresh?: () => void
}) {
  const assistant = useAssistantAvailability()
  const ready = assistant.data?.configured === true
  const modelLabel = assistant.isLoading ? '检查中' : ready ? (assistant.data?.model || '已配置') : '未配置'
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<{
    callId: string
    name: string
    label: string
    risk: string
    busy?: boolean
    error?: string
    resolved?: string
  } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const taskId = task?.id ?? ''

  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
    setPendingConfirm(null)
    setStreamError(null)
    setInput('')
  }, [taskId])

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus()
  }, [focusSignal])

  useEffect(() => () => { abortRef.current?.abort() }, [])

  const patchTool = (assistantId: string, callId: string, patch: Partial<PanelTool>) => {
    setMessages(prev => prev.map(message => message.id === assistantId
      ? { ...message, tools: (message.tools ?? []).map(tool => tool.callId === callId ? { ...tool, ...patch } : tool) }
      : message))
  }

  const ensureTool = (assistantId: string, callId: string, name: string, label: string, status: PanelTool['status']) => {
    setMessages(prev => prev.map(message => {
      if (message.id !== assistantId) return message
      const tools = message.tools ?? []
      if (tools.some(tool => tool.callId === callId)) {
        return { ...message, tools: tools.map(tool => tool.callId === callId ? { ...tool, name, label, status } : tool) }
      }
      return { ...message, tools: [...tools, { callId, name, label, status }] }
    }))
  }

  const send = async (textRaw: string) => {
    const text = textRaw.trim()
    if (!text || sending || !task) return
    if (!ready) {
      setStreamError('请先在设置里配置 AI 模型，再使用 AI 协作。')
      return
    }
    setInput('')
    setStreamError(null)
    const userId = uid()
    const assistantId = uid()
    const userMessage: PanelMessage = { id: userId, role: 'user', content: text, ts: Date.now() }
    const history: ChatHistoryMessage[] = [...messages, userMessage]
      .filter(message => message.content.trim().length > 0)
      .map(message => ({ role: message.role, content: message.content }))
    setMessages(prev => [...prev, userMessage, { id: assistantId, role: 'assistant', content: '', tools: [], ts: Date.now() }])
    setSending(true)
    const controller = new AbortController()
    abortRef.current = controller
    const context: AssistantContext = {
      page: 'AI 工作台',
      page_id: 'ai.workspace',
      action_ids: ['compass_save_decision'],
      domain: 'AI 工作台',
      dataset: 'research_tasks',
      start_date: range.from,
      end_date: range.to,
      filters: {
        task_id: task.id,
        ...(range.from ? { from_date: range.from } : {}),
        ...(range.to ? { to_date: range.to } : {}),
      },
    }
    try {
      for await (const event of assistantChatStream({ messages: history, context }, controller.signal)) {
        if (event.type === 'tool_call') {
          ensureTool(assistantId, event.call_id, event.name, toolLabel(event.name, event.args), 'running')
        } else if (event.type === 'tool_result') {
          patchTool(assistantId, event.call_id, { status: event.ok ? 'ok' : 'error' })
          setPendingConfirm(prev => prev?.callId === event.call_id ? null : prev)
          if (event.name === 'compass_save_decision' && event.ok) onTaskRefresh?.()
        } else if (event.type === 'action_confirm') {
          ensureTool(assistantId, event.call_id, event.name, toolLabel(event.name), 'awaiting')
          setPendingConfirm({ callId: event.call_id, name: event.name, label: event.label, risk: event.risk })
        } else if (event.type === 'delta') {
          setMessages(prev => prev.map(message => message.id === assistantId
            ? { ...message, content: message.content + event.content }
            : message))
        } else if (event.type === 'error') {
          setStreamError(event.message || 'AI 请求失败')
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStreamError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setSending(false)
    }
  }

  const decide = async (approve: boolean) => {
    if (!pendingConfirm || pendingConfirm.busy) return
    const callId = pendingConfirm.callId
    setPendingConfirm(prev => prev ? { ...prev, busy: true, error: undefined } : prev)
    try {
      const result = await decideAssistantAction(callId, approve)
      setPendingConfirm(prev => prev?.callId === callId
        ? { ...prev, busy: false, resolved: result.decision === 'approved' ? '已确认' : '已取消' }
        : prev)
    } catch (error) {
      setPendingConfirm(prev => prev?.callId === callId
        ? { ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }
        : prev)
    }
  }

  const suggestions = compare ? buildSuggestions(compare, buildInsight(compare)) : []
  return (
    <aside className="pb-aw-assistant" aria-label="AI 协作">
      <div className="pb-aw-ai-head">
        <b>AI 协作</b>
        <small className={ready ? 'is-ready' : ''}><i className="pb-aw-dot" />{modelLabel}</small>
      </div>
      <div className="pb-aw-ai-body" aria-live="polite">
        {messages.length === 0 && (
          <div className="pb-aw-ai-welcome">
            <b>围绕当前任务继续问</b>
            <p>可以直接问两期变化、单个资产原因，或让 AI 把结论保存到当前研究任务。</p>
          </div>
        )}
        {messages.map(message => message.role === 'user' ? (
          <div key={message.id} className="pb-aw-msg umsg">{message.content}</div>
        ) : (
          <div key={message.id} className="pb-aw-msg amsg">
            {message.tools && message.tools.length > 0 && (
              <div className="pb-aw-tools">
                {groupedTools(message.tools).map(tool => (
                  <span key={tool.key} className={`pb-aw-tool is-${tool.status}`}>{tool.label}{tool.count > 1 ? ` ${tool.count} 次` : ''}</span>
                ))}
              </div>
            )}
            {message.content && <div className="pb-aw-msg-text"><MarkdownRenderer content={message.content} compact /></div>}
            {!message.content && sending && <div className="pb-aw-msg-pending">正在处理…</div>}
          </div>
        ))}
        {pendingConfirm && (
          <div className="pb-aw-inline-confirm" role="alert">
            <b>{pendingConfirm.label}，需要你的确认</b>
            <p>{pendingConfirm.risk}</p>
            {pendingConfirm.error && <p className="pb-aw-form-error">{pendingConfirm.error}</p>}
            {pendingConfirm.resolved ? (
              <span className="pb-aw-note">{pendingConfirm.resolved}</span>
            ) : (
              <div className="pb-aw-btn-row">
                <button type="button" className="pb-aw-btn primary" disabled={pendingConfirm.busy} onClick={() => { void decide(true) }}>确认执行</button>
                <button type="button" className="pb-aw-btn" disabled={pendingConfirm.busy} onClick={() => { void decide(false) }}>取消</button>
              </div>
            )}
          </div>
        )}
        {streamError && <p className="pb-aw-ai-error" role="alert">{streamError}</p>}
        {!sending && suggestions.length > 0 && (
          <div className="pb-aw-follow">
            {suggestions.map(item => (
              <button key={item.label} type="button" disabled={!ready || !task} onClick={() => { void send(item.prompt) }}>{item.label}</button>
            ))}
          </div>
        )}
      </div>
      <form className="pb-aw-ai-input" onSubmit={event => { event.preventDefault(); void send(input) }}>
        <input
          ref={inputRef}
          aria-label="继续问这个任务"
          placeholder={!task ? '先选择或新建研究任务' : ready ? '继续问这个任务' : '先在设置里配置 AI 模型'}
          value={input}
          disabled={!task || !ready || sending}
          onChange={event => setInput(event.target.value)}
        />
        {sending ? (
          <button type="button" className="pb-aw-send" onClick={() => abortRef.current?.abort()}>停止</button>
        ) : (
          <button type="submit" className="pb-aw-send" disabled={!task || !ready || !input.trim()}>发送</button>
        )}
      </form>
    </aside>
  )
}
