// @vitest-environment jsdom
// task-74 Tab A 单资产参数优化（SingleOptimize）单测：
// ① 表单契约（objective 默认 sortino / 仅 PRIMARY_OBJECTIVES / K 段 / min_trades / 未选策略禁用）
// ② 组合数护栏（未勾参数提示 / 勾选后组合数 / 标的含逗号禁用）
// ③ available=false → ②③④整块隐藏、原位只留 reason 一行
// ④ 422 结构性错误 → 配置区下 error 行
// ⑤ available=true → 结果排名表 / 过拟合警示 / 净值曲线按契约渲染（真值 mock，零假数据）
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type DataStatus, type StrategyDetail } from '@/lib/api'
import type { SingleOptimizeResult } from '@/lib/pbcioTypes'
import { SingleOptimize } from './SingleOptimize'

const STRATEGY: StrategyDetail = {
  id: 'ma_cross',
  name: 'ma_cross·均线交叉',
  description: '',
  tags: [],
  source: 'custom',
  execution_backend: 'polars_expr',
  asset_types: ['stock'],
  timeframes: ['1d'],
  version: '1',
  basic_filter: {},
  params: [
    { id: 'fast', label: 'fast', type: 'int', default: 10, min: 1, max: 100, step: 1 },
    { id: 'slow', label: 'slow', type: 'int', default: 60, min: 2, max: 500, step: 1 },
  ],
  params_defaults: {},
  scoring: {},
  scoring_directions: {},
  entry_signals: [],
  exit_signals: [],
  minute_exit_trigger_supported_signals: [],
  stop_loss: null,
  take_profit: null,
  trailing_stop: null,
  trailing_take_profit_activate: null,
  trailing_take_profit_drawdown: null,
  max_hold_days: null,
  order_by: 'date',
  descending: false,
  limit: 0,
}

function fullSingleResult(): SingleOptimizeResult {
  const equity_curve = Array.from({ length: 30 }, (_, i) => ({
    date: '2024-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'),
    value: 100 + i * 4.7,
  }))
  return {
    available: true,
    reason: null,
    objective: 'sharpe',
    direction: 'higher',
    best_params: { fast: 10, slow: 120 },
    best_score: 1.16,
    results: [
      { rank: 1, params: { fast: 10, slow: 120 }, objective_raw: 1.16, stats: { sharpe: 1.16, annual_return: 0.186, max_drawdown: -0.187, n_trades: 84 } },
      { rank: 2, params: { fast: 15, slow: 120 }, objective_raw: 1.08, stats: { sharpe: 1.08, annual_return: 0.172, max_drawdown: -0.164, n_trades: 76 } },
    ],
    n_completed: 18,
    n_combinations: 18,
    best_backtest: { stats: {}, equity_curve },
    overfit_warnings: [{ code: 'narrow_peak', level: 'warn', message: '最优邻域塌陷', evidence: '邻域得分衰减 38%' }],
    note: '窗口 2022-01-04 → 2026-12-13 · repo daily[strategy]',
  }
}

let root: Root
let host: HTMLDivElement
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  vi.spyOn(api, 'strategyList').mockResolvedValue({ strategies: [STRATEGY] })
  vi.spyOn(api, 'pbcioSingleOptimize').mockResolvedValue({ available: true, reason: null })
  // 默认无数据范围可钳（enriched/daily 皆空）→ 走原窗口，保持既有用例语义不变。
  vi.spyOn(api, 'dataStatus').mockResolvedValue({ stats_pending: false } as DataStatus)
  // 热修3：标的名提示走 instruments 名称接口（不硬编码），查不到回退纯代码。
  vi.spyOn(api, 'instrumentNames').mockResolvedValue({ names: { '600519.SH': '贵州茅台' } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

async function render() {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter><SingleOptimize /></MemoryRouter>
    </QueryClientProvider>,
  ))
}

/** 等到条件成立：react-query 与 run() 的微任务需要多拍 flush。 */
async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await act(async () => { await Promise.resolve() })
  }
  throw new Error('等待超时: ' + label)
}

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find(item => (item.textContent || '').includes(text))
  if (!found) throw new Error('未找到按钮: ' + text)
  return found
}

function selectByLabel(label: string): HTMLSelectElement {
  const found = host.querySelector('select[aria-label="' + label + '"]') as HTMLSelectElement | null
  if (!found) throw new Error('未找到下拉框: ' + label)
  return found
}

function inputByLabel(label: string): HTMLInputElement {
  const found = host.querySelector('input[aria-label="' + label + '"]') as HTMLInputElement | null
  if (!found) throw new Error('未找到输入框: ' + label)
  return found
}

