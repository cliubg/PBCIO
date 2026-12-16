// 组合优化（task-42）：POST /api/custom/pbcio/portfolio/optimize 只读求解。
// 空态按 ux-visual/optimize-plan.md §6：available=false → 结果区（四卡/前沿/权重）
// 整块隐藏、原位只留一行 reason（原文直出）；结构性错误 422 → 配置区下 error 行。
// 页面零假数据：四卡/图表/权重全部取自本次 API 响应，标的池来自 GET /portfolio/symbols。

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api, type ResearchCandidate } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { PortfolioAssetStat, PortfolioFrontierPoint, PortfolioOptimizePayload, PortfolioOptimizeResult, PortfolioRandomPoint, PortfolioScenarioSpec } from '@/lib/pbcioTypes'
import { ActionableError, Button, DegradeNotice, Notice, ResearchHeader, RewriteTag, Tabs, buttonClass, inputClass } from './ui'
import { SingleOptimize } from './SingleOptimize'

const WINDOWS = [
  { days: 250, label: '近 1 年（250 日）' },
  { days: 1095, label: '近 3 年（1095 日）' },
  { days: 1825, label: '近 5 年（1825 日）' },
]

const pct = (value: number) => (value * 100).toFixed(2) + '%'
const fixed = (value: number) => value.toFixed(2)

function frontierRange(points: PortfolioFrontierPoint[]) {
  const vols = points.map(point => point.volatility)
  const rets = points.map(point => point.return)
  return {
    volMin: Math.min(...vols),
    volMax: Math.max(...vols),
    retMin: Math.min(...rets),
    retMax: Math.max(...rets),
  }
}

