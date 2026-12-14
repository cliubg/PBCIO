// 组合优化（task-42）：POST /api/custom/pbcio/portfolio/optimize 只读求解。
// 空态按 ux-visual/optimize-plan.md §6：available=false → 结果区（四卡/前沿/权重）
// 整块隐藏、原位只留一行 reason（原文直出）；结构性错误 422 → 配置区下 error 行。
// 页面零假数据：四卡/图表/权重全部取自本次 API 响应，标的池来自 GET /portfolio/symbols。

import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { PortfolioAssetStat, PortfolioFrontierPoint, PortfolioOptimizePayload, PortfolioOptimizeResult, PortfolioRandomPoint, PortfolioScenarioSpec } from '@/lib/pbcioTypes'
import { ActionableError, Button, Notice, ResearchHeader, Tabs, inputClass } from './ui'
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
      <polyline points={points} fill="none" stroke="#3B82F6" strokeWidth="2" vectorEffect="non-scaling-stroke" />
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
        <circle key={'cloud' + index} data-layer="cloud" cx={x(point.volatility)} cy={y(point.return)} r="2" fill="#93C5FD" opacity="0.6" />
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
          fill="#111827"
        >
          <title>{item.code + ' · 波动 ' + pct(item.stat.volatility as number) + ' · 收益 ' + pct(item.stat.annual_return as number)}</title>
        </rect>
      ))}
      <polyline points={line} fill="none" stroke="#3B82F6" strokeWidth="2" />
      <circle cx={x(best.volatility)} cy={y(best.return)} r="4" fill="#3B82F6" />
      <text x={x(best.volatility) + 8} y={y(best.return) - 6} fontSize="11" fill="#3B82F6" stroke="#fff" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">{'最优夏普 ' + fixed(best.sharpe)}</text>
      <circle cx={x(leanest.volatility)} cy={y(leanest.return)} r="4" fill="#94A3B8" />
      <text x={x(leanest.volatility) + 8} y={y(leanest.return) + 16} fontSize="11" fill="currentColor" fillOpacity="0.7" stroke="#fff" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">{'最小波动 ' + pct(leanest.volatility)}</text>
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
  const [selected, setSelected] = useState<string[]>([])
  const [method, setMethod] = useState<'max-sharpe' | 'frontier'>('max-sharpe')
  const [mode, setMode] = useState<'max-sharpe' | 'min-vol'>('max-sharpe')
  const [windowDays, setWindowDays] = useState(1095)
  const [riskFreePct, setRiskFreePct] = useState('4.50')
  const [result, setResult] = useState<PortfolioOptimizeResult | null>(null)
  const [runError, setRunError] = useState<unknown>(null)
  const [running, setRunning] = useState(false)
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

  return (
    <>
      <ResearchHeader
        title="组合优化"
        path="策略研究 / 组合优化"
        // task-51: 后端 research.optimize 只读注册(allowlist 空集);
        // /portfolio/optimize 为幂等计算、无既有动作 spec → action_ids 维持 []。
        context={{ page_id: 'research.optimize', action_ids: [], domain: '策略研究', dataset: 'daily' }}
      />
      <div className="pbcio-body space-y-5">
        {/* task-74 chrome（ux-opt-v2-spec §2.0）：改动说明条 + 数据说明 + 双模式 Tab + 数据域隔离提示。 */}
        <div className="rounded-lg border border-accent/40 bg-accent/5 p-3 text-xs">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="font-medium text-foreground">
                组合优化 · {tab === 'single' ? '单资产参数优化' : '多资产组合优化'}
              </p>
              <p className="text-secondary">
                {tab === 'single'
                  ? '新增 双模式 Tab + ①参数空间配置 ②结果排名 ③best 曲线 ④过拟合警示（7 码） · POST /single/optimize（S1 已上线 #77 · 对齐 §2.2 · schema 待接） · available=false → ②③④隐藏只留原因行 · 不含 AI 簇/数据管理挂点'
                  : '新增 双模式 Tab；③散点层（组合云 random_portfolios + 单资产点 asset_stats）与⑤情景对比（POST /portfolio/scenario 预设 3 条）已接线（P3a/P3b 已上线 #82） · v1 四段沿用（配置/四卡/前沿/权重） · 对齐 §3 · 不含 AI 簇/数据管理挂点'}
              </p>
            </div>
            <span className="rounded border border-border px-1.5 py-0.5 text-secondary">规格 ux-opt-v2-spec.md</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-secondary">
          <span className="rounded border border-border px-1.5 py-0.5">示例数据</span>
          <span>
            本页零示例数据位：四卡/前沿/权重/散点云与资产点取自本次 /portfolio/optimize 响应真值；情景三行取自 POST /portfolio/scenario 响应真值（P3a/P3b 已上线 #82）；单资产结果取自 POST /single/optimize 响应（S1 已上线，响应到达前结果区不渲染）；两套数据域禁止混用。
          </span>
        </div>
        <Tabs
          value={tab}
          choices={[['single', '单资产参数优化'], ['multi', '多资产组合优化']]}
          onChange={next => setTab(next as 'single' | 'multi')}
        />
        <p className="text-xs text-secondary">
          同一路由 /research/optimize 双模式 Tab；数据域不相同——单=repo daily[strategy 引擎]，多=ResearchStore manifest daily[tushare]，禁止混用。
        </p>
        {tab === 'multi' && (
          <>
        <section className="space-y-3 rounded-lg border border-border p-4" aria-label="优化配置">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="font-medium">优化配置</h2>
              <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-secondary">v1 沿用</span>
            </div>
            <span className="text-xs text-secondary">POST /api/custom/pbcio/portfolio/optimize · assets 2-50 · window 90-3650 · rf 默认 4.50%</span>
          </div>
          <Notice
            error={symbolsQuery.error}
            loading={symbolsQuery.isLoading}
            onRetry={() => { void symbolsQuery.refetch() }}
          />
          {pool.length > 0 && (
            <div className="space-y-3">
              <div>
                <div className="mb-1.5 text-xs text-secondary">标的池（{pool.length} 个 · 已选 {selected.length}）</div>
                <div className="flex flex-wrap gap-1.5">
                  {pool.map(symbol => {
                    const on = selected.includes(symbol)
                    return (
                      <button
                        key={symbol}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleSymbol(symbol)}
                        className={
                          'rounded-md border px-2 py-1 text-xs tabular-nums transition-colors ' +
                          (on ? 'border-accent bg-accent/10 text-accent' : 'border-border text-secondary hover:border-accent hover:text-accent')
                        }
                      >
                        {symbol}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-4">
                <label className="text-sm">
                  方法
                  <select
                    aria-label="优化方法"
                    value={method}
                    className={inputClass + ' ml-2'}
                    onChange={event => setMethod(event.target.value as 'max-sharpe' | 'frontier')}
                  >
                    <option value="max-sharpe">max-sharpe 最大夏普</option>
                    <option value="frontier">frontier 前沿点</option>
                  </select>
                </label>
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
                  窗口
                  <select
                    aria-label="优化窗口"
                    value={windowDays}
                    className={inputClass + ' ml-2'}
                    onChange={event => setWindowDays(Number(event.target.value))}
                  >
                    {WINDOWS.map(item => <option key={item.days} value={item.days}>{item.label}</option>)}
                  </select>
                </label>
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
                <Button onClick={() => void run()} disabled={running || selected.length < 2}>
                  {running ? '运行中…' : '运行优化'}
                </Button>
              </div>
              <p className="text-xs text-secondary">
                至少选择 2 个标的才可运行；method=max-sharpe 时模式固定为 max-sharpe；数据不足或标的不在池 → available=false + reason（结构性错误才 422）。
              </p>
            </div>
          )}
        </section>

        {runError !== null && (
          <ActionableError
            title="组合优化请求未通过校验"
            action="请检查入参（标的 2-50、窗口 90-3650、权重 0-1、rf -5%~20%）后重试。"
            error={runError}
          />
        )}

        {result && !result.available && (
          <p className="rounded-lg border border-border p-3 text-sm text-secondary" role="status">{result.reason}</p>
        )}

        {available && result && (
          <>
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="结果概览">
              <ResultCard
                label="最优夏普"
                badge="max-sharpe 点"
                value={fixed(result.max_sharpe?.sharpe ?? 0)}
                unit="夏普比"
                subs={['年化收益 ' + pct(result.max_sharpe?.annual_return ?? 0), '年化波动 ' + pct(result.max_sharpe?.volatility ?? 0)]}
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
                note="daily[tushare] · manifest 派生"
              />
            </section>

            {frontier.length > 0 && (
              <section className="space-y-3 rounded-lg border border-border p-4" aria-label="有效前沿">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">有效前沿 · 年化波动 vs 年化收益</h2>
                    <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent">③ 散点层 · P3a</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                    <span className="rounded border border-border px-1.5 py-0.5">{result.params.method}</span>
                    <span className="rounded border border-border px-1.5 py-0.5">mode {result.params.mode}</span>
                    <span className="rounded border border-border px-1.5 py-0.5">窗口 {result.params.window_days} 日</span>
                    <span className="rounded border border-border px-1.5 py-0.5">rf {pct(result.params.risk_free_rate)}</span>
                  </div>
                </div>
                <FrontierChart frontier={frontier} randomPortfolios={result.random_portfolios} assetStats={result.asset_stats} />
                <p className="text-xs text-secondary">
                  {'来源 daily[' + result.params.source + '] · 窗口 ' + result.params.window_days + ' 日 · ' + (observations ?? '—') + ' 交易日 · 组合云=Dirichlet 采样降采样（P3a 透出，仅分布背景）· 单资产点=asset_stats 补收益/波动（P3a）· 权重和=1 不做空'}
                </p>
                <p className="text-xs text-secondary">{result.note}</p>
              </section>
            )}

            {/* task-79（spec §2.2 布局）：⑤情景对比 + 权重分配并排。 */}
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="情景对比">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">情景对比 · 组合 vs 等权基准</h2>
                  <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent">新增 ⑤</span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  <span className="rounded border border-border px-1.5 py-0.5">scenario ≤ 10</span>
                  <span className="rounded border border-border px-1.5 py-0.5">窗口 ≥ 20 交易日</span>
                </div>
              </div>
              <Notice
                error={scenarioQuery.error}
                loading={scenarioQuery.isLoading}
                onRetry={() => { void scenarioQuery.refetch() }}
              />
              {scenarioQuery.data && !scenarioQuery.data.available && (
                <p className="text-sm text-secondary" role="status">{scenarioQuery.data.reason}</p>
              )}
              {scenarioQuery.data?.available && (scenarioQuery.data.scenarios ?? []).length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-secondary">
                        <th className="py-1 font-normal">情景</th>
                        <th className="py-1 font-normal">窗口 / 冲击</th>
                        <th className="py-1 font-normal">组合 累计·回撤·波动</th>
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
                                {'已跳过 · ' + (row.skip_reason || '数据不足')}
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
                            <td className="py-1.5 tabular-nums">{pct(row.portfolio.cum_return)} · {pct(row.portfolio.max_drawdown)} · {pct(row.portfolio.volatility)}</td>
                            <td className="py-1.5 tabular-nums text-secondary">{pct(row.benchmark.cum_return)} · {pct(row.benchmark.max_drawdown)} · {pct(row.benchmark.volatility)}</td>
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
                {'被测组合=selected · 窗口须落数据首末日（' + result.params.start + '→' + result.params.end + '）· POST /portfolio/scenario · 等权基准=同窗口等权'
                  + (scenarioQuery.data?.note ? ' · ' + scenarioQuery.data.note : '')}
              </p>
            </section>
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="权重分配">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">权重分配</h2>
                  <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-secondary">v1 沿用</span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  <span className="rounded border border-border px-1.5 py-0.5">权重和=1 · 不允许做空</span>
                  <span className="rounded border border-border px-1.5 py-0.5">selected：{result.params.mode} 点</span>
                </div>
              </div>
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
                      <td className="py-1.5 font-medium tabular-nums">{symbol}</td>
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
            </section>
            </div>

            <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4" aria-label="来源与覆盖">
              <div className="space-y-1 text-xs text-secondary">
                <p className="text-sm font-medium text-foreground">来源与覆盖</p>
                <p>{result.note}</p>
                <p>标的池 {pool.length} 个标的，manifest 派生（daily[tushare]）；窗口 {result.params.start} → {result.params.end}。</p>
              </div>
              <Button onClick={exportWeights} disabled={!result.selected}>导出权重 CSV</Button>
            </section>
          </>
        )}
          </>
        )}
        {tab === 'single' && <SingleOptimize />}
      </div>
    </>
  )
}
