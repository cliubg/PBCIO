// @vitest-environment jsdom
// task-42 组合优化页单测：双方法切换 / 权重合计 100% / CSV 下载 / 空态 reason / 20 chips。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { PortfolioOptimizeResult, PortfolioScenarioResult } from '@/lib/pbcioTypes'
import { getResearchContext, setResearchContext } from '@/lib/researchContext'
import { Optimize } from './Optimize'

const POOL = [
  '000012.SH', '000016.SH', '000300.SH', '000510.SH', '000688.SH', '000852.SH', '000905.SH',
  '159915.SZ', '159941.SZ', '159949.SZ', '510050.SH', '510500.SH', '510880.SH', '512100.SH',
  '513050.SH', '513100.SH', '513500.SH', '588000.SH', 'H11001.CSI', 'H11009.CSI',
]

const WEIGHTS = {
  '513100.SH': 0.530351, '510880.SH': 0.304241, '510050.SH': 0.165407,
  '000300.SH': 0, '000905.SH': 0,
}

const FRONTIER = Array.from({ length: 50 }, (_, i) => ({
  return: 0.0777 + (0.2147 - 0.0777) * (i / 49),
  volatility: 0.1304 + (0.2387 - 0.1304) * (i / 49),
  sharpe: 0.4 + i * 0.01,
}))

const NOTE = '收益=daily[tushare] 复权比例收益，窗口 2023-12-14→2026-12-13，对齐后有效交易日 724；年化 252 交易日；无风险利率 4.50%；权重和=1、不允许做空。'

// task-79 P3a：随机组合云（真值来自 /portfolio/optimize 响应 random_portfolios）。
const RANDOM_PORTFOLIOS = Array.from({ length: 12 }, (_, i) => ({
  return: 0.05 + i * 0.012,
  volatility: 0.08 + i * 0.011,
  sharpe: 0.3 + i * 0.05,
}))

function fullResult(): PortfolioOptimizeResult {
  const allocation = { weights: WEIGHTS, annual_return: 0.165268, volatility: 0.15204, sharpe: 0.791025 }
  return {
    available: true,
    reason: null,
    params: {
      assets: ['000300.SH', '000905.SH', '510050.SH', '510880.SH', '513100.SH'],
      method: 'max-sharpe', mode: 'max-sharpe', window_days: 1095, source: 'tushare',
      risk_free_rate: 0.045, cvar_confidence: 0.95, constraints: null,
      start: '2023-12-14', end: '2026-12-13',
    },
    selected: allocation,
    max_sharpe: allocation,
    min_vol: { weights: WEIGHTS, annual_return: 0.133505, volatility: 0.130401, sharpe: 0.678712 },
    frontier: FRONTIER,
    random_portfolios: RANDOM_PORTFOLIOS,
    asset_stats: {
      '000300.SH': { observations: 724, first_date: '2023-12-15', last_date: '2026-12-11' },
      '513100.SH': { observations: 724, first_date: '2023-12-15', last_date: '2026-12-11', annual_return: 0.142, volatility: 0.213, sharpe: 0.61 },
    },
    note: NOTE,
  }
}