/**
 * 文本框赋值：React 的 value tracker 会吞掉实例级 input.value= 赋值，
 * 必须走原型 setter 绕过，再派发 input 事件（仓库既有惯例）。
 */
async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function chooseStrategy() {
  await until(() => {
    const select = host.querySelector('select[aria-label="选择策略"]') as HTMLSelectElement | null
    return !!select && Array.from(select.options).some(option => option.value === 'ma_cross')
  }, '策略列表')
  const select = selectByLabel('选择策略')
  await act(async () => { select.value = 'ma_cross'; select.dispatchEvent(new Event('change', { bubbles: true })) })
}

/** 选策略 → 勾 fast → 填标的 → 运行。 */
async function setupAndRun() {
  await chooseStrategy()
  const checkbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement
  await act(async () => checkbox.click())
  const symbol = inputByLabel('单资产标的')
  await setInput(symbol, '600519.SH')
  await until(() => !buttonByText('运行优化').hasAttribute('disabled'), '运行按钮可用')
  await act(async () => buttonByText('运行优化').click())
}

it('表单契约：objective 默认 sortino 且仅 PRIMARY_OBJECTIVES，K 段 4、min_trades 30、未选策略禁用运行', async () => {
  await render()
  const objective = selectByLabel('优化目标')
  expect(objective.value).toBe('sortino')
  const ids = Array.from(objective.options).map(option => option.value)
  expect(ids).toContain('sortino')
  expect(ids).toContain('sharpe')
  expect(ids).not.toContain('win_rate')
  expect(ids).not.toContain('avg_holding_days')
  expect(inputByLabel('K 段').value).toBe('4')
  expect(inputByLabel('最小交易数').value).toBe('30')
  expect(host.textContent).toContain('单标的（禁逗号）')
  expect(host.textContent).toContain('同步运行最多 500 组')
  expect(host.textContent).not.toContain('POST /api')
  expect(buttonByText('运行优化').hasAttribute('disabled')).toBe(true)
})

it('热修3：键入标的即显示解析名称，查不到名称不显示', async () => {
  await render()
  const symbol = inputByLabel('单资产标的')
  await act(async () => setInput(symbol, '600519.SH'))
  await until(() => (host.textContent || '').includes('贵州茅台'), '标的名称提示')
  expect(host.textContent).toContain('贵州茅台')
  await act(async () => setInput(symbol, 'NOSUCH.SZ'))
  await until(() => !(host.textContent || '').includes('贵州茅台'), '未知名回退纯代码')
  expect(host.textContent).not.toContain('贵州茅台')
})

it('组合数护栏：未勾参数提示、勾选后组合数徽标、标的含逗号禁用', async () => {
  await render()
  await chooseStrategy()
  expect(host.textContent).toContain('请至少勾选一个参数')
  expect(buttonByText('运行优化').hasAttribute('disabled')).toBe(true)

  const checkbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement
  await act(async () => checkbox.click())
  expect(host.textContent).toContain('组合数 100 / 500')
  expect(host.textContent).toContain('共 100 组参数组合')
  expect(host.textContent).toContain('slippage 5.0 bps')

  const symbol = inputByLabel('单资产标的')
  await setInput(symbol, '600519.SH')
  expect(buttonByText('运行优化').hasAttribute('disabled')).toBe(false)

  await setInput(symbol, '600519.SH,000001.SZ')
  expect(buttonByText('运行优化').hasAttribute('disabled')).toBe(true)
  expect(host.textContent).toContain('单标的（禁逗号）')
})

it('task-87：backtest_kwargs 用后端契约字段 matching（禁发 mapping，旧键 422）', async () => {
  await render()
  await setupAndRun()
  expect(api.pbcioSingleOptimize).toHaveBeenCalledTimes(1)
  const payload = vi.mocked(api.pbcioSingleOptimize).mock.calls[0][0]
  const kwargs = payload.constraints?.backtest_kwargs
  expect(kwargs).toMatchObject({ matching: 'open_t+1' })
  expect(kwargs).not.toHaveProperty('mapping')
})