function FrontierSpark({ frontier }: { frontier: PortfolioFrontierPoint[] }) {
  if (frontier.length < 2) return null
  const range = frontierRange(frontier)
  const spanV = range.volMax - range.volMin || 1
  const spanR = range.retMax - range.retMin || 1
  const points = frontier
    .map(point => ((point.volatility - range.volMin) / spanV) * 100 + ',' + (100 - ((point.return - range.retMin) / spanR) * 100))
    .join(' ')
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-8 w-full" aria-hidden="true">
      <polyline points={points} fill="none" stroke="hsl(var(--accent))" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** P3a 网格刻度：按 6% 档（稿面 0/6/12/18%）；档数越界时退回均匀 3 档，避免固定网格裁剪数据。 */
function percentTicks(min: number, max: number): number[] {
  const step = 0.06
  const ticks: number[] = []
  for (let tick = Math.floor(min / step) * step; tick <= max + 1e-9; tick += step) {
    if (tick >= min - 1e-9) ticks.push(Number(tick.toFixed(4)))
  }
  return ticks.length >= 2 && ticks.length <= 7 ? ticks : [min, (min + max) / 2, max]
}

function FrontierChart({ frontier, randomPortfolios, assetStats }: {
  frontier: PortfolioFrontierPoint[]
  randomPortfolios?: PortfolioRandomPoint[] | null
  assetStats?: Record<string, PortfolioAssetStat> | null
}) {
  // ③散点层（P3a，#82）：随机组合云 + 单资产点，域随数据扩展；字段缺失时对应层不渲染。
  const cloud = (randomPortfolios ?? []).filter(point => Number.isFinite(point.volatility) && Number.isFinite(point.return))
  const assetDots = Object.entries(assetStats ?? {})
    .filter(([, stat]) => typeof stat.annual_return === 'number' && typeof stat.volatility === 'number')
    .map(([code, stat]) => ({ code, stat }))
  const range = frontierRange(frontier)
  for (const point of cloud) {
    range.volMin = Math.min(range.volMin, point.volatility)
    range.volMax = Math.max(range.volMax, point.volatility)
    range.retMin = Math.min(range.retMin, point.return)
    range.retMax = Math.max(range.retMax, point.return)
  }
  for (const item of assetDots) {
    range.volMin = Math.min(range.volMin, item.stat.volatility as number)
    range.volMax = Math.max(range.volMax, item.stat.volatility as number)
    range.retMin = Math.min(range.retMin, item.stat.annual_return as number)
    range.retMax = Math.max(range.retMax, item.stat.annual_return as number)
  }
  const width = 760
  const height = 212
  const padLeft = 52
  const padRight = 16
  const padTop = 18
  const padBottom = 30
  const spanV = range.volMax - range.volMin || 1
  const spanR = range.retMax - range.retMin || 1
  const x = (volatility: number) => padLeft + ((volatility - range.volMin) / spanV) * (width - padLeft - padRight)
  const y = (ret: number) => height - padBottom - ((ret - range.retMin) / spanR) * (height - padTop - padBottom)
  const line = frontier.map(point => x(point.volatility).toFixed(1) + ',' + y(point.return).toFixed(1)).join(' ')
  const best = frontier.reduce((a, b) => (b.sharpe > a.sharpe ? b : a), frontier[0])
  const leanest = frontier.reduce((a, b) => (b.volatility < a.volatility ? b : a), frontier[0])
  const xTicks = percentTicks(range.volMin, range.volMax)
  const yTicks = percentTicks(range.retMin, range.retMax)
  return (
    <svg viewBox={'0 0 ' + width + ' ' + height} className="h-auto w-full" role="img" aria-label="有效前沿与随机组合云：年化波动与年化收益散点折线">
      {xTicks.map((tick, i) => (
        <g key={'x' + i}>
          <line x1={x(tick)} y1={padTop} x2={x(tick)} y2={height - padBottom} stroke="currentColor" strokeOpacity="0.12" />
          <text x={x(tick)} y={height - padBottom + 16} textAnchor="middle" fontSize="11" fill="currentColor" fillOpacity="0.6">{pct(tick)}</text>
        </g>
      ))}
      {yTicks.map((tick, i) => (
        <g key={'y' + i}>
          <line x1={padLeft} y1={y(tick)} x2={width - padRight} y2={y(tick)} stroke="currentColor" strokeOpacity="0.12" />
          <text x={padLeft - 6} y={y(tick) + 4} textAnchor="end" fontSize="11" fill="currentColor" fillOpacity="0.6">{pct(tick)}</text>
        </g>
      ))}
      {/* 随机组合云（Dirichlet 分布背景，仅分布示意） */}
      {cloud.map((point, index) => (
        <circle key={'cloud' + index} data-layer="cloud" cx={x(point.volatility)} cy={y(point.return)} r="2" fill="hsl(var(--gold))" opacity="0.35" />
      ))}
      {/* 单资产点（黑方块 + code title） */}
      {assetDots.map(item => (
        <rect
          key={item.code}
          data-layer="asset"
          x={x(item.stat.volatility as number) - 3}
          y={y(item.stat.annual_return as number) - 3}
          width="6"
          height="6"
          fill="hsl(var(--fg-primary))"
        >
          <title>{item.code + '，波动 ' + pct(item.stat.volatility as number) + '，收益 ' + pct(item.stat.annual_return as number)}</title>
        </rect>
      ))}
      <polyline points={line} fill="none" stroke="hsl(var(--accent))" strokeWidth="2" />
      <circle cx={x(best.volatility)} cy={y(best.return)} r="4" fill="hsl(var(--accent))" />
      <text x={x(best.volatility) + 8} y={y(best.return) - 6} fontSize="11" fill="hsl(var(--accent))" stroke="hsl(var(--surface))" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">{'最优夏普 ' + fixed(best.sharpe)}</text>
      <circle cx={x(leanest.volatility)} cy={y(leanest.return)} r="4" fill="hsl(var(--fg-muted))" />
      <text x={x(leanest.volatility) + 8} y={y(leanest.return) + 16} fontSize="11" fill="currentColor" fillOpacity="0.7" stroke="hsl(var(--surface))" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">{'最小波动 ' + pct(leanest.volatility)}</text>
    </svg>
  )
}

/** 待决⑥首版 A：前端组预设 2 window + 1 shock；窗口钳到所选标的 asset_stats 实际首末日（越界 → 后端 available:false，task-88）。 */
function presetScenarios(
  start: string,
  end: string,
  assets: string[],
  dataStart?: string | null,
  dataEnd?: string | null,
): PortfolioScenarioSpec[] {
  // task-88：终点=所选标的 last_date 最小值、起点地板=first_date 最大值（对齐交集）；缺 asset_stats 时退回 params 窗口。
  const effEnd = dataEnd && dataEnd < end ? dataEnd : end
  const floor = dataStart && dataStart > start ? dataStart : start
  const back = (days: number) => {
    const iso = new Date(new Date(effEnd + 'T00:00:00Z').getTime() - days * 86400000).toISOString().slice(0, 10)
    return iso > floor ? iso : floor
  }
  const shockAsset = assets[0] ?? ''
  return [
    { type: 'window', name: '近 1 年窗口', start: back(365), end: effEnd },
    { type: 'window', name: '近 90 日窗口', start: back(90), end: effEnd },
    { type: 'shock', name: shockAsset + ' 单日 -20%', asset: shockAsset, return_shock: -0.2 },
  ]
}

const boundPct = (value: number) => (Number.isInteger(value * 100) ? String(Math.round(value * 100)) + '%' : pct(value))

/** W5 约束显式回显：weight_min/weight_max/risk_budget 结构化 + 生效范围（求解内 / 仅事后校验）。 */
function constraintSummary(constraints: Record<string, unknown> | null | undefined, method: string): { text: string; scope: string; degraded: boolean } {
  const min = typeof constraints?.weight_min === 'number' ? constraints.weight_min : 0
  const max = typeof constraints?.weight_max === 'number' ? constraints.weight_max : 1
  const budget = Array.isArray(constraints?.risk_budget)
    ? constraints.risk_budget.filter((value): value is number => typeof value === 'number')
    : null
  const bounded = min > 0 || max < 1
  if (!bounded && !budget) {
    return { text: '权重 0%–100%（默认）、权重和 1、不做空', scope: '', degraded: false }
  }
  const parts = ['权重 ' + boundPct(min) + '–' + boundPct(max)]
  if (budget) parts.push('风险预算 ' + budget.map(value => boundPct(value)).join('/'))
  parts.push('权重和 1、不做空')
  if (budget && method === 'risk-parity') return { text: parts.join('、'), scope: '风险预算已生效', degraded: false }
  const inSolve = method === 'max-sharpe' || method === 'frontier'
  return { text: parts.join('、'), scope: inSolve ? '求解内生效' : '仅事后校验', degraded: !inSolve }
}

/**
 * W4/W5 生效参数回显行（结果区顶部紧凑徽标，一行放不下自动换行，不做大卡片）：
 * 窗口、方法、实际生效约束、无风险利率；被系统改写的参数逐项标出；结果为空也保留。
 */
function ParamEcho({ params, request }: {
  params: PortfolioOptimizeResult['params']
  request: PortfolioOptimizePayload | null
}) {
  const modeLabel = params.mode === 'min-vol' ? '最小波动' : '最大夏普'
  const modeFixed = params.method === 'max-sharpe'
  const constraint = constraintSummary(params.constraints, params.method)
  const requestMode = request ? (request.method === 'frontier' ? request.mode ?? 'max-sharpe' : 'max-sharpe') : null
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-secondary" aria-label="生效参数回显">
      <span className="font-medium text-foreground">生效参数</span>
      <span className="rounded border border-border px-1.5 py-0.5">
        {'窗口 ' + params.start + ' → ' + params.end + '（' + params.window_days + ' 日）'}
      </span>
      <RewriteTag text="终点按数据截止日改写" />
      {request != null && params.window_days !== request.window_days && <RewriteTag text="窗口已改写" />}
      <span className="rounded border border-border px-1.5 py-0.5">
        {'方法 ' + params.method + '（模式 ' + modeLabel + '）'}
      </span>
      {modeFixed && <RewriteTag text="模式固定为最大夏普" />}
      {requestMode !== null && requestMode !== params.mode && <RewriteTag text="模式已改写" />}
      <span className="rounded border border-border px-1.5 py-0.5">{'约束 ' + constraint.text}</span>
      {constraint.scope && (
        <span className={'rounded border px-1.5 py-0.5 ' + (constraint.degraded ? 'border-amber-500/40 bg-amber-500/10 text-amber-400' : 'border-border')}>
          {constraint.scope}
        </span>
      )}
      {request != null && JSON.stringify(request.constraints ?? null) !== JSON.stringify(params.constraints ?? null) && (
        <RewriteTag text="约束已改写" />
      )}
      <span className="rounded border border-border px-1.5 py-0.5">{'无风险利率 ' + pct(params.risk_free_rate)}</span>
      {request?.risk_free_rate != null && Math.abs(request.risk_free_rate - params.risk_free_rate) > 1e-9 && <RewriteTag text="无风险利率已改写" />}
    </div>
  )
}