// task-79 P3b：情景响应真值形状（2 window + 1 shock，对齐 backend opt_scenario.py）。
function fullScenarioResult(): PortfolioScenarioResult {
  const metrics = (cum: number, dd: number, vol: number) => ({ cum_return: cum, max_drawdown: dd, volatility: vol })
  return {
    available: true,
    reason: null,
    params: {
      assets: ['000300.SH', '513100.SH'],
      source: 'tushare',
      window_days: 1095,
      risk_free_rate: 0.045,
      weights: null,
      portfolio: 'selected',
      scenarios: [
        { type: 'window', name: '近 1 年窗口', start: '2025-12-13', end: '2026-12-13' },
        { type: 'window', name: '近 90 日窗口', start: '2026-09-14', end: '2026-12-13' },
        { type: 'shock', name: '000300.SH 单日 -20%', asset: '000300.SH', return_shock: -0.2 },
      ],
      start: '2023-12-14',
      end: '2026-12-13',
    },
    scenarios: [
      { name: '近 1 年窗口', type: 'window', skipped: false, window: { start: '2025-12-13', end: '2026-12-13', observations: 243 }, portfolio: metrics(0.0912, -0.0843, 0.151), benchmark: metrics(0.0622, -0.1271, 0.183), delta: metrics(0.029, 0.0428, -0.032) },
      { name: '近 90 日窗口', type: 'window', skipped: false, window: { start: '2026-09-14', end: '2026-12-13', observations: 61 }, portfolio: metrics(0.0261, -0.0312, 0.118), benchmark: metrics(0.0188, -0.0401, 0.125), delta: metrics(0.0073, 0.0089, -0.007) },
      { name: '000300.SH 单日 -20%', type: 'shock', skipped: false, window: { start: '2023-12-14', end: '2026-12-13', observations: 724 }, portfolio: metrics(-0.066, -0.241, 0.162), benchmark: metrics(0.158, -0.19, 0.149), delta: metrics(-0.224, -0.051, 0.013) },
    ],
    note: 'daily[tushare] · 同窗口等权基准 · 年化 252 交易日',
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
  vi.spyOn(api, 'pbcioPortfolioSymbols').mockResolvedValue({ source: 'tushare', symbols: POOL })
  vi.spyOn(api, 'pbcioPortfolioOptimize').mockResolvedValue(fullResult())
  vi.spyOn(api, 'pbcioPortfolioScenario').mockResolvedValue(fullScenarioResult())
  // 热修3：标的名补齐走 instruments 名称接口；部分符号故意缺名（H11001.CSI）验证回退代码。
  vi.spyOn(api, 'instrumentNames').mockResolvedValue({ names: {
    '000012.SH': '国债指数', '000300.SH': '沪深300', '510050.SH': '上证50ETF华夏',
    '510880.SH': '红利ETF华泰柏瑞', '513100.SH': '纳指ETF国泰',
  } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

async function render() {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Optimize /></MemoryRouter>
    </QueryClientProvider>,
  ))
}

/** 等到条件成立：react-query 与 run() 的微任务需要多拍 flush，单次 Promise.resolve 不够。 */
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

async function clickSymbol(symbol: string) {
  // 热修3：chips 名称主显、代码副行，按 title（含代码）或纯代码文本定位。
  const chip = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(item =>
    item.textContent === symbol || (item.getAttribute('title') || '').includes(symbol))
  if (!chip) throw new Error('未找到标的 chip: ' + symbol)
  await act(async () => chip.click())
}

async function renderPool() {
  await render()
  // task-74：双模式 Tab 的 tab 按钮也带 aria-pressed，计数与等待只看标的池 chips。
  await until(() => host.querySelectorAll('button[aria-pressed]:not([role="tab"])').length > 0, '标的池 chips')
}

it('task-51: 页面注册 research.optimize 上下文且 action_ids 为空', async () => {
  setResearchContext(null)
  await render()
  expect(getResearchContext()).toMatchObject({
    page: '策略研究 / 组合优化',
    page_id: 'research.optimize',
    action_ids: [],
    domain: '策略研究',
    dataset: 'daily',
  })
})

it('标的池渲染 20 个名称 chips 且可多选', async () => {
  await renderPool()
  expect(host.textContent).toContain('标的池（20 个 · 已选 0）')
  expect(host.querySelectorAll('button[aria-pressed]:not([role="tab"])')).toHaveLength(20)
  // 热修3：名称主显 + 代码副行 + title 带代码；查不到名称回退纯代码。
  await until(() => (host.textContent || '').includes('沪深300'), '标的名称')
  const named = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(item => (item.getAttribute('title') || '').startsWith('000300.SH'))!
  expect(named.textContent).toContain('沪深300')
  expect(named.textContent).toContain('000300.SH')
  const unnamed = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(item => (item.getAttribute('title') || '') === 'H11001.CSI')!
  expect(unnamed.textContent).toBe('H11001.CSI')
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  expect(host.textContent).toContain('已选 2')
  expect(buttonByText('运行优化').hasAttribute('disabled')).toBe(false)
})

it('双方法切换：max-sharpe 时模式禁用，frontier 时模式可选', async () => {
  await renderPool()
  const mode = host.querySelector('fieldset[aria-label="模式"]') as HTMLFieldSetElement
  const select = host.querySelector('select[aria-label="优化方法"]') as HTMLSelectElement
  expect(select.value).toBe('max-sharpe')
  expect(mode.disabled).toBe(true)
  await act(async () => {
    select.value = 'frontier'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(mode.disabled).toBe(false)
  const minVol = Array.from(mode.querySelectorAll('input')).find(item => item.getAttribute('value') === 'min-vol') as HTMLInputElement
  await act(async () => minVol.click())
  expect(minVol.checked).toBe(true)
  await act(async () => {
    select.value = 'max-sharpe'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(mode.disabled).toBe(true)
})

it('运行优化后展示四卡、前沿图与权重合计 100%', async () => {
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="结果概览"]') !== null, '结果概览')
  expect(host.textContent).toContain('0.79')
  expect(host.textContent).toContain('13.04%')
  expect(host.textContent).toContain('50')
  expect(host.querySelector('svg[role="img"][aria-label*="有效前沿"]')).not.toBeNull()
  expect(host.textContent).toContain('100.00%')
  // 热修3：权重表标的列同样名称主显、代码副行。
  expect(host.textContent).toContain('纳指ETF国泰')
  expect(host.textContent).toContain(NOTE)
  expect(api.pbcioPortfolioOptimize).toHaveBeenCalledWith({
    assets: ['000300.SH', '513100.SH'],
    method: 'max-sharpe',
    mode: 'max-sharpe',
    window_days: 1095,
    risk_free_rate: 0.045,
  })
})

it('导出权重 CSV 生成 Blob 并触发下载', async () => {
  const created: Blob[] = []
  const revoke = vi.fn()
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  Object.assign(URL, { createObjectURL: vi.fn((blob: Blob) => { created.push(blob); return 'blob:optimize' }), revokeObjectURL: revoke })
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => buttonExists('导出权重'), '导出权重按钮')
  await act(async () => buttonByText('导出权重').click())
  expect(created).toHaveLength(1)
  expect(clickSpy).toHaveBeenCalledTimes(1)
  expect(revoke).toHaveBeenCalledWith('blob:optimize')
  const text = await readBlob(created[0])
  expect(text).toContain('标的,权重')
  expect(text).toContain('513100.SH,0.530351')
})

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

function buttonExists(text: string): boolean {
  return Array.from(host.querySelectorAll('button')).some(item => (item.textContent || '').includes(text))
}

it('available=false 只显示 reason 一行，结果区整块隐藏', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    available: false,
    reason: '标的 FAKE.US 不在可用标的池（daily[tushare]，池内 20 个）',
    selected: null, max_sharpe: null, min_vol: null, frontier: [], asset_stats: null,
  })
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => (host.querySelector('[role="status"]')?.textContent || '').includes('FAKE.US'), 'reason 行')
  const status = host.querySelector('[role="status"]')
  expect(status?.textContent).toContain('标的 FAKE.US 不在可用标的池')
  expect(host.querySelector('[aria-label="结果概览"]')).toBeNull()
  expect(host.querySelector('[aria-label="权重分配"]')).toBeNull()
  expect(host.querySelector('[aria-label="有效前沿"]')).toBeNull()
})

