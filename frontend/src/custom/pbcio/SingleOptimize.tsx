// 单资产参数优化（task-74 Tab A / ux-opt-v2-spec.md §2.1）。
// POST /api/custom/pbcio/single/optimize —— S1 已随 #77 合入，字段对齐
// optimize-capability-design.md §2.2；结果区仅在响应到达后渲染，零占位、零假数据。
// 空态契约：200 + available=false → ②③④整块隐藏、原位只留 reason 一行（原文直出）；
// 422 结构性错误 → 配置区下 ActionableError 行；请求中 → 运行按钮 loading 禁重复提交。

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api, type DataStatus, type ResearchCandidate, type StrategyDetail } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { SingleOptimizePayload, SingleOptimizeResult } from '@/lib/pbcioTypes'
import {
  PRIMARY_OBJECTIVES,
  useParamSweep,
  StrategySelect,
  SweepParamList,
  CombosHint,
} from '@/pages/backtest/components/paramSweep'
import { ActionableError, Button, DegradeNotice, Notice, RewriteTag, buttonClass, inputClass } from './ui'

/** 同步 REST 护栏：>500 组合按契约改走 /optimize-robust/stream SSE（硬上限 2000 由后端把守）。 */
const SYNC_MAX_COMBINATIONS = 500
const OVERFIT_CODE_TOTAL = 7 // ux-opt-v2-spec.md §2.1④：overfit_warnings 7 码全集，未触发不显示
const COST_CHIPS = ['slippage 5.0 bps', 'fees 0.02%', 'holding_days 5', 'open_t+1']
const SPEC_HINT =
  '勾选参数并设置取值范围与步长，系统按网格逐组回测；同步运行最多 500 组，超出请增大步长或缩小范围。'

const PCT_METRICS = new Set(['annual_return', 'total_return', 'max_drawdown', 'mc_maxdd_p95'])

const pct = (value: number) => (value * 100).toFixed(2) + '%'
const fixed = (value: number) => value.toFixed(2)

function formatMetric(id: string, value: number | string | null | undefined): string {
  if (value == null || value === '') return '—'
  if (typeof value !== 'number') return String(value)
  if (PCT_METRICS.has(id)) return pct(value)
  // n_trades 等计数保持整数显示；比率类保留两位小数。
  return Number.isInteger(value) ? String(value) : fixed(value)
}

function bestParamsChips(params: Record<string, string | number | boolean | null> | null | undefined): string {
  if (!params) return ''
  return Object.entries(params).map(([key, value]) => key + '=' + String(value)).join('、')
}

function levelCls(level: string): string {
  if (level === 'error') return 'border-red-500/40 bg-red-500/10 text-red-400'
  if (level === 'warn' || level === 'warning') return 'border-amber-500/40 bg-amber-500/10 text-amber-400'
  return 'border-border text-secondary'
}

/** best_backtest 净值曲线（初始净值 100；equity_curve 元素 {date,value}）。 */
function EquityCurve({ points }: { points: { date: string; value: number }[] }) {
  if (points.length < 2) return null
  const width = 760
  const height = 212
  const padLeft = 52
  const padRight = 96
  const padTop = 18
  const padBottom = 30
  const values = points.map(point => point.value)
  const min = Math.min(100, ...values)
  const max = Math.max(100, ...values)
  const span = max - min || 1
  const x = (index: number) => padLeft + (index / (points.length - 1)) * (width - padLeft - padRight)
  const y = (value: number) => height - padBottom - ((value - min) / span) * (height - padTop - padBottom)
  const line = points.map((point, index) => x(index).toFixed(1) + ',' + y(point.value).toFixed(1)).join(' ')
  const last = values[values.length - 1]
  const totalReturn = (last / 100 - 1) * 100
  const ticks = [min, min + span / 2, max]
  return (
    <svg viewBox={'0 0 ' + width + ' ' + height} className="h-auto w-full" role="img"
      aria-label={'最优参数净值曲线：期初 100，期末 ' + last.toFixed(1)}>
      {ticks.map((tick, index) => (
        <g key={'y' + index}>
          <line x1={padLeft} y1={y(tick)} x2={width - padRight} y2={y(tick)} stroke="currentColor" strokeOpacity="0.12" />
          <text x={padLeft - 6} y={y(tick) + 4} textAnchor="end" fontSize="11" fill="currentColor" fillOpacity="0.6">{tick.toFixed(0)}</text>
        </g>
      ))}
      <line x1={padLeft} y1={y(100)} x2={width - padRight} y2={y(100)} stroke="currentColor" strokeOpacity="0.3" strokeDasharray="3 3" />
      <polyline points={line} fill="none" stroke="hsl(var(--accent))" strokeWidth="2" />
      <circle cx={x(points.length - 1)} cy={y(last)} r="4" fill="hsl(var(--accent))" />
      <text x={x(points.length - 1) + 8} y={y(last) - 6} fontSize="11" fill="hsl(var(--accent))">
        {'期末 ' + last.toFixed(1) + '，总收益 ' + (totalReturn >= 0 ? '+' : '') + totalReturn.toFixed(1) + '%'}
      </text>
      <text x={padLeft} y={height - padBottom + 16} fontSize="11" fill="currentColor" fillOpacity="0.6">{points[0].date}</text>
      <text x={width - padRight} y={height - padBottom + 16} textAnchor="end" fontSize="11" fill="currentColor" fillOpacity="0.6">
        {points[points.length - 1].date}
      </text>
    </svg>
  )
}