it('task-87/88：窗口钳到数据实际范围且 K 段按窗口长度自适应（输入框同步回显）', async () => {
  vi.spyOn(api, 'dataStatus').mockResolvedValue({
    stats_pending: false,
    daily: null,
    enriched: { rows: 253, earliest_date: '2025-11-28', latest_date: '2026-12-14', symbols_covered: 5578, trading_days: 253 },
  } as unknown as DataStatus)
  await render()
  await setupAndRun()
  await until(() => vi.mocked(api.pbcioSingleOptimize).mock.calls.length > 0, 'optimize 请求')
  const payload = vi.mocked(api.pbcioSingleOptimize).mock.calls[0][0]
  expect(payload.window.start).toBe('2025-11-28')
  // 结束日不越过数据止日（默认 end=今天，可能晚于 latest_date）
  expect(payload.window.end <= '2026-12-14').toBe(true)
  expect(payload.constraints?.k_segments).toBe(2)
  // 输入框回显 = 实际发送的窗口与 K 段
  expect(inputByLabel('窗口起始').value).toBe('2025-11-28')
  expect(inputByLabel('窗口结束').value).toBe(payload.window.end)
  expect(inputByLabel('K 段').value).toBe('2')
})

it('task-87：数据状态取不到时不钳制、K 段不降级，请求照发', async () => {
  vi.spyOn(api, 'dataStatus').mockRejectedValue(new Error('data/status down'))
  await render()
  await setupAndRun()
  await until(() => vi.mocked(api.pbcioSingleOptimize).mock.calls.length > 0, 'optimize 请求')
  const payload = vi.mocked(api.pbcioSingleOptimize).mock.calls[0][0]
  expect(payload.window.start).toBe('2022-01-01')
  expect(payload.constraints?.k_segments).toBe(4)
  expect(payload.constraints?.backtest_kwargs).toMatchObject({ matching: 'open_t+1' })
})

it('available=false：②③④整块隐藏、原位只留 reason 一行', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue({
    available: false,
    reason: '数据不足：600519.SH 窗口内有效交易日不足 120',
  })
  await render()
  await setupAndRun()
  await until(() => (host.querySelector('[role="status"]')?.textContent || '').includes('数据不足'), 'reason 行')
  expect(host.querySelector('[role="status"]')?.textContent).toContain('600519.SH')
  expect(host.querySelector('[aria-label="结果排名"]')).toBeNull()
  expect(host.querySelector('[aria-label="过拟合警示"]')).toBeNull()
  expect(host.querySelector('[aria-label="最优参数净值曲线"]')).toBeNull()
})

it('422 结构性错误走配置区下 error 行，不进结果区', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockRejectedValue(new Error('422 未知 objective'))
  await render()
  await setupAndRun()
  await until(() => (host.querySelector('[role="alert"]')?.textContent || '').includes('单资产参数优化请求未通过校验'), '422 error 行')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('单资产参数优化请求未通过校验')
  expect(host.querySelector('[aria-label="结果排名"]')).toBeNull()
  expect(host.querySelector('[role="status"]')).toBeNull()
})

it('available=true：结果排名表 / 过拟合警示 / 净值曲线按契约渲染', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue(fullSingleResult())
  await render()
  await setupAndRun()
  await until(() => host.querySelector('[aria-label="结果排名"]') !== null, '结果排名')
  const rows = host.querySelectorAll('[aria-label="结果排名"] tbody tr')
  expect(rows).toHaveLength(2)
  expect(rows[0].textContent).toContain('18.60%')
  expect(rows[0].textContent).toContain('-18.70%')
  expect(rows[0].textContent).toContain('84')
  expect(host.textContent).toContain('最优得分')
  expect(host.textContent).toContain('1.16')
  expect(host.textContent).toContain('18/18')
  expect(host.textContent).toContain('最优邻域塌陷')
  expect(host.textContent).toContain('1 项触发')
  expect(host.querySelector('[aria-label="最优参数净值曲线"] svg')).not.toBeNull()
  expect(host.textContent).toContain('已完成 18/18 组')
  expect(host.textContent).not.toContain('best_params')
  expect(host.textContent).not.toContain('include_curve')
})

it('task-78 DEV-4：结果排名表只显示 top5 且首行高亮，页面文案不再含在建/未上线', async () => {
  const base = fullSingleResult()
  base.results = Array.from({ length: 7 }, (_, i) => ({
    rank: i + 1,
    params: { fast: 10 + i, slow: 120 },
    objective_raw: 1.16 - i * 0.05,
    stats: { sharpe: 1.16 - i * 0.05, annual_return: 0.186 - i * 0.01, max_drawdown: -0.187, n_trades: 84 - i },
  }))
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue(base)
  await render()
  await setupAndRun()
  await until(() => host.querySelector('[aria-label="结果排名"]') !== null, '结果排名')
  const rows = host.querySelectorAll('[aria-label="结果排名"] tbody tr')
  expect(rows).toHaveLength(5)
  expect(rows[0].className).toContain('bg-accent/10')
  expect(rows[1].className).not.toContain('bg-accent/10')
  expect(host.textContent).toContain('结果排名 · top 5 / 18 组合')
  expect(host.textContent).not.toContain('在建')
  expect(host.textContent).not.toContain('未上线')
})