it('结构性错误 422 走页头 error 行不进结果区', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockRejectedValue(new Error('422 标的数少于 2 个'))
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => (host.querySelector('[role="alert"]')?.textContent || '').includes('组合优化请求未通过校验'), '422 error 行')
  const alert = host.querySelector('[role="alert"]')
  expect(alert?.textContent).toContain('组合优化请求未通过校验')
  expect(host.querySelector('[aria-label="结果概览"]')).toBeNull()
})

it('task-74: 双模式 Tab——默认多资产 v1，切单资产显示参数空间配置壳', async () => {
  vi.spyOn(api, 'strategyList').mockResolvedValue({ strategies: [] })
  await renderPool()
  expect(host.querySelector('[role="tablist"]')).not.toBeNull()
  const tabs = Array.from(host.querySelectorAll('[role="tablist"] [role="tab"]'))
  expect(tabs).toHaveLength(2)
  expect(tabs.map(tab => tab.textContent)).toEqual(['单资产参数优化', '多资产组合优化'])
  expect(tabs[1].getAttribute('aria-selected')).toBe('true')
  expect(host.textContent).toContain('优化配置')
  expect(host.textContent).not.toContain('参数空间配置')
  expect(host.textContent).toContain('两种模式使用各自独立的数据，结果不通用。')

  await act(async () => buttonByText('单资产参数优化').click())
  await until(() => (host.textContent || '').includes('参数空间配置'), '单资产 Tab 壳')
  expect(host.querySelector('[aria-label="参数空间配置"]')).not.toBeNull()
  expect(host.textContent).toContain('单标的（禁逗号）')
  expect(host.textContent).toContain('参数组合同步运行最多 500 组')
  expect(host.textContent).not.toContain('在建')
  expect(host.textContent).not.toContain('未上线')
  expect(host.querySelector('[aria-label="结果排名"]')).toBeNull()

  await act(async () => buttonByText('多资产组合优化').click())
  await until(() => (host.textContent || '').includes('标的池（'), '回到多资产 Tab')
  expect(host.querySelector('[aria-label="参数空间配置"]')).toBeNull()
  expect(host.textContent).toContain('标的池（20 个 · 已选 0）')
})