/**
 * W4/W5 生效参数回显行（单资产，结果区顶部紧凑徽标）：标的、策略、目标函数、窗口、
 * K 段、门槛与成本参数；窗口钳制、K 段自适应等被改写项逐条标出；结果为空也保留。
 */
function SingleParamEcho({ payload, objectiveLabel, rewrites }: {
  payload: SingleOptimizePayload
  objectiveLabel: string
  rewrites: string[]
}) {
  const constraints = payload.constraints ?? {}
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-secondary" aria-label="生效参数回显">
      <span className="font-medium text-foreground">生效参数</span>
      <span className="rounded border border-border px-1.5 py-0.5">{'标的 ' + payload.symbol}</span>
      <span className="rounded border border-border px-1.5 py-0.5">{'策略 ' + payload.strategy_id}</span>
      <span className="rounded border border-border px-1.5 py-0.5">{'目标函数 ' + objectiveLabel}</span>
      <span className="rounded border border-border px-1.5 py-0.5">
        {'窗口 ' + payload.window.start + ' → ' + payload.window.end}
      </span>
      {rewrites.map(item => <RewriteTag key={item} text={item} />)}
      <span className="rounded border border-border px-1.5 py-0.5">
        {'约束 K ' + String(constraints.k_segments ?? '—') + ' 段、门槛 min_trades ' + String(constraints.min_trades_total ?? '—')}
      </span>
      <span className="rounded border border-border px-1.5 py-0.5">{'成本 ' + COST_CHIPS.join('、')}</span>
    </div>
  )
}

/**
 * W8 一键回测入口（单资产）：最优参数与窗口经 URL 参数带往现有回测页，
 * 并借回测页既有「载入复测」入参（router state loadCandidate）回填策略、参数、标的与窗口；
 * 回测页本体零改动。
 */
