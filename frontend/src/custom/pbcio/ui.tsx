import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { FinancialPlot } from '@/components/charts/FinancialPlot'
import { PageHeader } from '@/components/PageHeader'
import { toast } from '@/components/Toast'
import { getResearchContext, setResearchContext, usePageContext, useResearchContext } from '@/lib/researchContext'
import type { AssistantContext, QuickSuggest } from '@/custom/assistant/client'
import { fetchAssistantSuggests, fetchAssistantStatus } from '@/custom/assistant/client'
import { openAssistant, sendMessage, setPageContext, useAssistantStore } from '@/custom/assistant/store'
import type { PlotSeries } from '@/lib/lightweight-model'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { formatCurveTerm } from './curveChoices'
import { BringToWorkspaceButton } from './BringToWorkspaceButton'
import './research.css'

export { usePageContext } from '@/lib/researchContext'

export const inputClass = 'min-h-9 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground max-w-full'
export const buttonClass = 'pbcio-button min-h-9 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-overlay disabled:opacity-50'
export const basisLabel = (value: unknown) => ({ raw: '原始报价', split_adjusted: '拆股调整', split_dividend_adjusted: '拆股及分红调整', price_index: '价格指数', total_return_index: '全收益指数', qfq: '前复权', source_adjustment_basis_unverified: '源调整口径待核', index_return_basis_unverified: '指数收益版本待核' } as Record<string, string>)[String(value)] || String(value || '源未说明')

export function Button({ children, onClick, disabled, active, title, wrap = false, role, ariaSelected }: {
  children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean; title?: string; wrap?: boolean; role?: string; ariaSelected?: boolean
}) {
  return <button type="button" role={role} aria-selected={ariaSelected} onClick={onClick} disabled={disabled} aria-pressed={active} title={title}
    style={wrap ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined}
    className={buttonClass + (active ? ' bg-accent/10 text-accent border-accent/30' : '') + (wrap ? ' min-w-0 w-full max-w-full justify-start text-left' : '')}>{children}</button>
}

export function Tabs({ value, choices, onChange }: {
  value: string; choices: readonly (readonly [string, string])[]; onChange: (value: string) => void
}) {
  return <div className="flex flex-wrap gap-2" role="tablist" aria-label="页面内容">
    {choices.map(([id, label]) => <Button key={id} active={value === id} role="tab" ariaSelected={value === id} onClick={() => onChange(id)}>{label}</Button>)}
  </div>
}

