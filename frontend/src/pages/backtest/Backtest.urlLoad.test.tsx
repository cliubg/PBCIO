// @vitest-environment jsdom
// W8 遗留收口: optimize「一键回测」URL 参数直驱——URL-only 打开回测页能回填表单。
// 两通道并存, 优先级 router state > URL > 默认; 与既有「载入复测」router state 用例零回归。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Backtest } from '../Backtest'
import type { DataStatus, ResearchCandidate, StrategyDetail } from '@/lib/api'
import { useBacktestTask } from '@/lib/backtestTask'

vi.mock('@/lib/api', () => ({
  api: {
  dataStatus: vi.fn(),
  enginePriceViews: vi.fn(),
  engineJobSnapshot: vi.fn(),
  dataIntegrity: vi.fn(async () => ({ report: null, blocking_assets: [], data_revisions: {} })),
  screenerStrategies: vi.fn(async () => ({ presets: [] })),
  strategyGet: vi.fn(async () => ({})),
  watchlistList: vi.fn(async () => ({ items: [] })),
  watchlistGroups: vi.fn(async () => ({ groups: [] })),
  positionPolicyList: vi.fn(async () => ({ policies: [] })),
  factorColumns: vi.fn(async () => ({ columns: [] })),
  factorLibrary: vi.fn(async () => ({ factors: [] })),
  instrumentSearch: vi.fn(async () => ({ results: [] })),
  customSignalsList: vi.fn(async () => ({ signals: [] })),
  customSignalsOptions: vi.fn(async () => ({ fields: [], operators: [] })),
  extDataList: vi.fn(async () => ({ items: [] })),
  capabilities: vi.fn(async () => ({ capabilities: {} })),
  settings: vi.fn(async () => ({ onboarding_completed: true, mode: 'api_key', has_tickflow_key: true })),
  preferences: vi.fn(async () => ({})),
  dataSources: vi.fn(async () => []),
  regimeRecompute: vi.fn(async () => ({ ok: true, computed: 0 })),
  strategySaveConfig: vi.fn(async () => ({ ok: true })),
  researchCandidateCreate: vi.fn(async () => ({})),
  },
  REGIME_STATE_LABELS: { strong: '强势' } as Record<string, string>,
  REGIME_STATE_COLORS: {} as Record<string, string>,
}))
vi.mock('@/lib/backtestTask', () => ({
  startBacktest: vi.fn(),
  stopBacktest: vi.fn(async () => {}),
  tryReconnect: vi.fn(() => false),
  clearBacktest: vi.fn(),
  useBacktestTask: vi.fn(),
}))

let host: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  sessionStorage.clear()
  localStorage.clear()
  const { api } = await import('@/lib/api')
  vi.mocked(api.enginePriceViews).mockResolvedValue([])
  vi.mocked(api.screenerStrategies).mockResolvedValue({ presets: [], load_errors: [], legacy_migration: undefined })
  vi.mocked(useBacktestTask).mockReturnValue(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  host.remove()
  vi.restoreAllMocks()
})

const busy = {
  indicators_ready: false, stats_pending: true,
  daily: null, enriched: null, etf_enriched: null,
} as unknown as DataStatus

type Entry = string | { pathname: string; search: string; state?: unknown }

async function renderPath(entry: Entry) {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}><Backtest /></QueryClientProvider>
    </MemoryRouter>,
  ))
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
}

async function until(predicate: () => boolean, label: string, timeoutMs = 3000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待超时: ' + label)
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  }
}

const MA_CROSS = {
  id: 'ma_cross', name: '均线金叉', source: 'custom',
  params: [], params_defaults: {}, basic_filter: {}, scoring: {}, scoring_directions: {},
  entry_signals: [], exit_signals: [], asset_types: ['stock'], timeframes: ['1d'],
} as unknown as StrategyDetail

it('URL-only 打开: 多资产 optimize 参数回填股票池与回测区间', async () => {
  const { api } = await import('@/lib/api')
  vi.mocked(api.dataStatus).mockResolvedValue(busy)
  await renderPath('/backtest?tab=strategy&from=optimize'
    + '&symbols=513100.SH,510880.SH&weights=0.600000,0.400000'
    + '&window_start=2023-12-14&window_end=2026-12-13')
  await until(() => host.textContent.includes('股票池 已限定 2 只'), '股票池回填')
  expect(host.textContent).toContain('2023-12-14')
  expect(host.textContent).toContain('2026-12-13')
})

it('URL-only 打开: 单资产 optimize 参数回填策略、标的与窗口', async () => {
  const { api } = await import('@/lib/api')
  vi.mocked(api.dataStatus).mockResolvedValue(busy)
  vi.mocked(api.strategyGet).mockResolvedValue(MA_CROSS)
  await renderPath('/backtest?tab=strategy&from=optimize-single'
    + '&symbols=600519.SH&strategy_id=ma_cross'
    + '&window_start=2022-01-01&window_end=2026-12-11')
  await until(() => host.textContent.includes('均线金叉'), '策略回填')
  expect(host.textContent).toContain('股票池 已限定 1 只')
  expect(host.textContent).toContain('2022-01-01')
  expect(host.textContent).toContain('2026-12-11')
})

it('router state 优先于 URL: 同达时按 state 回填, 不吃 URL 参数', async () => {
  const { api } = await import('@/lib/api')
  vi.mocked(api.dataStatus).mockResolvedValue(busy)
  const loadCandidate: ResearchCandidate = {
    id: 'state-candidate',
    kind: 'strategy',
    name: '状态候选（1 只）',
    source_id: 'factor.candidates',
    config: { symbols: '000001.SZ', start: '2024-01-02', end: '2025-01-03' },
    metrics: {},
    data_as_of: null,
    status: 'pending',
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  }
  await renderPath({
    pathname: '/backtest',
    search: '?tab=strategy&from=optimize'
      + '&symbols=513100.SH,510880.SH&weights=0.6,0.4'
      + '&window_start=2023-12-14&window_end=2026-12-13',
    state: { loadCandidate },
  })
  await until(() => host.textContent.includes('股票池 已限定 1 只'), 'state 回填')
  expect(host.textContent).toContain('2024-01-02')
  expect(host.textContent).toContain('2025-01-03')
  // URL 通道让位: 多资产两只与该窗口不出现在表单里
  expect(host.textContent).not.toContain('股票池 已限定 2 只')
  expect(host.textContent).not.toContain('2023-12-14')
})

it('普通回测链接(无 from): 走默认表单, 不误触发直驱回填', async () => {
  const { api } = await import('@/lib/api')
  vi.mocked(api.dataStatus).mockResolvedValue(busy)
  await renderPath('/backtest?tab=strategy')
  await until(() => host.textContent.includes('股票池'), '回测页渲染')
  await act(async () => { await new Promise(r => setTimeout(r, 80)) })
  expect(host.textContent).toContain('股票池 全市场')
  expect(host.textContent).not.toContain('股票池 已限定')
})