function backtestChampionEntry(payload: SingleOptimizePayload, bestParams: Record<string, string | number | boolean | null>): {
  to: string
  state: { loadCandidate: ResearchCandidate }
} {
  const search = new URLSearchParams({
    tab: 'strategy',
    from: 'optimize-single',
    symbols: payload.symbol,
    strategy_id: payload.strategy_id,
    window_start: payload.window.start,
    window_end: payload.window.end,
  })
  return {
    to: '/backtest?' + search.toString(),
    state: {
      loadCandidate: {
        id: 'optimize-champion',
        kind: 'strategy',
        name: '单资产优化最优参数（' + payload.symbol + '）',
        source_id: 'research.optimize.single',
        config: {
          strategy_id: payload.strategy_id,
          symbols: payload.symbol,
          start: payload.window.start,
          end: payload.window.end,
          params: bestParams,
        },
        metrics: {},
        data_as_of: payload.window.end,
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    },
  }
}

export function SingleOptimize() {
  const strategiesQuery = useQuery({ queryKey: QK.strategyList(), queryFn: () => api.strategyList() })
  const strategies: StrategyDetail[] = strategiesQuery.data?.strategies ?? []
  const sweep = useParamSweep(strategies)
  const [symbol, setSymbol] = useState('')
  // objective 默认值跟 schema / 引擎默认（optimizer.py:43 sortino）
  const [objective, setObjective] = useState('sortino')
  const [start, setStart] = useState('2022-01-01')
  const [end, setEnd] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }))
  const [kSegments, setKSegments] = useState(4)
  const [minTrades, setMinTrades] = useState(30)
  const [result, setResult] = useState<SingleOptimizeResult | null>(null)
  const [runError, setRunError] = useState<unknown>(null)
  const [running, setRunning] = useState(false)
  // W4：本次实际发出的请求与被改写项（窗口钳制、K 段自适应），供生效参数回显。
  const [lastRequest, setLastRequest] = useState<SingleOptimizePayload | null>(null)
  const [rewrites, setRewrites] = useState<string[]>([])

  const trimmed = symbol.trim()
  const hasComma = trimmed.includes(',')
  // 标的名提示：键入代码即经 instruments 名称接口解析（不硬编码），查不到静默回退纯代码。
  const symbolNameQuery = useQuery({
    queryKey: QK.instrumentNames(trimmed ? [trimmed] : []),
    queryFn: () => api.instrumentNames([trimmed]),
    enabled: !!trimmed && !hasComma,
    staleTime: 300_000,
  })
  const symbolName = symbolNameQuery.data?.names?.[trimmed] || ''
  const combos = sweep.combos
  const blocked =
    running || !trimmed || hasComma || !sweep.strategyId || !!sweep.gridError ||
    combos === 0 || combos > SYNC_MAX_COMBINATIONS

  const run = async () => {
    setRunning(true)
    setRunError(null)
    // task-87/88：窗口钳到已发布日K的实际范围（enriched 优先、daily 兜底），
    // 并按窗口长度自适应 K 段——每段至少约 182 个自然日，给指标预热与首个
    // 信号留出空间（后端 K_SEGMENTS_MIN=2；1 年数据跑 k=4 会让首段零信号、全表失败）。
    let effStart = start
    let effEnd = end
    try {
      const status: DataStatus = await api.dataStatus()
      const range = status.enriched ?? status.daily
      if (range?.earliest_date && range?.latest_date) {
        const clampStart = start < range.earliest_date ? range.earliest_date : start
        const clampEnd = end > range.latest_date ? range.latest_date : end
        if (clampStart <= clampEnd) {
          effStart = clampStart
          effEnd = clampEnd
        }
      }
    } catch {
      // 数据状态取不到时不钳制，由后端按契约回 200 + available=false。
    }
    const spanDays = (Date.parse(effEnd) - Date.parse(effStart)) / 86_400_000
    const effK = spanDays > 0 ? Math.min(kSegments, Math.max(2, Math.floor(spanDays / 182))) : kSegments
    // W4 被改写参数标出：窗口钳制、K 段自适应逐条记录。
    const rewriteNotes: string[] = []
    if (effStart !== start || effEnd !== end) rewriteNotes.push('窗口已钳制到数据范围')
    if (effK !== kSegments) rewriteNotes.push('K 段按窗口长度自适应')
    setRewrites(rewriteNotes)
    if (effStart !== start) setStart(effStart)
    if (effEnd !== end) setEnd(effEnd)
    if (effK !== kSegments) setKSegments(effK)
    const payload: SingleOptimizePayload = {
      symbol: trimmed,
      strategy_id: sweep.strategyId,
      param_grid: sweep.buildGrid(),
      objective,
      window: { start: effStart, end: effEnd },
      constraints: {
        min_trades_total: minTrades,
        k_segments: effK,
        backtest_kwargs: { slippage_bps: 5.0, fees_pct: 0.0002, holding_days: 5, matching: 'open_t+1' },
      },
      include_curve: true,
    }
    try {
      setLastRequest(payload)
      setResult(await api.pbcioSingleOptimize(payload))
    } catch (error) {
      setResult(null)
      setRunError(error)
    } finally {
      setRunning(false)
    }
  }

  const rows = (result?.results ?? []).slice(0, 5)
  const paramKeys = Object.keys(result?.best_params ?? rows[0]?.params ?? {})
  const activeObjective = result?.objective ?? objective
  const objectiveLabel = PRIMARY_OBJECTIVES.find(item => item.id === activeObjective)?.label ?? activeObjective
  const warnings = result?.overfit_warnings ?? []
  const curve = result?.best_backtest?.equity_curve ?? []
  const chipsBest = bestParamsChips(result?.best_params)
  // W8：一键回测入口（最优参数 + 窗口 → 现有回测页）。
  const championEntry = result?.available && result.best_params && lastRequest
    ? backtestChampionEntry(lastRequest, result.best_params)
    : null
  const comboCls = combos > SYNC_MAX_COMBINATIONS
    ? 'border-red-500/40 bg-red-500/10 text-red-400'
    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'

  return (
    <div className="space-y-5">
      <section className="space-y-3 rounded-lg border border-border p-4" aria-label="参数空间配置">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">参数空间配置</h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-secondary">
            <span className="rounded border border-border px-1.5 py-0.5">
              单标的（禁逗号），参数组合同步运行最多 500 组
            </span>
            <span className="rounded border border-border px-1.5 py-0.5">{running ? '运行中' : '等待运行'}</span>
          </div>
        </div>
        <Notice error={strategiesQuery.error} loading={strategiesQuery.isLoading} />
        {/* W1：输入三组分区（标的 / 方法 / 窗口），K 段与 min_trades 收「更多参数」折叠；控件与字段一个不删。 */}
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <div className="mb-1 text-xs text-secondary">标的</div>
            <input
              aria-label="单资产标的"
              value={symbol}
              placeholder="600519.SH"
              className={inputClass + ' w-44'}
              onChange={event => setSymbol(event.target.value)}
            />
            {symbolName && <p className="mt-1 text-xs text-secondary">{symbolName}</p>}
          </div>
          <div>
            <div className="mb-1 text-xs text-secondary">方法</div>
            <div className="flex items-center gap-3">
              <span className="inline-block w-48 align-middle">
                <StrategySelect strategies={strategies} value={sweep.strategyId} onChange={sweep.selectStrategy} />
              </span>
              <select
                aria-label="优化目标"
                value={objective}
                className={inputClass}
                onChange={event => setObjective(event.target.value)}
              >
                {PRIMARY_OBJECTIVES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-secondary">窗口</div>
            <div className="flex items-center">
              <input
                aria-label="窗口起始"
                type="date"
                value={start}
                className={inputClass + ' w-40'}
                onChange={event => setStart(event.target.value)}
              />
              <span className="mx-1 text-secondary">→</span>
              <input
                aria-label="窗口结束"
                type="date"
                value={end}
                className={inputClass + ' w-40'}
                onChange={event => setEnd(event.target.value)}
              />
            </div>
          </div>
          <details className="min-w-0">
            <summary className="cursor-pointer select-none text-xs text-secondary">更多参数</summary>
            <div className="mt-2 flex flex-wrap items-end gap-4">
              <label className="text-sm">
                K 段
                <input
                  aria-label="K 段"
                  type="number"
                  min={1}
                  value={kSegments}
                  className={inputClass + ' ml-2 w-16'}
                  onChange={event => setKSegments(Number(event.target.value))}
                />
              </label>
              <label className="text-sm">
                min_trades
                <input
                  aria-label="最小交易数"
                  type="number"
                  min={0}
                  value={minTrades}
                  className={inputClass + ' ml-2 w-24'}
                  onChange={event => setMinTrades(Number(event.target.value))}
                />
              </label>
            </div>
          </details>
          <Button onClick={() => void run()} disabled={blocked}>{running ? '运行中…' : '运行优化'}</Button>
        </div>
        {hasComma && <p className="text-xs text-red-400">单标的（禁逗号）：请只填一个代码。</p>}
        {sweep.strategyId !== '' && (
          <div className="space-y-2">
            <SweepParamList
              params={sweep.params}
              sweeps={sweep.sweeps}
              updateSweep={sweep.updateSweep}
              hiddenLabels={sweep.hiddenParamLabels}
            />
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className={'rounded-full border px-2 py-0.5 tabular-nums ' + comboCls}>
                组合数 {combos} / {SYNC_MAX_COMBINATIONS}
              </span>
              {COST_CHIPS.map(chip => (
                <span key={chip} className="rounded border border-border px-1.5 py-0.5 text-secondary">{chip}</span>
              ))}
            </div>
            <CombosHint show combos={combos} gridError={sweep.gridError} />
            {combos > SYNC_MAX_COMBINATIONS && (
              <p className="text-xs text-red-400">
                超过 {SYNC_MAX_COMBINATIONS} 组合：请增大步长或缩小范围后再运行。
              </p>
            )}
          </div>
        )}
        <p className="text-xs text-secondary">{SPEC_HINT}</p>
      </section>

      {runError !== null && (
        <ActionableError
          title="单资产参数优化请求未通过校验"
          action="请按提示修改后重试：标的只填一个代码（不含逗号）；目标函数从下拉中选择；窗口开始早于结束且为有效日期；参数网格非空且取值在允许范围内。出错字段见下方技术详情。"
          error={runError}
        />
      )}

      {/* W4 生效参数回显行（结果为空也保留）+ W8 一键回测入口（结果区右上）。 */}
      {result !== null && lastRequest !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SingleParamEcho
            payload={lastRequest}
            objectiveLabel={PRIMARY_OBJECTIVES.find(item => item.id === lastRequest.objective)?.label ?? lastRequest.objective}
            rewrites={rewrites}
          />
          {championEntry && (
            <Link className={buttonClass + ' inline-flex items-center gap-1.5'} to={championEntry.to} state={championEntry.state}>
              回测最优参数
            </Link>
          )}
        </div>
      )}

      {/* W6 退化分级：数据不足 / 参数非法 / 可降级 / 无解，固定文案 + reason 原文直出。 */}
      {result !== null && !result.available && <DegradeNotice reason={result.reason} />}

      {result !== null && result.available && (
        <>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="结果排名">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">结果排名：top {rows.length} / {result.n_combinations ?? '—'} 组合</h2>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  {chipsBest && <span className="rounded border border-border px-1.5 py-0.5">最优参数 {chipsBest}</span>}
                  <span className="rounded border border-border px-1.5 py-0.5">
                    最优得分 {objectiveLabel} {formatMetric(activeObjective, result.best_score ?? null)}
                  </span>
                  <span className="rounded border border-border px-1.5 py-0.5">
                    已完成 {result.n_completed ?? rows.length}/{result.n_combinations ?? '—'} 组
                  </span>
                </div>
              </div>
              <p className="text-xs text-secondary">按目标函数降序展示前 5 名；单组失败不影响其余组合排名。</p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary">
                      <th className="py-1 font-normal">#</th>
                      {paramKeys.map(key => <th key={key} className="py-1 text-right font-normal">{key}</th>)}
                      <th className="py-1 text-right font-normal">{objectiveLabel}</th>
                      <th className="py-1 text-right font-normal">年化</th>
                      <th className="py-1 text-right font-normal">回撤</th>
                      <th className="py-1 text-right font-normal">n_trades</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={row.rank ?? index} className={`border-t border-border/60${index === 0 ? ' bg-accent/10' : ''}`}>
                        <td className="py-1.5 tabular-nums">{row.rank ?? index + 1}</td>
                        {paramKeys.map(key => (
                          <td key={key} className="py-1.5 text-right tabular-nums">{String(row.params?.[key] ?? '—')}</td>
                        ))}
                        <td className="py-1.5 text-right tabular-nums">{formatMetric(activeObjective, row.objective_raw)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatMetric('annual_return', row.stats?.annual_return)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatMetric('max_drawdown', row.stats?.max_drawdown)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatMetric('n_trades', row.stats?.n_trades)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {warnings.length > 0 && (
              <section className="space-y-3 rounded-lg border border-border p-4" aria-label="过拟合警示">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-medium">过拟合警示</h2>
                  <span className="rounded border border-border px-1.5 py-0.5 text-xs text-secondary">
                    {warnings.length} 项触发，共 {OVERFIT_CODE_TOTAL} 类
                  </span>
                </div>
                <ul className="space-y-2">
                  {warnings.map(warning => (
                    <li key={warning.code} className="flex flex-wrap items-baseline gap-2 text-sm">
                      <span className={'rounded border px-1.5 py-0.5 text-[11px] ' + levelCls(warning.level)}>{warning.level}</span>
                      <span className="font-medium">{warning.code}</span>
                      <span className="text-secondary">{warning.message}</span>
                      {warning.evidence && <span className="text-xs text-muted">{warning.evidence}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          {curve.length >= 2 && (
            <section className="space-y-3 rounded-lg border border-border p-4" aria-label="最优参数净值曲线">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">最优参数净值曲线</h2>
                <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
                  {chipsBest && <span className="rounded border border-border px-1.5 py-0.5">最优参数 {chipsBest}</span>}
                  <span className="rounded border border-border px-1.5 py-0.5">策略引擎日线</span>
                </div>
              </div>
              <p className="text-xs text-secondary">
                数据来源：策略引擎日线，窗口 {start} → {end}，初始净值 100
              </p>
              <EquityCurve points={curve} />
            </section>
          )}

        </>
      )}
      {/* 批次 2 九段骨架段 7：页底「来源与口径」折叠常驻（页头锚点可达；原结果区「来源与覆盖」内容归位于此）。 */}
      <details id="page-sources" aria-label="来源与口径" className="rounded-lg border border-border p-4">
        <summary className="cursor-pointer text-sm font-medium">来源与口径</summary>
        <div className="mt-2 space-y-1 text-xs text-secondary">
          <p>同步运行（≤{SYNC_MAX_COMBINATIONS} 组合），数据来源：策略引擎日线。</p>
          {result?.note && <p>{result.note}</p>}
        </div>
      </details>
    </div>
  )
}