it('批次8 W1：输入三组分区（标的/方法/窗口）+ 「更多参数」折叠 K 段与 min_trades，字段一个不删', async () => {
  await render()
  const symbol = inputByLabel('单资产标的')
  expect(symbol.closest('details')).toBeNull()
  const objective = selectByLabel('优化目标')
  expect(objective.closest('details')).toBeNull()
  expect(inputByLabel('窗口起始').closest('details')).toBeNull()
  expect(inputByLabel('窗口结束').closest('details')).toBeNull()
  const details = Array.from(host.querySelectorAll('details')).find(item => (item.querySelector('summary')?.textContent || '').includes('更多参数'))
  expect(details).toBeTruthy()
  expect(details!.querySelector('input[aria-label="K 段"]')).not.toBeNull()
  expect(details!.querySelector('input[aria-label="最小交易数"]')).not.toBeNull()
  expect(host.textContent).toContain('更多参数')
})

it('批次8 W4/W5：生效参数回显行——标的/策略/目标/窗口/约束/成本 + 被改写标记', async () => {
  vi.spyOn(api, 'dataStatus').mockResolvedValue({
    stats_pending: false,
    daily: null,
    enriched: { rows: 253, earliest_date: '2025-11-28', latest_date: '2026-12-14', symbols_covered: 5578, trading_days: 253 },
  } as unknown as DataStatus)
  await render()
  await setupAndRun()
  await until(() => host.querySelector('[aria-label="生效参数回显"]') !== null, '参数回显行')
  const echo = host.querySelector('[aria-label="生效参数回显"]')!
  expect(echo.textContent).toContain('生效参数')
  expect(echo.textContent).toContain('标的 600519.SH')
  expect(echo.textContent).toContain('策略 ma_cross')
  expect(echo.textContent).toContain('目标函数')
  expect(echo.textContent).toContain('窗口 2025-11-28 →')
  expect(echo.textContent).toContain('约束 K 2 段、门槛 min_trades 30')
  expect(echo.textContent).toContain('成本 slippage 5.0 bps')
  // 被改写参数标出：窗口钳制 + K 段自适应
  expect(echo.textContent).toContain('窗口已钳制到数据范围')
  expect(echo.textContent).toContain('K 段按窗口长度自适应')
})

it('批次8 W4：无钳制时不标改写；available=false 时回显保留', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue({
    available: false,
    reason: '数据不足：600519.SH 窗口内有效交易日不足 120',
  })
  await render()
  await setupAndRun()
  await until(() => host.querySelector('[aria-label="生效参数回显"]') !== null, '参数回显行')
  const echo = host.querySelector('[aria-label="生效参数回显"]')!
  expect(echo.textContent).toContain('窗口 2022-01-01 →')
  expect(echo.textContent).not.toContain('已钳制')
  expect(echo.textContent).not.toContain('自适应')
  expect(host.querySelector('[aria-label="结果排名"]')).toBeNull()
})

it('批次8 W6 退化分级：无参数组合通过门槛 → 无解 + 固定动作', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue({
    available: false,
    reason: '无参数组合通过门槛: K 段合计交易数不足',
  })
  await render()
  await setupAndRun()
  await until(() => (host.querySelector('[role="status"]')?.textContent || '').includes('无参数组合通过门槛'), 'reason 行')
  const status = host.querySelector('[role="status"]')!
  expect(status.textContent).toContain('无解')
  expect(status.textContent).toContain('重新运行')
  expect(status.textContent).toContain('K 段合计交易数不足')
})

it('批次8 W8：回测最优参数——URL 参数带标的/策略/窗口', async () => {
  vi.mocked(api.pbcioSingleOptimize).mockResolvedValue(fullSingleResult())
  await render()
  await setupAndRun()
  await until(() => host.querySelector('a[href^="/backtest"]') !== null, '回测入口')
  const link = host.querySelector('a[href^="/backtest"]') as HTMLAnchorElement
  expect(link.textContent).toContain('回测最优参数')
  const url = new URL(link.href, 'http://localhost')
  expect(url.pathname).toBe('/backtest')
  expect(url.searchParams.get('tab')).toBe('strategy')
  expect(url.searchParams.get('from')).toBe('optimize-single')
  expect(url.searchParams.get('symbols')).toBe('600519.SH')
  expect(url.searchParams.get('strategy_id')).toBe('ma_cross')
  expect(url.searchParams.get('window_start')).toBe('2022-01-01')
})