/** 截止日徽标（spec 4.4 三级制）：截至日期 + 新鲜度分级（最新 / 滞后 N 天 / 陈旧）。 */
export function AsOfBadge({ date, label = '截至', today }: { date?: string | null; label?: string; today?: string }) {
  if (!date) return null
  const reference = today || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  const days = Math.round((Date.parse(reference + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000)
  const stale = !Number.isFinite(days)
  const grade = stale || days <= 1
    ? { text: '最新', cls: 'border-border bg-elevated text-secondary' }
    : days <= 5
      ? { text: `滞后 ${days} 天`, cls: 'border-warning/30 bg-warning/10 text-warning' }
      : { text: '陈旧', cls: 'border-danger/30 bg-danger/10 text-danger' }
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] leading-4 ${grade.cls}`}>
    <time dateTime={date}>{label} {date}，</time>
    <span>{grade.text}</span>
  </span>
}

export function useSelection() {
  const [params, setParams] = useSearchParams()
  const update = (patch: Record<string, string>) => {
    setParams(previous => {
      const next = new URLSearchParams(previous)
      Object.entries(patch).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key))
      return next
    })
  }
  return { params, update }
}

export function useAssistantAvailability() {
  return useQuery({
    queryKey: ['custom-assistant-status'],
    queryFn: fetchAssistantStatus,
    staleTime: 30_000,
    retry: false,
  })
}

export function openPageAssistant(prompt?: string) {
  // 有研究上下文则先补上下文再续聊; 无上下文也照常开抽屉发送(热修1:
  // 原 `if (!current) return` 会把点击静默吞掉, 界面上表现为「点了没反应」)。
  const current = getResearchContext()
  if (current) {
    setPageContext(current)
    setResearchContext(current)
  }
  openAssistant()
  if (prompt) sendMessage(prompt)
}

/**
 * 顶栏合并入口「AI 分析与动作」的固定分析项 prompt（原「AI 分析当前内容」按钮，文案原样收进菜单）。
 * W9 AI 解读固定三段（WealthPilot 借鉴⑨）：结论 / 依据（引用页面已有字段与数值）/ 限制与数据边界；
 * 数字只许来自页面已有数据，不许编造、不许外露内部字段。
 */
const PAGE_ANALYZE_PROMPT = '请基于当前页面选中的对象、期间、币种和已发布真实数据做研究分析，按固定三段输出：一、结论：先给判断；二、依据：逐条引用页面已有数据的字段与数值，标明实际日期与来源，说明数据缺口；三、限制与数据边界：写明口径、截止日与不能推出的结论。每个数字必须来自页面已有数据，不许编造页面上没有的数字，不许引用内部字段（数据版本号、文件路径）；页面没有的数字直接写「页面未提供」。'

/** 顶栏单按钮可及文案（批次 9 双按钮合并）。 */
export const AI_ENTRY_LABEL = 'AI 分析与动作'
export const AI_ENTRY_ARIA = '分析本页内容或执行本页动作'

export function ResearchHeader({ title, path, context, titleExtra, sourceFoldHref }: {
  title: string; path: string; context: AssistantContext
  /** 批次 2 九段骨架段 1：数据模式徽标（可选，不传不渲染，缺口页外观不变）。 */
  titleExtra?: ReactNode
  /** 批次 2 九段骨架段 1：页底「来源与口径」折叠锚点（可选，传入才渲染入口）。 */
  sourceFoldHref?: string
}) {
  const location = useLocation()
  const assistant = useAssistantAvailability()
  const liveContext = useResearchContext()
  const selectedContext = liveContext?.route === location.pathname ? liveContext : context
  const assistantReady = assistant.data?.configured === true
  const nativeSource = selectedContext.filters?.source === 'tsp' || (selectedContext.market === 'CN' && selectedContext.asset_type === 'stock' && selectedContext.dataset === 'financials')
  const sourceLink = selectedContext.domain === '资产研究' && selectedContext.symbol ? '/settings?' + new URLSearchParams({ tab: 'data-sources', source_view: nativeSource ? 'market' : 'routing', dataset: selectedContext.dataset || 'daily', symbol: selectedContext.symbol, source: nativeSource ? '' : typeof selectedContext.filters?.source === 'string' ? selectedContext.filters.source : '' }) : ''
  usePageContext({ page: path, ...context }, true, 0)
  return <PageHeader title={title} subtitle={path} titleExtra={titleExtra} className="pl-14 md:pl-6" right={
    <div className="flex flex-wrap items-center gap-3">
      {sourceFoldHref && <a className="text-sm text-accent underline" href={sourceFoldHref}>来源与口径</a>}
      {sourceLink && <Link className="text-sm text-accent underline" to={sourceLink}>来源与更新 ↗</Link>}
      <BringToWorkspaceButton context={{ page: path, ...context }} />
      <PageActionsMenu context={{ page: path, ...context }} ready={assistantReady} />
    </div>
  } />
}

const PAGE_SUGGEST_TAGS: Record<string, string> = {
  guide: '指南',
  analysis: '分析',
  compare: '对比',
  data_health: '数据',
  action: '动作',
}

/**
 * chip 色标分类：接口只给动作 chip 带 intent_kind，其余按 id/group 归类。
 * 只决定色标文案，chip 正文一律用接口 label（不覆盖接口文案）。
 */
export function chipIntentTag(suggest: QuickSuggest): { text: string; action: boolean } {
  if (suggest.intent_kind === 'action' || suggest.action_id || suggest.id.startsWith('action-')) return { text: '动作', action: true }
  if (suggest.intent_kind) return { text: PAGE_SUGGEST_TAGS[suggest.intent_kind] || '分析', action: false }
  if (suggest.id === 'page-guide') return { text: '指南', action: false }
  if (suggest.id.endsWith('-compare')) return { text: '对比', action: false }
  if (suggest.id.endsWith('-coverage') || suggest.id.startsWith('data-') || suggest.id === 'source-check' || suggest.group === '数据与来源') return { text: '数据', action: false }
  return { text: '分析', action: false }
}

/**
 * 顶栏单按钮「AI 分析与动作」锚定面板（批次 9 双按钮合并）。
 * 菜单分组呈现原两个入口的功能并集：
 * - 组「分析当前内容」＝原独立按钮的固定分析 prompt（本文件 PAGE_ANALYZE_PROMPT）；
 * - 组「本页动作」＝原菜单项，POST /suggests 生成本页 chips，点选开抽屉续聊，行为不变。
 */
export function PageActionsMenu({ context, ready }: { context: AssistantContext; ready: boolean }) {
  const location = useLocation()
  const { sending } = useAssistantStore()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const contextKey = JSON.stringify(context)
  const suggests = useQuery({
    queryKey: ['assistant-page-suggests', contextKey],
    queryFn: () => fetchAssistantSuggests(context),
    enabled: open && ready,
    staleTime: 30_000,
    retry: false,
  })
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])
  if (!ready) {
    return (
      <button
        type="button"
        disabled
        title="配置模型后方可使用页面 AI"
        aria-label={AI_ENTRY_ARIA}
        className="pbcio-button min-h-9 rounded-md border border-[#2563EB] px-3 py-1.5 text-sm font-semibold text-[#2563EB] hover:bg-[#2563EB]/10 disabled:opacity-50"
      >
        {AI_ENTRY_LABEL} <span aria-hidden="true">▾</span>
      </button>
    )
  }
  const all = suggests.data ?? []
  const items = all.filter(item => !chipIntentTag(item).action || item.available !== false)
  const actionCount = items.filter(item => chipIntentTag(item).action).length
  // 整改批次 4：上下文行改中文短语去 ·/｜ 装饰；page_id 等内部字段收进页脚「技术细节」折叠。面板查询与 chips 生成不动。
  const ctxParts = [
    context.page ? String(context.page) : '',
    context.symbol ? `标的 ${context.symbol}` : '',
    context.start_date && context.end_date ? `区间 ${context.start_date} 至 ${context.end_date}` : '',
  ].filter(Boolean)
  const ctxTech = [
    context.page_id ? `page_id=${context.page_id}` : '',
    context.page ? `page=${context.page}` : '',
    context.symbol ? `symbol=${context.symbol}` : '',
    context.start_date && context.end_date ? `start_date=${context.start_date}、end_date=${context.end_date}` : '',
  ].filter(Boolean)
  // 点选菜单项与原按钮 1 动作同径：补本页上下文 → 关面板 → 抽屉按 prompt 续聊。
  // 生成中置灰(热修1): sendMessage 在发送中会静默丢弃新 prompt, 不给可见反馈,
  // 表现为「点了没反应」; 恢复原直发按钮的 sending 禁用语义, 点不动也看得出原因。
  const sendingTitle = '生成中，完成后可再次发起'
  const runItem = (prompt: string) => {
    if (sending) return
    const current = getResearchContext()
    if (current?.route !== location.pathname) setResearchContext({ ...context, route: location.pathname })
    setOpen(false)
    openPageAssistant(prompt)
  }
  const itemClass = 'flex items-start gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-left text-xs leading-relaxed text-foreground hover:bg-overlay disabled:opacity-50'
  return (
    <div className="relative inline-block" ref={wrapRef}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={AI_ENTRY_ARIA}
        title={AI_ENTRY_ARIA}
        onClick={() => setOpen(value => !value)}
        className="pbcio-button min-h-9 rounded-md border border-[#2563EB] px-3 py-1.5 text-sm font-semibold text-[#2563EB] hover:bg-[#2563EB]/10 disabled:opacity-50"
      >
        {AI_ENTRY_LABEL} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="AI 本页可做" className="absolute right-0 top-[calc(100%+8px)] z-40 w-[380px] rounded-[10px] border border-[#2563EB] bg-elevated p-3 text-left shadow-[0_14px_34px_rgba(15,23,42,0.20)]">
          <div className="mb-1 flex items-center justify-between text-xs">
            <b className="font-bold text-foreground">AI 本页可做</b>
            {items.length > 0 && <span className="text-secondary">{items.length - actionCount} 建议 + {actionCount} 动作</span>}
          </div>
          {ctxParts.length > 0 && <div className="mb-2 text-[10.5px] leading-normal text-secondary">{ctxParts.join('，')}。建议按本页上下文实时生成</div>}
          {/* 组 1：原「AI 分析当前内容」按钮功能，固定分析项 */}
          <div className="mb-1 text-[10.5px] leading-normal text-secondary">分析当前内容</div>
          <button type="button" disabled={sending} title={sending ? sendingTitle : undefined} onClick={() => runItem(PAGE_ANALYZE_PROMPT)} className={itemClass + (sending ? ' cursor-not-allowed' : '')}>
            <span className="mt-0.5 shrink-0 rounded px-1 py-px text-[9.5px] font-bold leading-4 bg-[#EEF2FF] text-[#2563EB]">分析</span>
            <span>分析当前内容</span>
          </button>
          {/* 组 2：原「AI 本页动作」菜单项（chips 生成与行为不变） */}
          {suggests.isLoading ? (
            <div className="mt-2 border-t border-dashed border-border pt-1.5 text-xs text-secondary">正在读取本页能力…</div>
          ) : suggests.error ? (
            <div role="alert" className="mt-2 border-t border-dashed border-border pt-1.5 text-xs text-danger">{suggests.error instanceof Error ? suggests.error.message : String(suggests.error)}</div>
          ) : items.length === 0 ? null : (
            <>
              <div className="mt-2 border-t border-dashed border-border pt-1.5">
                <div className="mb-1 text-[10.5px] leading-normal text-secondary">本页动作</div>
                <div className="flex flex-col gap-1.5">
                  {items.map(item => {
                    const tag = chipIntentTag(item)
                    const unavailable = item.available === false
                    const disabled = unavailable || sending
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={disabled}
                        title={unavailable ? '该建议当前不可用' : sending ? sendingTitle : undefined}
                        onClick={() => runItem(item.prompt)}
                        className={itemClass + (disabled ? ' cursor-not-allowed' : '')}
                      >
                        <span className={`mt-0.5 shrink-0 rounded px-1 py-px text-[9.5px] font-bold leading-4 ${tag.action ? 'bg-[#FFF4ED] text-[#C2410C]' : 'bg-[#EEF2FF] text-[#2563EB]'}`}>{tag.text}</span>
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="mt-2 border-t border-dashed border-border pt-1.5 text-[10.5px] leading-relaxed text-secondary">
                ⌘K 打开助手。建议按本页内容生成，最多 6 条；动作执行前会先确认。
                <details aria-label="技术细节" className="mt-0.5">
                  <summary className="cursor-pointer">技术细节</summary>
                  <span className="mt-1 block">建议来自 POST /api/custom/assistant/suggests（按 page_id/symbol/区间生成）；动作受 PAGE_ACTION_ALLOWLIST 门禁。{ctxTech.length > 0 && <>当前上下文 {ctxTech.join('、')}。</>}</span>
                </details>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function AskAI({ label, prompt }: { label: string; prompt: string }) {
  const { sending } = useAssistantStore()
  const assistant = useAssistantAvailability()
  const assistantReady = assistant.data?.configured === true
  return <Button disabled={sending || !assistantReady} title={assistantReady ? undefined : '配置模型后方可使用页面 AI'} onClick={() => {
    if (!assistantReady) return
    openPageAssistant(prompt)
  }}>{assistantReady ? label : '配置模型后分析'}</Button>
}

/**
 * 批次 2 状态矩阵 error 态：错误文案四要素（哪项失败 / 还能用什么 /
 * 最后成功日期 / 怎么恢复）+ 重试按钮。四个说明位均有默认值，
 * 调用方按页面语义覆盖；不传 onRetry 时不渲染重试按钮（task-91 兼容）。
 */
export function Notice({ error, loading, empty, onRetry, retryLabel = '重试', subject, stillWorks, lastSuccess, recovery }: {
  error?: unknown
  loading?: boolean
  empty?: string
  /** task-91: 错误态带重试入口。传入则在恢复行渲染重试按钮；不传保持原样。 */
  onRetry?: () => void
  retryLabel?: string
  /** 四要素之一：哪项失败（默认「本页数据」）。 */
  subject?: string
  /** 四要素之一：还能用什么（默认「页面其余已加载内容」）。 */
  stillWorks?: ReactNode
  /** 四要素之一：最后成功日期（默认指向数据管理记录）。 */
  lastSuccess?: string
  /** 四要素之一：怎么恢复的补充说明（重试按钮恒随恢复行出现）。 */
  recovery?: ReactNode
}) {
  if (error) {
    const message = error instanceof Error ? error.message : String(error)
    return (
      <div role="alert" className="space-y-1 rounded-md border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
        <p>{subject || '本页数据'}读取失败：{message}</p>
        <p className="text-secondary">还能用：{stillWorks || '页面其余已加载内容不受影响'}</p>
        <p className="text-secondary">最后成功：{lastSuccess || '以数据管理各数据集记录为准'}</p>
        <p className="text-secondary">
          恢复：{recovery || '点重试重新读取；仍失败到数据管理检查数据源'}
          {onRetry && <button type="button" onClick={onRetry} className="ml-2 rounded border border-danger/40 px-2 py-0.5 text-xs text-danger hover:bg-danger/10">{retryLabel}</button>}
        </p>
      </div>
    )
  }
  if (loading) return <div role="status" className="pb-loading py-8 text-sm text-secondary">正在读取已发布数据…</div>
  if (empty) return <div className="pb-empty py-8 text-sm text-secondary">{empty}</div>
  return null
}

export function ActionableError({ title, action, error, technicalLabel = '错误技术详情', actionLink }: {
  title: string
  action: string
  error: unknown
  technicalLabel?: string
  actionLink?: { label: string; to: string }
}) {
  const technicalDetail = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : (() => {
          try {
            return JSON.stringify(error)
          } catch {
            return String(error)
          }
        })()
  return <div role="alert" className="rounded-md border border-danger/30 bg-danger/5 p-3 text-sm">
    <div className="font-medium text-danger">{title}</div>
    <div className="mt-1 text-secondary">{action}{actionLink && <> <Link to={actionLink.to} className="text-accent underline">{actionLink.label}</Link></>}</div>
    {technicalDetail && <details aria-label={technicalLabel} className="mt-2 text-xs text-secondary">
      <summary className="cursor-pointer text-accent">查看技术详情</summary>
      <code className="mt-1 block whitespace-pre-wrap break-words">{technicalDetail}</code>
    </details>}
  </div>
}

export function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString('zh-CN', { maximumFractionDigits: 6 }) : '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function Records({ rows, columns, onSelect, renderers = {} }: {
  rows: ResearchRow[]; columns: readonly (readonly [string, string])[]; onSelect?: (row: ResearchRow) => void; renderers?: Record<string, (row: ResearchRow) => ReactNode>
}) {
  return <div className="pbcio-records"><div className="pbcio-table-scroll"><table style={{ minWidth: Math.max(320, columns.length * 112) }}>
    <thead><tr>{columns.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={String(row.record_id ?? row.id ?? '') + index}>
      {columns.map(([key], columnIndex) => <td key={key} className={typeof row[key] === 'number' ? 'pbcio-cell-number' : ''}>
        {onSelect && columnIndex === 0 ? <button type="button" className="text-left text-accent hover:underline" onClick={() => onSelect(row)}>{renderers[key] ? renderers[key](row) : <RecordValue value={row[key]} field={key} />}</button> : renderers[key] ? renderers[key](row) :
          key === 'source_url' && typeof row[key] === 'string' && /^(?:https:\/\/|http:\/\/eid\.csrc\.gov\.cn\/fund\/disclose\/)/.test(row[key] as string) ?
            <a href={row[key] as string} target="_blank" rel="noreferrer" className="whitespace-nowrap text-accent underline">原始资料 ↗</a> : <RecordValue value={row[key]} field={key} />}
      </td>)}
    </tr>)}</tbody>
  </table></div>{columns.length > 6 && <p className="border-t border-border px-4 py-1.5 text-xs text-muted">可横向滚动查看完整字段</p>}</div>
}

const STATUS_LABELS: Record<string, string> = {
  HEALTHY: '输入可用', WATCH: '需关注', HALT: '暂停买卖', halt: '暂停买卖',
  ready: '已就绪', unconfigured: '待配置', blocked: '等待处理', unavailable: '未就绪',
  succeeded: '已完成', failed: '失败', queued: '排队', running: '运行中',
  cancelled: '已取消', partial: '部分完成', dispatched: '分批执行', skipped: '已跳过',
}

export function statusLabel(value: string): string {
  return Object.hasOwn(STATUS_LABELS, value) ? STATUS_LABELS[value] : value
}

function RecordValue({ value, field }: { value: unknown; field: string }) {
  const text = displayValue(value)
  const modes: Record<string, string> = { infer: '生成信号', refresh: '更新输入', replay: '历史回放', train: '训练候选', activate: '启用候选', rollback: '恢复原模型', migration: '迁移记录' }
  const state = statusLabel(text)
  if (['status', 'health', 'state_label'].includes(field) && state !== text) return <span title={text} className="pbcio-cell-compact rounded bg-elevated px-2 py-1 text-xs">{state}</span>
  if (field === 'mode' && modes[text]) return <span className="pbcio-cell-compact" title={text}>{modes[text]}</span>
  if (field === 'enabled' && typeof value === 'boolean') return <span className="pbcio-cell-compact">{value ? '已启用' : '未启用'}</span>
  if (field === 'day_change_pct' && typeof value === 'number' && Number.isFinite(value)) return <span className="pbcio-cell-compact">{value > 0 ? '+' : ''}{value.toFixed(2)}%</span>
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && /(Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))) {
    const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
    return <time className="pbcio-cell-compact" dateTime={value} title={value + '（显示北京时间）'}>{stamp}</time>
  }
  if (typeof value === 'string' && /^[a-f\d]{20,}$/i.test(value)) return <code className="pbcio-cell-compact text-xs" title={value}>{value.slice(0, 8)}…{value.slice(-4)}</code>
  if (typeof value === 'number' || /^\d{4}-\d{2}-\d{2}$/.test(text) || /^(symbol|.*_symbol|.*_code|currency|unit|date)$/.test(field)) return <span className="pbcio-cell-compact">{text}</span>
  return <span className={'pbcio-cell-text' + (['name', 'label', 'field', 'definition', 'title', 'error', 'issue', 'reason', 'compiler'].includes(field) ? ' pbcio-cell-prose' : '')}>{text}</span>
}

export function PagedRecords({ title, rows, columns, onSelect, size = 12 }: { title: string; rows: ResearchRow[]; columns: readonly (readonly [string, string])[]; onSelect?: (row: ResearchRow) => void; size?: number }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const stateWords: Record<string, string> = { succeeded: '完成 已完成', failed: '失败', queued: '排队', running: '运行中', cancelled: '取消', partial: '部分完成', infer: '生成信号', refresh: '更新输入', replay: '历史回放', train: '训练候选' }
  const filtered = rows.filter(row => !search || ['id', ...columns.map(([key]) => key)].some(key => (displayValue(row[key]) + ' ' + (stateWords[String(row[key])] || '')).toLowerCase().includes(search.toLowerCase())))
  const current = Math.min(page, Math.max(0, Math.ceil(filtered.length / size) - 1))
  return <section className="min-w-0 space-y-3" aria-label={title}>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-medium">{title}</h2><input className={inputClass} aria-label={'搜索' + title} placeholder="搜索名称、代码或状态" value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} /></div>
    <Records rows={filtered.slice(current * size, (current + 1) * size)} columns={columns} onSelect={onSelect} />
    <div className="flex flex-wrap items-center gap-3 text-xs text-secondary"><span>当前已加载 {rows.length} 项，符合筛选 {filtered.length} 项，第 {current + 1} 页</span><button type="button" aria-label={title + '上一页'} className={buttonClass} disabled={!current} onClick={() => setPage(current - 1)}>上一页</button><button type="button" aria-label={title + '下一页'} className={buttonClass} disabled={(current + 1) * size >= filtered.length} onClick={() => setPage(current + 1)}>下一页</button></div>
  </section>
}

export function CatalogLayout({ selected, catalog, children, onClear, focusDetail = false }: { selected: string; catalog: ReactNode; children: ReactNode; onClear: () => void; focusDetail?: boolean }) {
  const element = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const [open, setOpen] = useState(true)
  const [mobileOpen, setMobileOpen] = useState(false)
  useEffect(() => {
    if (!element.current) return
    const measure = () => {
      if (element.current) setWide(element.current.clientWidth >= 864)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure) }
    const observer = new ResizeObserver(measure)
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { setMobileOpen(false) }, [selected])
  useEffect(() => { if (focusDetail) setOpen(false) }, [focusDetail])
  const visible = wide ? open : mobileOpen
  return <div ref={element} className="pbcio-catalog-layout space-y-4">
    {selected && <div className="flex flex-wrap items-center gap-2"><Button onClick={() => wide ? setOpen(!open) : setMobileOpen(!mobileOpen)}>{visible ? '收起标的目录' : '展开标的目录'}</Button><Button onClick={onClear}>返回全目录</Button></div>}
    <div className="pbcio-master-detail" data-selected={!!selected} data-directory-open={visible}>
      {(!selected || visible) && <aside aria-label="标的目录" className="space-y-3">{catalog}</aside>}
      {selected && <section aria-label="标的详情" className="min-w-0 space-y-5">{children}</section>}
    </div>
  </div>
}

export function securityTypeLabel(row: ResearchRow): string {
  const typeNames: Record<string, string> = { stock: '股票', common: '普通股', adr: 'ADR', reit: 'REIT', unclassified: '类型待核' }
  const label = typeNames[String(row.type)] || String(row.type || '')
  return row.issuer_type === 'reit' && row.type !== 'reit' ? label + '（REIT）' : label
}

export function CatalogEntries({ rows, symbol, onSelect }: { rows: ResearchRow[]; symbol: string; onSelect: (row: ResearchRow) => void }) {
  return <div className="pbcio-catalog-list">{rows.map(row => <button type="button" key={String(row.symbol)} aria-current={row.symbol === symbol} className="pbcio-catalog-item" onClick={() => onSelect(row)}>
    <span className="pbcio-catalog-name">{String(row.name || row.symbol)}</span>
    <span className="pbcio-catalog-meta"><span className="pbcio-catalog-code">{String(row.symbol)}</span><span>{String(row.category || securityTypeLabel(row))}</span>{typeof row.day_change_pct === 'number' && Number.isFinite(row.day_change_pct) && <span className="pbcio-catalog-code">{row.day_change_pct > 0 ? '+' : ''}{row.day_change_pct.toFixed(2)}%</span>}</span>
  </button>)}</div>
}

export function Metrics({ items }: { items: { label: string; value: ReactNode; note?: ReactNode }[] }) {
  return <dl className="pbcio-metrics">{items.map(item => <div className="pbcio-metric" key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd>{item.note && <div className="pbcio-metric-note">{item.note}</div>}</div>)}</dl>
}

export const formatNumber = (value: unknown, decimals = 2) => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : '—'
export const signedNumber = (value: unknown, decimals = 2) => typeof value === 'number' && Number.isFinite(value) ? (value > 0 ? '+' : '') + formatNumber(value, decimals) : '—'

export function WindowSummary({ summary, unit = '', rate = false }: { summary?: ResearchRow; unit?: string; rate?: boolean }) {
  if (!summary?.count) return null
  const scale = rate ? 100 : 1
  const last = typeof summary.last === 'number' ? summary.last * scale : null
  const delta = typeof summary.change === 'number' ? summary.change * (rate ? 10000 : 1) : null
  const ratio = typeof summary.change_ratio === 'number' ? summary.change_ratio * 100 : null
  const hasRatio = !rate && ratio !== null
  return <div className="space-y-2"><Metrics items={[
    { label: '最近有效值', value: <>{formatNumber(last, rate || (last !== null && last < 10) ? 4 : 2)} <span className="text-sm font-normal">{rate ? '%' : unit}</span></>, note: String(summary.end_date || '') },
    { label: '所选区间变化', value: <>{signedNumber(hasRatio ? ratio : delta)} <span className="text-sm font-normal">{hasRatio ? '%' : rate ? 'bp' : unit}</span></>, note: summary.comparable === false ? String(summary.reason || '') : '相对首个有效观测，按原指标口径' },
    { label: '有效观察', value: <>{displayValue(summary.count)} <span className="text-sm font-normal">个</span></>, note: <>{String(summary.start_date || '')} 至 {String(summary.end_date || '')}</> },
  ]} />{typeof summary.minimum === 'number' && <div className="text-xs text-secondary"><p>区间最低 {formatNumber(summary.minimum * scale, rate ? 4 : 2)}，最高 {formatNumber(Number(summary.maximum) * scale, rate ? 4 : 2)} {rate ? '%' : unit}</p><details aria-label="口径" className="mt-0.5"><summary className="cursor-pointer">口径</summary><p className="mt-1">仅使用实际有效观察，不填补未发布日期。</p></details></div>}</div>
}

export function LineChart({ rows, field = 'value', scope, unit }: {
  rows: ResearchRow[]; field?: string; scope: string; unit?: string
}) {
  const series = useMemo<PlotSeries[]>(() => {
    const points = new Map<string, number>()
    for (const row of rows) {
      const time = String(row.date ?? '')
      if (row[field] === null || row[field] === undefined || row[field] === '') continue
      const value = Number(row[field])
      if (/^\d{4}-\d{2}-\d{2}$/.test(time) && Number.isFinite(value)) points.set(time, value)
    }
    return [{
      id: scope, type: 'Line', pane: 0,
      data: [...points].sort(([a], [b]) => a.localeCompare(b)).map(([time, value]) => ({ time, value })),
    }]
  }, [rows, field, scope])
  if (!series[0].data.length) return <Notice empty={`暂无${scope}数据 — 可调整日期区间，或在数据源同步后重试。`} />
  return <div aria-label={scope + '走势图'} className="min-w-0">
    {unit && <div className="text-xs text-secondary">{unit}</div>}
    <FinancialPlot scope={scope} series={series} height={300} paneHeights={[300]} visibleBars="all" />
  </div>
}

export function DateRange({ start, end, onChange }: { start: string; end: string; onChange: (patch: Record<string, string>) => void }) {
  return <div className="flex flex-wrap items-center gap-2">
    <label className="flex items-center gap-2 text-xs text-secondary">起始<input type="date" aria-label="起始日期" value={start} max={end} className={inputClass} onChange={event => onChange({ start: event.target.value })} /></label>
    <label className="flex items-center gap-2 text-xs text-secondary">截止<input type="date" aria-label="截止日期" value={end} min={start} className={inputClass} onChange={event => onChange({ end: event.target.value })} /></label>
  </div>
}

export function ComparisonChart({ series, scope }: { series: { symbol: string; points: { date: string; value: number }[]; price_basis?: string; currency?: string }[]; scope: string }) {
  const colors = ['#3b82f6', '#e8973c', '#16a085', '#a855f7', '#db7093', '#6b8e23', '#64748b', '#bc8f8f']
  const plots: PlotSeries[] = series.map((item, index) => ({ id: item.symbol, type: 'Line', pane: 0, color: colors[index % colors.length], data: item.points.map(point => ({ time: point.date, value: point.value })) }))
  if (!series.length) return <Notice empty="暂无可比较数据 — 可调整日期区间，或在数据源同步后重试。" />
  return <div className="min-w-0 space-y-2"><div className="flex flex-wrap gap-4 text-xs">{series.map((item, index) => <span key={item.symbol} style={{ color: colors[index % colors.length] }}>{item.symbol}{item.price_basis ? '，' + basisLabel(item.price_basis) : ''}{item.currency ? '，' + item.currency : ''}</span>)}<span className="text-secondary">共同首日为 100</span></div><FinancialPlot scope={scope} series={plots} height={320} paneHeights={[320]} visibleBars="all" /></div>
}

export function YieldCurveChart({ rows, onSelect }: { rows: ResearchRow[]; onSelect: (term: number) => void }) {
  const points = rows.filter(row => typeof row.term_years === 'number' && typeof row.value === 'number').map(row => ({ x: Number(row.term_years), y: Number(row.value) * 100 })).sort((a, b) => a.x - b.x)
  if (!points.length) return <Notice empty="暂无收益率曲线数据 — 可选择其他观察日，或在数据源同步后重试。" />
  const maxX = Math.max(...points.map(point => point.x), 1)
  const minimum = Math.min(...points.map(point => point.y))
  const maximum = Math.max(...points.map(point => point.y))
  const pad = Math.max((maximum - minimum) * 0.15, 0.05)
  const low = minimum - pad, high = maximum + pad
  const px = (x: number) => 55 + x / maxX * 610
  const py = (y: number) => 215 - (y - low) / (high - low) * 180
  return <svg viewBox="0 0 700 260" className="w-full text-secondary" role="img" aria-label="所选观察日的收益率期限曲线">
    {[0, 1, 2, 3, 4].map(tick => { const value = low + (high - low) * tick / 4; return <g key={tick}><line x1={55} x2={665} y1={py(value)} y2={py(value)} stroke="currentColor" opacity={0.15} /><text x={48} y={py(value) + 4} textAnchor="end" fontSize={11} fill="currentColor">{value.toFixed(2)}%</text></g> })}
    {[1, 3, 5, 10, 20, 30].filter(x => x <= maxX).map(x => <text key={x} x={px(x)} y={237} textAnchor="middle" fontSize={11} fill="currentColor">{x}年</text>)}
    <polyline points={points.map(point => px(point.x) + ',' + py(point.y)).join(' ')} fill="none" stroke="currentColor" className="text-accent" strokeWidth={2} />
    {points.map(point => <circle key={point.x} cx={px(point.x)} cy={py(point.y)} r={3.5} fill="currentColor" className="cursor-pointer text-accent" tabIndex={0} role="button" aria-label={formatCurveTerm(point.x) + '收益率 ' + point.y.toFixed(4) + '%'} onClick={() => onSelect(point.x)} onKeyDown={event => { if (event.key === 'Enter') onSelect(point.x) }}><title>{formatCurveTerm(point.x)}：{point.y.toFixed(4)}%</title></circle>)}
  </svg>
}

export function actionError(error: unknown) {
  toast(error instanceof Error ? error.message : String(error), 'error')
}

/**
 * W6 退化分级（WealthPilot ⑥）：available=false 的 reason 归入
 * 数据不足 / 参数非法 / 可降级 / 无解 四类，每类固定文案与动作；
 * reason 原文另行直出，这里只负责分类与下一步。
 */
export type OptimizeDegradeGrade = '数据不足' | '参数非法' | '可降级' | '无解'

export function classifyOptimizeDegrade(reason: string): { grade: OptimizeDegradeGrade; action: string } {
  if (reason.includes('不在可用标的池')) {
    return { grade: '参数非法', action: '请从标的池移除或替换该代码后重新运行。' }
  }
  if (reason.includes('数据不足')) {
    return { grade: '数据不足', action: '请换更长窗口，或到数据管理补足该区间数据后重新运行。' }
  }
  if (reason.includes('不支持求解内权重上下限')) {
    return { grade: '可降级', action: '换用 max-sharpe 或 frontier 可在求解内生效后重新运行；或保留该方法并放宽权重上下限。' }
  }
  if (reason.includes('优化执行失败')) {
    return { grade: '可降级', action: '执行层失败已降级为无最优参数，请稍后重试或缩小参数组合数再跑。' }
  }
  return { grade: '无解', action: '请放宽权重上下限或交易数门槛、缩短窗口、调整标的后重新运行。' }
}

/** W6 退化分级行：固定文案 + reason 原文直出（外观沿用既有错误行样式）。 */
export function DegradeNotice({ reason }: { reason: string | null }) {
  const text = reason ?? ''
  const { grade, action } = classifyOptimizeDegrade(text)
  return (
    <div className="rounded-lg border border-border p-3 text-sm" role="status">
      <p className="flex flex-wrap items-baseline gap-2">
        <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-secondary">{grade}</span>
        <span className="text-secondary">{action}</span>
      </p>
      <p className="mt-1 text-xs text-secondary">{text}</p>
    </div>
  )
}

/** W4/W5 被改写参数标记（琥珀胶囊，沿用过拟合警示同款徽标底色）。 */
export function RewriteTag({ text }: { text: string }) {
  return <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-400">{text}</span>
}

export function initialDates() {
  const today = new Date()
  const end = today.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  const start = new Date(today)
  start.setFullYear(start.getFullYear() - 1)
  return { start: start.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }), end }
}