it('task-79: ③散点层——请求中不渲染，响应后组合云与单资产点按真值渲染', async () => {
  let release!: (value: PortfolioOptimizeResult) => void
  vi.mocked(api.pbcioPortfolioOptimize).mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  expect(buttonByText('运行中').hasAttribute('disabled')).toBe(true)
  expect(host.querySelector('[aria-label="有效前沿"]')).toBeNull()

  await act(async () => { release(fullResult()) })
  await until(() => host.querySelector('svg [data-layer="cloud"]') !== null, '组合云渲染')
  expect(host.querySelectorAll('svg [data-layer="cloud"]')).toHaveLength(RANDOM_PORTFOLIOS.length)
  // asset_stats 仅 513100.SH 带收益/波动 → 1 个单资产点；000300.SH 无收益字段被过滤
  expect(host.querySelectorAll('svg [data-layer="asset"]')).toHaveLength(1)
  expect(host.querySelector('svg title')!.textContent).toContain('513100.SH')
  expect(host.textContent).toContain('背景散点为随机组合分布')
  expect(host.textContent).toContain('方块为单个标的')
})

it('task-79: ③散点层字段级空态——云/收益字段缺失时层不渲染，前沿照常', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    random_portfolios: null,
    asset_stats: { '000300.SH': { observations: 724, first_date: '2023-12-15', last_date: '2026-12-11' } },
  })
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="有效前沿"]') !== null, '前沿渲染')
  expect(host.querySelector('svg [data-layer="cloud"]')).toBeNull()
  expect(host.querySelector('svg [data-layer="asset"]')).toBeNull()
  expect(host.querySelector('svg polyline')).not.toBeNull()
  expect(host.textContent).toContain('背景散点为随机组合分布')
})

it('task-79: ⑤情景——预设 3 条随结果自动拉取，三行表与 prov 真值渲染', async () => {
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="情景对比"] table') !== null, '情景表')

  // payload：portfolio=selected + 预设 2 window + 1 shock，窗口按数据首末日裁剪
  expect(api.pbcioPortfolioScenario).toHaveBeenCalledTimes(1)
  const payload = vi.mocked(api.pbcioPortfolioScenario).mock.calls[0][0]
  expect(payload.portfolio).toBe('selected')
  // assets 取服务端回显 params.selected（夹具 5 只），非本地点击态
  expect(payload.assets).toEqual(['000300.SH', '000905.SH', '510050.SH', '510880.SH', '513100.SH'])
  expect(payload.scenarios).toHaveLength(3)
  expect(payload.scenarios.map(spec => spec.type)).toEqual(['window', 'window', 'shock'])
  // task-88：窗口终点钳到 asset_stats.last_date=2026-12-11（params.end=2026-12-13 为运行日，越出数据范围）
  expect(payload.scenarios[0]).toMatchObject({ type: 'window', start: '2025-12-11', end: '2026-12-11' })
  expect(payload.scenarios[1]).toMatchObject({ type: 'window', start: '2026-09-12', end: '2026-12-11' })
  expect(payload.scenarios[2]).toMatchObject({ type: 'shock', asset: '000300.SH', return_shock: -0.2 })

  const section = host.querySelector('[aria-label="情景对比"]')!
  const table = section.querySelector('table')!
  expect(table.querySelectorAll('thead th')).toHaveLength(5)
  expect(table.querySelector('thead')!.textContent).toContain('Δ 累计')
  const rows = table.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(3)
  expect(rows[0].textContent).toContain('近 1 年窗口')
  expect(rows[0].textContent).toContain('9.12%')
  expect(rows[1].textContent).toContain('近 90 日窗口')
  expect(rows[2].textContent).toContain('单日一次性冲击')
  // Δ 正红负绿（A 股语义）
  expect(rows[0].querySelector('td:last-child')!.className).toContain('text-bull')
  expect(rows[2].querySelector('td:last-child')!.className).toContain('text-bear')
  expect(section.textContent).toContain('被测组合为你选定的权重')
  expect(section.textContent).toContain('对照为同窗口等权组合')
})