/**
 * W8 一键回测入口：生效权重与窗口经 URL 参数带往现有回测页（/backtest?tab=strategy），
 * 并借回测页既有「载入复测」入参（router state loadCandidate）回填标的与窗口；
 * 回测页本体零改动。
 */
function backtestWeightsEntry(weights: Record<string, number>, start: string, end: string): { to: string; state: { loadCandidate: ResearchCandidate } } {
  const entries = Object.entries(weights).filter(([, weight]) => weight > 0).sort((a, b) => b[1] - a[1])
  const symbols = entries.map(([symbol]) => symbol).join(',')
  const search = new URLSearchParams({
    tab: 'strategy',
    from: 'optimize',
    symbols,
    weights: entries.map(([, weight]) => weight.toFixed(6)).join(','),
    window_start: start,
    window_end: end,
  })
  return {
    to: '/backtest?' + search.toString(),
    state: {
      loadCandidate: {
        id: 'optimize-weights',
        kind: 'strategy',
        name: '组合优化权重（' + entries.length + ' 只）',
        source_id: 'research.optimize',
        config: { symbols, start, end },
        metrics: Object.fromEntries(entries.map(([symbol, weight]) => [symbol, weight])),
        data_as_of: end,
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    },
  }
}

function ResultCard({ label, badge, value, unit, subs, note, spark }: {
  label: string
  badge?: string
  value: string
  unit?: string
  subs: string[]
  note?: string
  spark?: ReactNode
}) {
  return (
    <article className="space-y-2 rounded-lg border border-border p-4" aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-secondary">{label}</span>
        {badge && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-secondary">{badge}</span>}
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {unit && <span className="text-xs text-secondary">{unit}</span>}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary">
        {subs.map(item => <span key={item}>{item}</span>)}
      </div>
      {spark}
      {note && <p className="text-[11px] text-secondary">{note}</p>}
    </article>
  )
}

export function Optimize() {
  const symbolsQuery = useQuery({
    queryKey: ['pbcio', 'portfolio-symbols'],
    queryFn: () => api.pbcioPortfolioSymbols(),
    staleTime: 300_000,
    // task-91: 默认 3 次指数退避把失败推迟约 7s,期间只有静默 loading;失败立即浮出并提供重试
    retry: false,
  })
  const pool = symbolsQuery.data?.symbols ?? []
  // 标的名补齐：批量走 instruments 名称接口（股票+ETF+指数统一解析），查不到回退代码显示，不硬编码名称。
  const namesQuery = useQuery({
    queryKey: QK.instrumentNames(pool),
    queryFn: () => api.instrumentNames(pool),
    enabled: pool.length > 0,
    staleTime: 300_000,
  })
  const symbolNames = namesQuery.data?.names ?? {}
  const [selected, setSelected] = useState<string[]>([])
  const [method, setMethod] = useState<'max-sharpe' | 'frontier'>('max-sharpe')
  const [mode, setMode] = useState<'max-sharpe' | 'min-vol'>('max-sharpe')
  const [windowDays, setWindowDays] = useState(1095)
  const [riskFreePct, setRiskFreePct] = useState('4.50')
  const [result, setResult] = useState<PortfolioOptimizeResult | null>(null)
  const [runError, setRunError] = useState<unknown>(null)
  const [running, setRunning] = useState(false)
  // W4：本次实际发出的请求，供生效参数回显比对被改写参数。
  const [lastRequest, setLastRequest] = useState<PortfolioOptimizePayload | null>(null)
  // task-74：同一路由双模式 Tab（默认多资产，保既有测试与 v1 行为）。
  const [tab, setTab] = useState<'single' | 'multi'>('multi')
  // task-79 P3b：⑤情景随可用结果自动拉取（预设 2 window + 1 shock，portfolio=selected 与 optimize 同源解析）。
  const scenarioQuery = useQuery({
    queryKey: ['pbcio', 'portfolio-scenario', result?.params.start, result?.params.end, (result?.params.assets ?? []).join(',')],
    queryFn: () => {
      const current = result as PortfolioOptimizeResult
      // task-88：预设窗口按所选标的 asset_stats 实际首末日钳制（终点 last_date 最小值、起点 first_date 最大值；缺项退回 params 窗口）。
      const stats = current.asset_stats
      const lastDates = current.params.assets.map(a => stats?.[a]?.last_date).filter((d): d is string => Boolean(d))
      const firstDates = current.params.assets.map(a => stats?.[a]?.first_date).filter((d): d is string => Boolean(d))
      const dataEnd = lastDates.length ? lastDates.reduce((m, d) => (d < m ? d : m)) : null
      const dataStart = firstDates.length ? firstDates.reduce((m, d) => (d > m ? d : m)) : null
      return api.pbcioPortfolioScenario({
        assets: current.params.assets,
        source: current.params.source,
        window_days: current.params.window_days,
        risk_free_rate: current.params.risk_free_rate,
        portfolio: 'selected',
        scenarios: presetScenarios(current.params.start, current.params.end, current.params.assets, dataStart, dataEnd),
      })
    },
    enabled: Boolean(result?.available) && tab === 'multi',
    staleTime: 300_000,
    retry: false,
  })

  const toggleSymbol = (symbol: string) => {
    setSelected(previous => (previous.includes(symbol) ? previous.filter(item => item !== symbol) : [...previous, symbol]))
  }

  const run = async () => {
    setRunning(true)
    setRunError(null)
    const payload: PortfolioOptimizePayload = {
      assets: selected,
      method,
      mode: method === 'frontier' ? mode : 'max-sharpe',
      window_days: windowDays,
      risk_free_rate: (Number(riskFreePct) || 0) / 100,
    }
    try {
      setLastRequest(payload)
      setResult(await api.pbcioPortfolioOptimize(payload))
    } catch (error) {
      setResult(null)
      setRunError(error)
    } finally {
      setRunning(false)
    }
  }

  const exportWeights = () => {
    const weights = result?.selected?.weights
    if (!weights) return
    const rows = Object.entries(weights).sort((a, b) => b[1] - a[1])
    const csv = ['标的,权重'].concat(rows.map(row => row[0] + ',' + row[1].toFixed(6))).join('\n')
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'portfolio-weights.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  const available = Boolean(result?.available)
  const frontier = result?.frontier ?? []
  const weightEntries = result?.selected ? Object.entries(result.selected.weights).sort((a, b) => b[1] - a[1]) : []
  const weightSum = weightEntries.reduce((total, row) => total + row[1], 0)
  const observations = result?.asset_stats ? Object.values(result.asset_stats)[0]?.observations : undefined
  // W8：一键回测入口（生效权重 + 窗口 → 现有回测页）。
  const hasPositiveWeight = weightEntries.some(([, weight]) => weight > 0)
  const backtestEntry = result?.selected && hasPositiveWeight
    ? backtestWeightsEntry(result.selected.weights, result.params.start, result.params.end)
    : null
  // 批次 2：情景错误态的「最后成功日」＝所选标的 asset_stats 最后交易日的最小值
  // （与预设窗口钳制同一口径，只读展示，不改请求）。
  const assetStats = result?.asset_stats
  const scenarioLastDates = (result?.params.assets ?? [])
    .map(asset => assetStats?.[asset]?.last_date)
    .filter((date): date is string => Boolean(date))
  const scenarioDataEnd = scenarioLastDates.length ? scenarioLastDates.reduce((min, date) => (date < min ? date : min)) : null

  return (
    <>
      <ResearchHeader
        title="组合优化"
        path="策略研究 / 组合优化"
        // task-51: 后端 research.optimize 只读注册(allowlist 空集);
        // /portfolio/optimize 为幂等计算、无既有动作 spec → action_ids 维持 []。
        context={{ page_id: 'research.optimize', action_ids: [], domain: '策略研究', dataset: 'daily' }}
        titleExtra={<span className="inline-flex items-center rounded-full border border-border bg-elevated px-2 py-0.5 text-[10px] leading-4 text-secondary">已发布数据</span>}
        sourceFoldHref="#page-sources"
      />
      <div className="pbcio-body space-y-5">
        <Tabs
          value={tab}
          choices={[['single', '单资产参数优化'], ['multi', '多资产组合优化']]}
          onChange={next => setTab(next as 'single' | 'multi')}
        />
        <p className="text-xs text-secondary">
          两种模式使用各自独立的数据，结果不通用。
        </p>
        {tab === 'multi' && (
          <>
        <section className="space-y-3 rounded-lg border border-border p-4" aria-label="优化配置">
          <h2 className="font-medium">优化配置</h2>
          {/* 批次 2 状态矩阵 error 四要素：哪项失败 / 还能用什么 / 最后成功日 / 怎么恢复。 */}
          <Notice
            error={symbolsQuery.error}
            loading={symbolsQuery.isLoading}
            subject="标的池"
            stillWorks="已加载的结果与单资产 Tab 不受影响"
            recovery={<>点重试重新读取；仍失败可<Link className="text-accent underline" to="/research/coverage">核对数据覆盖</Link></>}
            onRetry={() => { void symbolsQuery.refetch() }}
          />
          {/* 空态红线：池空且非加载非错误时，不渲染空选择区，给一句带行动引导的话。 */}
          {!symbolsQuery.isLoading && !symbolsQuery.error && pool.length === 0 && (
            <p className="text-sm text-secondary">
              标的池还没有可用标的：先核对数据覆盖，发布日线后再运行优化。
              <Link className="ml-1 text-accent underline" to="/research/coverage">核对数据覆盖 ↗</Link>
            </p>
          )}
          {pool.length > 0 && (
            <div className="space-y-3">
              <div>
                <div className="mb-1.5 text-xs text-secondary">标的池（{pool.length} 个，已选 {selected.length}）</div>
                <div className="flex flex-wrap gap-1.5">
                  {pool.map(symbol => {
                    const on = selected.includes(symbol)
                    const name = symbolNames[symbol]
                    return (
                      <button
                        key={symbol}
                        type="button"
                        aria-pressed={on}
                        title={name ? symbol + ' ' + name : symbol}
                        onClick={() => toggleSymbol(symbol)}
                        className={
                          'rounded-md border px-2 py-1 text-xs tabular-nums transition-colors ' +
                          (on ? 'border-accent bg-accent/10 text-accent' : 'border-border text-secondary hover:border-accent hover:text-accent')
                        }
                      >
                        <span className="block leading-tight">{name || symbol}</span>
                        {name && <span className="block text-[10px] leading-tight opacity-70">{symbol}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>
              {/* W1：输入三组一行（标的池 / 方法 / 窗口），模式与无风险利率收「更多参数」折叠；控件与字段一个不删。 */}
              <div className="flex flex-wrap items-end gap-4">
                <div>
                  <div className="mb-1 text-xs text-secondary">方法</div>
                  <select
                    aria-label="优化方法"
                    value={method}
                    className={inputClass}
                    onChange={event => setMethod(event.target.value as 'max-sharpe' | 'frontier')}
                  >
                    <option value="max-sharpe">max-sharpe 最大夏普</option>
                    <option value="frontier">frontier 前沿点</option>
                  </select>
                </div>
                <div>
                  <div className="mb-1 text-xs text-secondary">窗口</div>
                  <select
                    aria-label="优化窗口"
                    value={windowDays}
                    className={inputClass}
                    onChange={event => setWindowDays(Number(event.target.value))}
                  >
                    {WINDOWS.map(item => <option key={item.days} value={item.days}>{item.label}</option>)}
                  </select>
                </div>
                <details className="min-w-0">
                  <summary className="cursor-pointer select-none text-xs text-secondary">更多参数</summary>
                  <div className="mt-2 flex flex-wrap items-end gap-4">
                    <fieldset aria-label="模式" disabled={method !== 'frontier'} className="flex items-center gap-3 text-sm">
                      <span className="text-xs text-secondary">模式（frontier 生效）</span>
                      <label className="flex items-center gap-1">
                        <input type="radio" name="optimize-mode" value="max-sharpe" checked={mode === 'max-sharpe'} onChange={() => setMode('max-sharpe')} />
                        max-sharpe
                      </label>
                      <label className="flex items-center gap-1">
                        <input type="radio" name="optimize-mode" value="min-vol" checked={mode === 'min-vol'} onChange={() => setMode('min-vol')} />
                        min-vol
                      </label>
                    </fieldset>
                    <label className="text-sm">
                      无风险利率 %
                      <input
                        aria-label="无风险利率百分比"
                        type="number"
                        min={-5}
                        max={20}
                        step={0.1}
                        value={riskFreePct}
                        className={inputClass + ' ml-2 w-24'}
                        onChange={event => setRiskFreePct(event.target.value)}
                      />
                    </label>
                  </div>
                </details>
                <Button onClick={() => void run()} disabled={running || selected.length < 2}>
                  {running ? '运行中…' : '运行优化'}
                </Button>
              </div>
              <p className="text-xs text-secondary">
                至少选择 2 个标的才能运行；方法选 max-sharpe 时，模式固定为最大夏普。
              </p>
            </div>
          )}
        </section>

        {runError !== null && (
          <ActionableError
            title="组合优化请求未通过校验"
            action="请按提示修改后重试：标的选 2–50 个且不重复；回测窗口 90–3650 日；无风险利率 -5%~20%。出错字段见下方技术详情。"
            error={runError}
          />
        )}

        {/* W4/W5 生效参数回显行（结果为空也保留）+ W8 一键回测入口（结果区右上）。 */}
        {result && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ParamEcho params={result.params} request={lastRequest} />
            {backtestEntry && (
              <Link className={buttonClass + ' inline-flex items-center gap-1.5'} to={backtestEntry.to} state={backtestEntry.state}>
                回测这组权重
              </Link>
            )}
          </div>
        )}

        {/* W6 退化分级：数据不足 / 参数非法 / 可降级 / 无解，固定文案 + reason 原文直出。 */}
        {result && !result.available && <DegradeNotice reason={result.reason} />}

        {available && result && (
          <>
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="结果概览">
              <ResultCard
                label="最优夏普"
                badge="max-sharpe 点"
                value={fixed(result.max_sharpe?.sharpe ?? 0)}
                unit="夏普比"
                subs={[
                  '年化收益 ' + pct(result.max_sharpe?.annual_return ?? 0),
                  '年化波动 ' + pct(result.max_sharpe?.volatility ?? 0),
                  // W7 指标瓷贴补齐 CVaR（响应缺字段时不渲染，不放假数）。
                  ...(typeof result.max_sharpe?.cvar === 'number' ? ['CVaR ' + pct(result.max_sharpe.cvar)] : []),
                ]}
                spark={<FrontierSpark frontier={frontier} />}
              />
              <ResultCard
                label="最小波动"
                badge="min-vol 对照点"
                value={pct(result.min_vol?.volatility ?? 0)}
                unit="年化波动"
                subs={['年化收益 ' + pct(result.min_vol?.annual_return ?? 0), '夏普 ' + fixed(result.min_vol?.sharpe ?? 0)]}
                spark={<FrontierSpark frontier={frontier} />}
              />
              <ResultCard
                label="有效前沿"
                badge={result.params.window_days + ' 日窗口'}
                value={String(frontier.length)}
                unit="个前沿点"
                subs={
                  frontier.length
                    ? [
                        '波动 ' + pct(frontierRange(frontier).volMin) + '–' + pct(frontierRange(frontier).volMax),
                        '收益 ' + pct(frontierRange(frontier).retMin) + '–' + pct(frontierRange(frontier).retMax),
                      ]
                    : []
                }
              />
              <ResultCard
                label="标的池"
                badge={'已选 ' + selected.length}
                value={String(pool.length)}
                unit="个可选标的"
                subs={['观察日 ' + (observations ?? '—'), '方法 ' + result.params.method]}
              />
            </section>

            {/* W7 四段式②：前沿图；0 点空态先行，不渲染空图。 */}
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="有效前沿">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">有效前沿：年化波动 vs 年化收益</h2>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  <span className="rounded border border-border px-1.5 py-0.5">{result.params.method}</span>
                  <span className="rounded border border-border px-1.5 py-0.5">mode {result.params.mode}</span>
                  <span className="rounded border border-border px-1.5 py-0.5">窗口 {result.params.window_days} 日</span>
                  <span className="rounded border border-border px-1.5 py-0.5">rf {pct(result.params.risk_free_rate)}</span>
                </div>
              </div>
              {frontier.length > 0 ? (
                <>
                  <FrontierChart frontier={frontier} randomPortfolios={result.random_portfolios} assetStats={result.asset_stats} />
                  <p className="text-xs text-secondary">
                    {'窗口 ' + result.params.window_days + ' 日，' + (observations ?? '—') + ' 交易日，背景散点为随机组合分布，方块为单个标的，权重合计 100%、不做空'}
                  </p>
                </>
              ) : (
                <p className="text-sm text-secondary">本次无有效前沿点（约束可能过紧），可放宽约束后重试。</p>
              )}
            </section>

            {/* task-79（spec §2.2 布局）：⑤情景对比 + 权重分配并排。 */}
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="情景对比">
              <h2 className="font-medium">情景对比：组合 vs 等权基准</h2>
              {/* 批次 2 状态矩阵 error 四要素。 */}
              <Notice
                error={scenarioQuery.error}
                loading={scenarioQuery.isLoading}
                subject="情景对比"
                stillWorks="结果四卡、有效前沿与权重分配不受影响"
                lastSuccess={scenarioDataEnd ?? undefined}
                onRetry={() => { void scenarioQuery.refetch() }}
              />
              {scenarioQuery.data && !scenarioQuery.data.available && (
                <p className="text-sm text-secondary" role="status">{scenarioQuery.data.reason}</p>
              )}
              {/* W7 空态先行：情景 0 行给带行动引导的一句，不留空白。 */}
              {scenarioQuery.data?.available && (scenarioQuery.data.scenarios ?? []).length === 0 && (
                <p className="text-sm text-secondary">本次情景无可用结果，可换窗口或换标的后重跑。</p>
              )}
              {scenarioQuery.data?.available && (scenarioQuery.data.scenarios ?? []).length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-secondary">
                        <th className="py-1 font-normal">情景</th>
                        <th className="py-1 font-normal">窗口 / 冲击</th>
                        <th className="py-1 font-normal">组合 累计、回撤、波动</th>
                        <th className="py-1 font-normal">等权基准</th>
                        <th className="py-1 text-right font-normal">Δ 累计</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(scenarioQuery.data.scenarios ?? []).map((row, index) => {
                        const spec = scenarioQuery.data?.params?.scenarios?.[index]
                        if (row.skipped) {
                          // task-88：跳过行渲染「已跳过+原因」（含数据截止日），不留空行
                          return (
                            <tr key={row.name + index} className="border-t border-border/60">
                              <td className="py-1.5">
                                <span className="flex items-center gap-1.5">
                                  <span className="rounded border border-border px-1 py-0.5 text-[10px] text-secondary">{row.type}</span>
                                  <span className="font-medium">{row.name}</span>
                                </span>
                              </td>
                              <td className="py-1.5 text-secondary" colSpan={4}>
                                {'已跳过，' + (row.skip_reason || '数据不足')}
                              </td>
                            </tr>
                          )
                        }
                        const shock = row.type === 'shock' && spec?.type === 'shock' ? spec : null
                        const deltaPct = row.delta.cum_return * 100
                        return (
                          <tr key={row.name + index} className="border-t border-border/60">
                            <td className="py-1.5">
                              <span className="flex items-center gap-1.5">
                                <span className="rounded border border-border px-1 py-0.5 text-[10px] text-secondary">{row.type}</span>
                                <span className="font-medium">{row.name}</span>
                              </span>
                            </td>
                            <td className="py-1.5 tabular-nums">
                              {shock ? '单日一次性冲击（首日收益重写）' : row.window.start + ' → ' + row.window.end}
                            </td>
                            <td className="py-1.5 tabular-nums">{pct(row.portfolio.cum_return)}、{pct(row.portfolio.max_drawdown)}、{pct(row.portfolio.volatility)}</td>
                            <td className="py-1.5 tabular-nums text-secondary">{pct(row.benchmark.cum_return)}、{pct(row.benchmark.max_drawdown)}、{pct(row.benchmark.volatility)}</td>
                            <td className={'py-1.5 text-right tabular-nums ' + (row.delta.cum_return > 0 ? 'text-bull' : row.delta.cum_return < 0 ? 'text-bear' : 'text-secondary')}>
                              {(deltaPct > 0 ? '+' : '') + deltaPct.toFixed(1)}pp
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-xs text-secondary">
                {'被测组合为你选定的权重，窗口 ' + result.params.start + ' → ' + result.params.end + '，对照为同窗口等权组合'
                  + (scenarioQuery.data?.note ? '，' + scenarioQuery.data.note : '')}
              </p>
            </section>
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="权重分配">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">权重分配</h2>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  <span className="rounded border border-border px-1.5 py-0.5">权重和=1，不允许做空</span>
                  <span className="rounded border border-border px-1.5 py-0.5">按{result.params.mode === 'min-vol' ? '最小波动' : '最大夏普'}点求解</span>
                </div>
              </div>
              {/* W7 空态先行：0 行给「本次无合格组合 + 放宽约束」，不渲染空表。 */}
              {weightEntries.length > 0 ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary">
                      <th className="py-1 font-normal">标的</th>
                      <th className="py-1 text-right font-normal">权重</th>
                    </tr>
                  </thead>
                  <tbody>
                    {weightEntries.map(([symbol, weight]) => (
                      <tr key={symbol} className="border-t border-border/60">
                        <td className="py-1.5 font-medium tabular-nums">
                          {symbolNames[symbol]
                            ? <span>{symbolNames[symbol]} <span className="text-xs font-normal text-secondary">{symbol}</span></span>
                            : symbol}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{pct(weight)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border font-medium">
                      <td className="py-1.5">合计</td>
                      <td className="py-1.5 text-right tabular-nums">{pct(weightSum)}</td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <p className="text-sm text-secondary">本次无合格组合，可放宽权重上下限后重试。</p>
              )}
            </section>
            </div>

          </>
        )}
        {/* 批次 2 九段骨架段 6/7/9：页底折叠区与下一步（常驻，页头「来源与口径」锚点可达）。 */}
        <div className="space-y-3">
          <details aria-label="解释与限制" className="rounded-lg border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">解释与限制</summary>
            <div className="mt-2 space-y-1 text-xs text-secondary">
              <p>结果按所选方法、窗口与约束求解；不可用时按数据不足、参数非法、可降级、无解四类给固定说明与动作。</p>
              {result?.note && <p>{result.note}</p>}
            </div>
          </details>
          <details id="page-sources" aria-label="来源与口径" className="rounded-lg border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">来源与口径</summary>
            <div className="mt-2 space-y-1 text-xs text-secondary">
              <p>标的池 {pool.length} 个标的（来自已发布日线）{result ? '；窗口 ' + result.params.start + ' → ' + result.params.end : ''}。</p>
              <p>{scenarioDataEnd ? '覆盖最后成功日 ' + scenarioDataEnd + '；' : ''}最后成功日以数据管理各数据集记录为准。</p>
              <details aria-label="技术细节">
                <summary className="cursor-pointer select-none">技术细节</summary>
                <p className="mt-0.5">多资产优化读取已发布日线（ResearchStore manifest daily[tushare]）；单资产优化读取策略引擎日线（repo daily[strategy]）。两套数据相互独立。</p>
              </details>
            </div>
          </details>
          {/* 九段骨架段 9：下一步（导出与核对覆盖；一键回测按方案 W8 落结果区右上，不重复）。 */}
          {result?.selected && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4" aria-label="下一步">
              <p className="text-xs text-secondary">权重可导出留档，或核对这组结果的数据覆盖。</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={exportWeights}>导出权重 CSV</Button>
                <Link className={buttonClass + ' inline-flex items-center gap-1.5'} to="/research/coverage">核对数据覆盖 ↗</Link>
              </div>
            </div>
          )}
        </div>
          </>
        )}
        {tab === 'single' && <SingleOptimize />}
      </div>
    </>
  )
}
