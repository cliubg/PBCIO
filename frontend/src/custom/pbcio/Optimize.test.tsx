// @vitest-environment jsdom
// task-42 组合优化页单测：双方法切换 / 权重合计 100% / CSV 下载 / 空态 reason / 20 chips。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { PortfolioOptimizeResult } from '@/lib/pbcioTypes'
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
    asset_stats: { '000300.SH': { observations: 724, first_date: '2023-12-15', last_date: '2026-12-11' } },
    note: NOTE,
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
  const chip = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(item => item.textContent === symbol)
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

it('标的池渲染 20 个逐代码 chips 且可多选', async () => {
  await renderPool()
  expect(host.textContent).toContain('标的池（20 个 · 已选 0）')
  expect(host.querySelectorAll('button[aria-pressed]:not([role="tab"])')).toHaveLength(20)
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
  expect(host.textContent).toContain('禁止混用')
  expect(host.textContent).toContain('v1 四段沿用')

  await act(async () => buttonByText('单资产参数优化').click())
  await until(() => (host.textContent || '').includes('参数空间配置'), '单资产 Tab 壳')
  expect(host.querySelector('[aria-label="参数空间配置"]')).not.toBeNull()
  expect(host.textContent).toContain('POST /api/custom/pbcio/single/optimize')
  expect(host.textContent).toContain('S1 已上线 #77')
  expect(host.textContent).not.toContain('在建')
  expect(host.textContent).not.toContain('未上线')
  expect(host.querySelector('[aria-label="结果排名"]')).toBeNull()

  await act(async () => buttonByText('多资产组合优化').click())
  await until(() => (host.textContent || '').includes('标的池（'), '回到多资产 Tab')
  expect(host.querySelector('[aria-label="参数空间配置"]')).toBeNull()
  expect(host.textContent).toContain('标的池（20 个 · 已选 0）')
})