it('task-79: ⑤情景请求中——loading 态且不渲染表', async () => {
  vi.mocked(api.pbcioPortfolioScenario).mockReturnValueOnce(new Promise(() => {}))
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="有效前沿"]') !== null, '前沿渲染')
  const section = host.querySelector('[aria-label="情景对比"]')!
  await until(() => section.querySelector('[role="status"]') !== null, 'scenario loading')
  expect(section.textContent).toContain('正在读取已发布数据')
  expect(section.querySelector('table')).toBeNull()
})

it('task-79: ⑤情景失败——section 内 role=alert，不渲染表', async () => {
  vi.mocked(api.pbcioPortfolioScenario).mockRejectedValueOnce(new Error('503：情景服务暂不可用'))
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="有效前沿"]') !== null, '前沿渲染')
  const section = host.querySelector('[aria-label="情景对比"]')!
  await until(() => section.querySelector('[role="alert"]') !== null, 'scenario error')
  expect(section.querySelector('[role="alert"]')!.textContent).toContain('503：情景服务暂不可用')
  expect(section.querySelector('table')).toBeNull()
})

it('task-79: ⑤情景 available=false——只留 reason 一行，整表隐藏', async () => {
  vi.mocked(api.pbcioPortfolioScenario).mockResolvedValue({
    ...fullScenarioResult(),
    available: false,
    reason: '窗口 2020-01-01→2020-02-01 越出数据范围（最早 2023-12-14）',
    scenarios: null,
  })
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="有效前沿"]') !== null, '前沿渲染')
  const section = host.querySelector('[aria-label="情景对比"]')!
  await until(() => (section.querySelector('[role="status"]')?.textContent || '').includes('越出数据范围'), 'scenario empty reason')
  expect(section.textContent).toContain('越出数据范围')
  expect(section.querySelector('table')).toBeNull()
})

it('task-88: ⑤情景跳过行——渲染「已跳过+原因」（含数据截止），不留空行', async () => {
  const metrics = (cum: number, dd: number, vol: number) => ({ cum_return: cum, max_drawdown: dd, volatility: vol })
  vi.mocked(api.pbcioPortfolioScenario).mockResolvedValue({
    ...fullScenarioResult(),
    scenarios: [
      { name: '近 1 年窗口', type: 'window', skipped: false, window: { start: '2025-12-13', end: '2026-12-13', observations: 243 }, portfolio: metrics(0.0912, -0.0843, 0.151), benchmark: metrics(0.0622, -0.1271, 0.183), delta: metrics(0.029, 0.0428, -0.032) },
      {
        name: '近 90 日窗口', type: 'window', skipped: true,
        skip_reason: '窗口 2026-09-14~2026-12-13 越出数据范围 2023-12-14~2026-12-11（数据截止 2026-12-11）',
        window: null, portfolio: null, benchmark: null, delta: null,
      },
      { name: '000300.SH 单日 -20%', type: 'shock', skipped: false, window: { start: '2023-12-14', end: '2026-12-13', observations: 724 }, portfolio: metrics(-0.066, -0.241, 0.162), benchmark: metrics(0.158, -0.19, 0.149), delta: metrics(-0.224, -0.051, 0.013) },
    ],
    note: 'daily[tushare] · 情景数 3（跳过 1）',
  })
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => host.querySelector('[aria-label="情景对比"] table') !== null, '情景表')

  const rows = host.querySelector('[aria-label="情景对比"] table')!.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(3)  // 跳过行也占一行，不留空行
  expect(rows[0].textContent).toContain('近 1 年窗口')
  expect(rows[0].textContent).toContain('9.12%')
  expect(rows[1].textContent).toContain('已跳过')
  expect(rows[1].textContent).toContain('越出数据范围')
  expect(rows[1].textContent).toContain('数据截止 2026-12-11')
  // 跳过行不渲染指标占位
  expect(rows[1].textContent).not.toContain('%')
  expect(rows[2].textContent).toContain('单日一次性冲击')
})

it('批次7 文案清场：开发文档原句与接口路径不进界面，错误提示含合法取值与改法', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockRejectedValue(new Error('422 标的数少于 2 个'))
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
  await until(() => (host.querySelector('[role="alert"]')?.textContent || '').includes('组合优化请求未通过校验'), '422 error 行')
  const text = host.textContent ?? ''
  expect(text).not.toContain('ux-opt-v2-spec')
  expect(text).not.toContain('POST /api')
  expect(text).not.toContain('P3a')
  expect(text).not.toContain('P3b')
  expect(text).not.toContain('零示例')
  expect(text).not.toContain('禁止混用')
  expect(text).not.toContain('已上线')
  const alert = host.querySelector('[role="alert"]')
  expect(alert?.textContent).toContain('标的选 2–50 个且不重复')
  expect(alert?.textContent).toContain('出错字段见下方技术详情')
})

/** 选 000300.SH + 513100.SH 并运行优化（批次8 用例共用）。 */
async function runTwo() {
  await renderPool()
  await clickSymbol('000300.SH')
  await clickSymbol('513100.SH')
  await act(async () => buttonByText('运行优化').click())
}

it('批次8 W1：输入三组分区 + 「更多参数」折叠，控件与字段一个不删', async () => {
  await renderPool()
  // 三组分区：标的池 / 方法 / 窗口
  expect(host.textContent).toContain('标的池（20 个 · 已选 0）')
  const method = host.querySelector('select[aria-label="优化方法"]') as HTMLSelectElement
  const windowSelect = host.querySelector('select[aria-label="优化窗口"]') as HTMLSelectElement
  expect(method).not.toBeNull()
  expect(windowSelect).not.toBeNull()
  // 方法与窗口在折叠之外直接可见
  expect(method.closest('details')).toBeNull()
  expect(windowSelect.closest('details')).toBeNull()
  // 高级参数收「更多参数」折叠，字段保留
  const details = Array.from(host.querySelectorAll('details')).find(item => (item.querySelector('summary')?.textContent || '').includes('更多参数'))
  expect(details).toBeTruthy()
  expect(details!.querySelector('fieldset[aria-label="模式"]')).not.toBeNull()
  expect(details!.querySelector('input[aria-label="无风险利率百分比"]')).not.toBeNull()
  // 运行按钮仍在折叠之外
  expect(buttonByText('运行优化').closest('details')).toBeNull()
})

it('批次8 W4/W5：生效参数回显行——窗口、方法、约束、利率与被改写标记', async () => {
  await runTwo()
  await until(() => host.querySelector('[aria-label="生效参数回显"]') !== null, '参数回显行')
  const echo = host.querySelector('[aria-label="生效参数回显"]')!
  expect(echo.textContent).toContain('生效参数')
  expect(echo.textContent).toContain('窗口 2023-12-14 → 2026-12-13（1095 日）')
  expect(echo.textContent).toContain('方法 max-sharpe（模式 最大夏普）')
  expect(echo.textContent).toContain('无风险利率 4.50%')
  // W5：约束显式回显（默认 0–100%）
  expect(echo.textContent).toContain('约束 权重 0%–100%（默认）')
  // W4：被改写参数标出
  expect(echo.textContent).toContain('终点按数据截止日改写')
  expect(echo.textContent).toContain('模式固定为最大夏普')
})

it('批次8 W5：约束回显——weight_min/max 与风险预算、生效范围标出', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    params: {
      ...fullResult().params,
      method: 'risk-parity',
      mode: 'max-sharpe',
      constraints: { weight_min: 0.05, weight_max: 0.6, risk_budget: [0.5, 0.5] },
    },
  })
  await runTwo()
  await until(() => host.querySelector('[aria-label="生效参数回显"]') !== null, '参数回显行')
  const echo = host.querySelector('[aria-label="生效参数回显"]')!
  expect(echo.textContent).toContain('约束 权重 5%–60%')
  expect(echo.textContent).toContain('风险预算 50%/50%')
  expect(echo.textContent).toContain('风险预算已生效')
})

it('批次8 W4：available=false 时参数回显保留（结果为空也保留）', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    available: false,
    reason: '数据不足：000300.SH 窗口内有效交易日不足 120',
    selected: null, max_sharpe: null, min_vol: null, frontier: [], asset_stats: null,
  })
  await runTwo()
  await until(() => host.querySelector('[aria-label="生效参数回显"]') !== null, '参数回显行')
  expect(host.querySelector('[aria-label="生效参数回显"]')!.textContent).toContain('窗口 2023-12-14 → 2026-12-13')
  expect(host.querySelector('[aria-label="结果概览"]')).toBeNull()
})

it.each([
  ['数据不足：000300.SH 窗口内有效交易日不足 120', '数据不足'],
  ['标的 FAKE.US 不在可用标的池（daily[tushare]，池内 20 个）', '参数非法'],
  ['risk-parity 方法下 513100.SH=0.5304 高于上限 0.4；该方法不支持求解内权重上下限，请改用 max-sharpe/frontier 或放宽约束', '可降级'],
  ['求解失败：约束不可行', '无解'],
] as [string, string][])('批次8 W6 退化分级：%s', async (reason, grade) => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    available: false,
    reason,
    selected: null, max_sharpe: null, min_vol: null, frontier: [], asset_stats: null,
  })
  await runTwo()
  await until(() => (host.querySelector('[role="status"]')?.textContent || '').includes(reason.slice(0, 6)), 'reason 行')
  const status = host.querySelector('[role="status"]')!
  expect(status.textContent).toContain(grade)
  expect(status.textContent).toContain(reason)
  // 固定动作文案（每类都有下一步）
  expect(status.textContent).toMatch(/重新运行|再跑/)
})

it('批次8 W7：前沿 0 点与权重 0 行空态先行，不留空白', async () => {
  vi.mocked(api.pbcioPortfolioOptimize).mockResolvedValue({
    ...fullResult(),
    selected: { weights: {}, annual_return: 0, volatility: 0, sharpe: 0 },
    frontier: [],
    random_portfolios: null,
    asset_stats: null,
  })
  await runTwo()
  await until(() => host.querySelector('section[aria-label="有效前沿"]') !== null, '前沿区')
  const frontierSection = host.querySelector('section[aria-label="有效前沿"]')!
  expect(frontierSection.textContent).toContain('本次无有效前沿点（约束可能过紧），可放宽约束后重试。')
  expect(frontierSection.querySelector('svg')).toBeNull()
  const weightsSection = host.querySelector('section[aria-label="权重分配"]')!
  expect(weightsSection.textContent).toContain('本次无合格组合，可放宽权重上下限后重试。')
  expect(weightsSection.querySelector('table')).toBeNull()
  // 权重 0 行时不给回测入口
  expect(host.querySelector('a[href^="/backtest"]')).toBeNull()
})

it('批次8 W7：情景 0 行空态先行', async () => {
  vi.mocked(api.pbcioPortfolioScenario).mockResolvedValue({
    ...fullScenarioResult(),
    available: true,
    scenarios: [],
  })
  await runTwo()
  await until(() => host.querySelector('[aria-label="情景对比"]') !== null, '情景区')
  const section = host.querySelector('[aria-label="情景对比"]')!
  await until(() => section.textContent!.includes('本次情景无可用结果'), '情景空态')
  expect(section.querySelector('table')).toBeNull()
})

it('批次8 W8：回测这组权重——URL 参数带权重与窗口，回测页本体零改动', async () => {
  await runTwo()
  await until(() => host.querySelector('a[href^="/backtest"]') !== null, '回测入口')
  const link = host.querySelector('a[href^="/backtest"]') as HTMLAnchorElement
  expect(link.textContent).toContain('回测这组权重')
  const url = new URL(link.href, 'http://localhost')
  expect(url.pathname).toBe('/backtest')
  expect(url.searchParams.get('tab')).toBe('strategy')
  expect(url.searchParams.get('from')).toBe('optimize')
  expect(url.searchParams.get('symbols')).toBe('513100.SH,510880.SH,510050.SH')
  expect(url.searchParams.get('weights')).toBe('0.530351,0.304241,0.165407')
  expect(url.searchParams.get('window_start')).toBe('2023-12-14')
  expect(url.searchParams.get('window_end')).toBe('2026-12-13')
})

it('批次2 九段骨架：多资产页段位齐全且按序，页头徽标与来源锚点常驻', async () => {
  // 运行前：页头锚点与页底折叠已在位（锚点不落空）。
  await render()
  expect(host.querySelector('header')?.querySelector('a[href="#page-sources"]')).not.toBeNull()
  expect(host.querySelector('#page-sources')).not.toBeNull()
  expect(host.querySelector('[aria-label="解释与限制"]')).not.toBeNull()

  await runTwo()
  await until(() => host.querySelector('[aria-label="结果概览"]') !== null, '结果概览')
  await until(() => host.querySelector('[aria-label="情景对比"] table') !== null, '情景表')

  const header = host.querySelector('header')!
  expect(header.textContent).toContain('已发布数据')
  expect(header.textContent).toContain('AI 分析与动作')

  const order = [
    '[role="tablist"]',
    '[aria-label="优化配置"]',
    '[aria-label="生效参数回显"]',
    '[aria-label="结果概览"]',
    '[aria-label="有效前沿"]',
    '[aria-label="情景对比"]',
    '[aria-label="权重分配"]',
    '[aria-label="解释与限制"]',
    '[aria-label="来源与口径"]',
    '[aria-label="下一步"]',
  ].map(selector => {
    const node = host.querySelector(selector)
    expect(node, '缺少段位: ' + selector).not.toBeNull()
    return Array.from(host.querySelectorAll('*')).indexOf(node!)
  })
  expect(order).toEqual([...order].sort((left, right) => left - right))

  // 段 6 解释与限制收本次口径（原文进折叠，正文不再挂口径长句）。
  const explain = host.querySelector<HTMLDetailsElement>('[aria-label="解释与限制"]')!
  expect(explain.textContent).toContain(NOTE)
  // 段 7 来源与口径：池、窗口与最后成功日。
  const sources = host.querySelector<HTMLDetailsElement>('#page-sources')!
  sources.open = true
  expect(sources.textContent).toContain('标的池 20 个标的（来自已发布日线）')
  expect(sources.textContent).toContain('窗口 2023-12-14 → 2026-12-13')
  expect(sources.textContent).toContain('覆盖最后成功日 2026-12-11')
  // 段 9 下一步：导出与核对覆盖（一键回测按 W8 留在结果区右上）。
  const next = host.querySelector('[aria-label="下一步"]')!
  expect(next.textContent).toContain('导出权重 CSV')
  expect(next.querySelector('a[href="/research/coverage"]')).not.toBeNull()
  expect(host.querySelector('a[href^="/backtest"]')).not.toBeNull()
})

it('批次2 空态：标的池返回空给带行动引导的一句，不渲染空选择区', async () => {
  vi.mocked(api.pbcioPortfolioSymbols).mockResolvedValue({ source: 'tushare', symbols: [] })
  await render()
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
  expect(host.textContent).toContain('标的池还没有可用标的')
  expect(host.querySelector('[aria-label="优化配置"] a[href="/research/coverage"]')).not.toBeNull()
  const chips = Array.from(host.querySelectorAll('button[aria-pressed]')).filter(button => button.getAttribute('role') !== 'tab')
  expect(chips).toHaveLength(0)
})

it('批次2 error 四要素：标的池接口失败给哪项失败、还能用什么与恢复动作', async () => {
  vi.mocked(api.pbcioPortfolioSymbols).mockRejectedValue(new Error('503 标的池服务不可用'))
  await render()
  await until(() => host.querySelector('[role="alert"]') !== null, '标的池 error 行')
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('标的池读取失败：503 标的池服务不可用')
  expect(alert.textContent).toContain('还能用：已加载的结果与单资产 Tab 不受影响')
  expect(alert.textContent).toContain('恢复：')
  const retry = Array.from(alert.querySelectorAll('button')).find(button => button.textContent === '重试')!
  expect(retry).toBeTruthy()
})
