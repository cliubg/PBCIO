import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { calendarDayDiff, marketPoints, median, windowStats } from './marketStats'
import { Notice } from './ui'

/**
 * 资产族色（2026-12-16 用户修订：深蓝系固收/深红系股票/深黄系商品/深绿系货币，
 * 同族深浅区分个股）。色值为 CSS 变量，亮色主题取方案深色值，
 * 暗色主题（TSP 默认）取同族提亮可辨识值，变量定义见 research.css。
 */
export const FAMILY_VARS = {
  bond: 'var(--fam-bond)',
  stock: 'var(--fam-stock)',
  commodity: 'var(--fam-com)',
  fx: 'var(--fam-fx)',
} as const

type Family = keyof typeof FAMILY_VARS


interface AssetSpec {
  key: string
  name: string
  symbol: string
  dataset: 'daily' | 'series'
  source?: string
  family: Family
  colorVar: string
  href: string
}

const indexHref = (symbol: string, market: string) => '/research/indices?' + new URLSearchParams({ symbol, market })

const QUADRANT_ASSETS: AssetSpec[] = [
  { key: 'csi300', name: '沪深300', symbol: '000300.SH', dataset: 'daily', family: 'stock', colorVar: 'var(--ov-s1)', href: indexHref('000300.SH', 'CN') },
  { key: 'csi500', name: '中证500', symbol: '000905.SH', dataset: 'daily', family: 'stock', colorVar: 'var(--ov-s2)', href: indexHref('000905.SH', 'CN') },
  { key: 'star50', name: '科创50', symbol: '000688.SH', dataset: 'daily', family: 'stock', colorVar: 'var(--ov-s3)', href: indexHref('000688.SH', 'CN') },
  { key: 'hsi', name: '恒生指数', symbol: 'HSI.HK', dataset: 'daily', source: 'eastmoney', family: 'stock', colorVar: 'var(--ov-s4)', href: indexHref('HSI.HK', 'HK') },
  { key: 'hstech', name: '恒生科技', symbol: 'HSTECH.HK', dataset: 'daily', source: 'hsi', family: 'stock', colorVar: 'var(--ov-s5)', href: indexHref('HSTECH.HK', 'HK') },
  { key: 'spx', name: '标普500', symbol: 'SPX.US', dataset: 'daily', family: 'stock', colorVar: 'var(--ov-s6)', href: indexHref('SPX.US', 'US') },
  { key: 'ndx', name: '纳斯达克100', symbol: 'NDX.US', dataset: 'daily', family: 'stock', colorVar: 'var(--ov-s7)', href: indexHref('NDX.US', 'US') },
  { key: 'csiBond', name: '中证全债', symbol: 'H11001.CSI', dataset: 'daily', family: 'bond', colorVar: 'var(--ov-bond)', href: '/research/bonds' },
  { key: 'goldEtf', name: '黄金ETF', symbol: '518880.SH', dataset: 'daily', family: 'commodity', colorVar: 'var(--ov-c1)', href: '/research/funds?' + new URLSearchParams({ symbol: '518880.SH' }) },
  { key: 'wti', name: '原油WTI', symbol: 'DCOILWTICO', dataset: 'series', family: 'commodity', colorVar: 'var(--ov-c2)', href: '/research/commodities?' + new URLSearchParams({ symbol: 'DCOILWTICO' }) },
  { key: 'dxy', name: '美元指数', symbol: 'DXY', dataset: 'series', family: 'fx', colorVar: 'var(--ov-f1)', href: '/research/fx?' + new URLSearchParams({ symbol: 'DXY' }) },
  { key: 'usdcny', name: '美元兑人民币', symbol: 'CFETS_USDCNY.CN', dataset: 'series', family: 'fx', colorVar: 'var(--ov-f2)', href: '/research/fx?' + new URLSearchParams({ symbol: 'CFETS_USDCNY.CN' }) },
]

/** 数据缺口资产：不足半年不入图、不参与计算（方案第四节）。 */
const GAP_ASSETS: AssetSpec[] = [
  { key: 'xau', name: '伦敦金现货', symbol: 'XAUUSD.FXCM', dataset: 'series', family: 'commodity', colorVar: 'var(--ov-c3)', href: '/research/commodities?' + new URLSearchParams({ symbol: 'XAUUSD.FXCM' }) },
  { key: 'xag', name: '伦敦银', symbol: 'XAGUSD.FXCM', dataset: 'series', family: 'commodity', colorVar: 'var(--ov-c4)', href: '/research/commodities?' + new URLSearchParams({ symbol: 'XAGUSD.FXCM' }) },
]

interface MarketCardSpec {
  key: string
  market: string
  name: string
  symbol: string
  dataset: 'daily' | 'series'
  source?: string
  href: string
}

const MARKET_CARDS: MarketCardSpec[] = [
  { key: 'sh', market: 'A股', name: '上证指数', symbol: '000001.SH', dataset: 'daily', href: indexHref('000001.SH', 'CN') },
  { key: 'hsi', market: '港股', name: '恒生指数', symbol: 'HSI.HK', dataset: 'daily', source: 'eastmoney', href: indexHref('HSI.HK', 'HK') },
  { key: 'spx', market: '美股', name: '标普500', symbol: 'SPX.US', dataset: 'daily', href: indexHref('SPX.US', 'US') },
]

export interface MarketAssetStat {
  key: string
  name: string
  symbol: string
  family: Family
  colorVar: string
  href: string
  dataset: 'daily' | 'series'
  source: string
  status: 'loading' | 'ok' | 'gap' | 'error'
  pointsCount: number
  first: string | null
  last: string | null
  returnPct: number | null
  volPct: number | null
  lagDays: number | null
}

export interface GapItem {
  key: string
  name: string
  note: string
}

export interface MarketCardStat {
  key: string
  market: string
  name: string
  href: string
  status: 'loading' | 'ok' | 'error'
  close: number | null
  changePct: number | null
  date: string | null
  lagDays: number | null
}

export interface MarketOverviewData {
  loading: boolean
  hasError: boolean
  assets: MarketAssetStat[]
  gapItems: GapItem[]
  cards: MarketCardStat[]
  computedCount: number
  medianReturnPct: number | null
  medianVolPct: number | null
  upCount: number
  downCount: number
  minReturnPct: number | null
  maxReturnPct: number | null
  spanPct: number | null
  topVols: MarketAssetStat[]
  bottomVols: MarketAssetStat[]
  sortedByReturn: MarketAssetStat[]
  maxDate: string | null
  sourceNames: string[]
  usLagDays: number | null
  usLatestDate: string | null
  refetch: () => void
}

const SOURCE_NAMES: Record<string, string> = {
  tushare: 'Tushare', eastmoney: 'Eastmoney', hsi: 'HSI', yahoo: 'Yahoo',
  eia: 'EIA', chinamoney: 'Chinamoney', tsp: '本地',
}

function sourceLabel(spec: { dataset: 'daily' | 'series'; source: string }, lagDays: number | null): string {
  const name = SOURCE_NAMES[spec.source] || spec.source || '本地'
  const kind = spec.dataset === 'series' ? '序列' : '日线'
  const lag = lagDays !== null && lagDays >= 3 ? '（滞后）' : ''
  return name + ' ' + kind + lag
}

function assetRowSource(rows: ResearchRow[], spec: AssetSpec): string {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const source = rows[index]?.source
    if (typeof source === 'string' && source) return source
  }
  return spec.source ?? ''
}

/** 首页全市场可视化：12 资产近半年收益×年化波动 + 三市场状态。数据全部来自方案第四节对照表的真实接口。 */
export function useMarketOverview(): MarketOverviewData {
  const start = useMemo(() => {
    const day = new Date(Date.now() - 300 * 86400000)
    return day.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  }, [])
  const specs: { key: string; dataset: 'daily' | 'series'; symbol: string; source: string; withWindow: boolean }[] = useMemo(() => {
    const quadrant = QUADRANT_ASSETS.map(spec => ({ key: spec.key, dataset: spec.dataset, symbol: spec.symbol, source: spec.source ?? '', withWindow: true }))
    const cards = MARKET_CARDS.filter(spec => !quadrant.some(item => item.key === spec.key))
      .map(spec => ({ key: spec.key, dataset: spec.dataset, symbol: spec.symbol, source: spec.source ?? '', withWindow: true }))
    // 缺口资产也按同一窗口取数：窗口满了（>=121 个交易日）就自动入图，不够才留在缺口区。
    const gaps = GAP_ASSETS.map(spec => ({ key: spec.key, dataset: spec.dataset, symbol: spec.symbol, source: spec.source ?? '', withWindow: true }))
    return [...quadrant, ...cards, ...gaps]
  }, [])
  const results = useQueries({
    queries: specs.map(spec => ({
      queryKey: QK.pbcioObservations(spec.dataset, {
        symbol: spec.symbol,
        ...(spec.source ? { source: spec.source } : {}),
        ...(spec.withWindow ? { start_date: start } : {}),
        limit: 2000,
      }),
      queryFn: () => api.pbcioObservations(spec.dataset, {
        symbol: spec.symbol,
        ...(spec.source ? { source: spec.source } : {}),
        ...(spec.withWindow ? { start_date: start } : {}),
        limit: 2000,
      }),
      staleTime: 300000,
      retry: false,
    })),
  })
  const byKey = new Map(specs.map((spec, index) => [spec.key, results[index]]))

  const toAsset = (spec: AssetSpec): MarketAssetStat => {
    const query = byKey.get(spec.key)
    if (!query?.data && query?.isLoading) {
      return { key: spec.key, name: spec.name, symbol: spec.symbol, family: spec.family, colorVar: spec.colorVar, href: spec.href, dataset: spec.dataset, source: '', status: 'loading', pointsCount: 0, first: null, last: null, returnPct: null, volPct: null, lagDays: null }
    }
    if (query?.isError || !query?.data) {
      return { key: spec.key, name: spec.name, symbol: spec.symbol, family: spec.family, colorVar: spec.colorVar, href: spec.href, dataset: spec.dataset, source: spec.source ?? '', status: 'error', pointsCount: 0, first: null, last: null, returnPct: null, volPct: null, lagDays: null }
    }
    const rows = query.data.rows ?? []
    const points = marketPoints(rows)
    const stats = windowStats(points)
    return {
      key: spec.key, name: spec.name, symbol: spec.symbol, family: spec.family, colorVar: spec.colorVar, href: spec.href,
      dataset: spec.dataset, source: assetRowSource(rows, spec),
      status: stats.available ? 'ok' : 'gap', pointsCount: points.length,
      first: stats.first, last: stats.last, returnPct: stats.returnPct, volPct: stats.volPct, lagDays: null,
    }
  }
  // 原「固定缺口」资产（伦敦金现货/伦敦银）：窗口数据够 121 个交易日就视为可入图资产，并入四象限/表现条/中位数；
  // 不够仍是缺口（gapItems）。两张图、族色与工具提示同其他资产。
  const quadrantStats = QUADRANT_ASSETS.map(toAsset)
  const gapStats = GAP_ASSETS.map(toAsset)
  const assets: MarketAssetStat[] = [...quadrantStats, ...gapStats.filter(item => item.status === 'ok')]

  const computed = assets.filter(item => item.status === 'ok')
  const returns = computed.map(item => item.returnPct as number)
  const vols = computed.map(item => item.volPct as number)
  const dates = computed.map(item => item.last).filter((date): date is string => Boolean(date))
  const maxDate = dates.length ? dates.sort().at(-1)! : null
  const cards: MarketCardStat[] = MARKET_CARDS.map(spec => {
    const query = byKey.get(spec.key)
    if (!query?.data && query?.isLoading) {
      return { key: spec.key, market: spec.market, name: spec.name, href: spec.href, status: 'loading', close: null, changePct: null, date: null, lagDays: null }
    }
    if (query?.isError || !query?.data) {
      return { key: spec.key, market: spec.market, name: spec.name, href: spec.href, status: 'error', close: null, changePct: null, date: null, lagDays: null }
    }
    const points = marketPoints(query.data.rows ?? [])
    if (points.length < 2) {
      return { key: spec.key, market: spec.market, name: spec.name, href: spec.href, status: 'error', close: null, changePct: null, date: null, lagDays: null }
    }
    const last = points.at(-1)!
    const previous = points.at(-2)!
    return {
      key: spec.key, market: spec.market, name: spec.name, href: spec.href, status: 'ok',
      close: last.value, changePct: (last.value / previous.value - 1) * 100, date: last.date,
      lagDays: null,
    }
  })
  // 滞后参考日 = 三市场卡最晚交易日（与方案「标普滞后 8 天」口径一致，不被 DXY 等系列资产拉偏）。
  const cardDates = cards.filter(card => card.status === 'ok' && card.date).map(card => card.date as string)
  const marketRef = cardDates.length ? cardDates.sort().at(-1)! : maxDate
  const cardsWithLag = cards.map(card => ({
    ...card,
    lagDays: marketRef && card.date ? calendarDayDiff(marketRef, card.date) : null,
  }))
  const withLag = computed.map(item => ({
    ...item,
    lagDays: marketRef && item.last ? calendarDayDiff(marketRef, item.last) : null,
  }))
  const spx = withLag.find(item => item.key === 'spx')

  const sortedByReturn = [...withLag].sort((left, right) => (right.returnPct ?? 0) - (left.returnPct ?? 0))
  const upCount = returns.filter(value => value > 0).length
  const downCount = returns.filter(value => value < 0).length
  const minReturnPct = returns.length ? Math.min(...returns) : null
  const maxReturnPct = returns.length ? Math.max(...returns) : null
  const spanPct = minReturnPct !== null && maxReturnPct !== null ? Math.abs(maxReturnPct - minReturnPct) : null
  const topVols = [...withLag].sort((left, right) => (right.volPct ?? 0) - (left.volPct ?? 0)).slice(0, 2)
  const bottomVols = [...withLag].sort((left, right) => (left.volPct ?? 0) - (right.volPct ?? 0)).slice(0, 2)

  const gapItems: GapItem[] = []
  for (const item of [...quadrantStats, ...gapStats]) {
    if (item.status === 'gap') {
      gapItems.push({ key: item.key, name: item.name, note: `仅 ${item.pointsCount} 个交易日（${item.first ?? '—'} 至 ${item.last ?? '—'}）` })
    } else if (item.status === 'error') {
      gapItems.push({ key: item.key, name: item.name, note: '读取失败' })
    }
  }

  const sourceNames = [...new Set(withLag.filter(item => item.source).map(item => SOURCE_NAMES[item.source] || item.source))].sort()
  const loading = results.some(result => result.isLoading && !result.data)
  const hasError = results.some(result => result.isError)

  return {
    loading: loading && !computed.length,
    hasError,
    assets: withLag,
    gapItems,
    cards: cardsWithLag,
    computedCount: computed.length,
    medianReturnPct: median(returns),
    medianVolPct: median(vols),
    upCount,
    downCount,
    minReturnPct,
    maxReturnPct,
    spanPct,
    topVols,
    bottomVols,
    sortedByReturn,
    maxDate,
    sourceNames,
    usLagDays: spx?.lagDays ?? null,
    usLatestDate: spx?.last ?? null,
    refetch: () => results.forEach(result => { void result.refetch() }),
  }
}

export const formatPct = (value: number | null, decimals: number) =>
  value === null ? '—' : (value > 0 ? '+' : '') + value.toFixed(decimals) + '%'

const mmdd = (date: string | null) => (date ? date.slice(5) : '—')

export function Hero({ data }: { data: MarketOverviewData }) {
  if (data.computedCount < 2 || data.medianReturnPct === null) return null
  const total = data.upCount + data.downCount
  const downPct = Math.round(data.downCount / total * 100)
  const upPct = 100 - downPct
  const medianVol = data.medianVolPct ?? 0
  const high = data.topVols.map(item => `${item.name} ${item.volPct?.toFixed(1)}%`).join('、')
  const low = data.bottomVols.map(item => `${item.name} ${item.volPct?.toFixed(1)}%`).join('、')
  return (
    <section aria-label="全市场核心结论" className="pb-hero rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-7 gap-y-4">
        <div className="min-w-[200px] shrink-0 border-r border-border pr-6 text-center">
          <div className={`text-[58px] font-extrabold leading-none tracking-tight tabular-nums ${data.medianReturnPct >= 0 ? 'text-bull' : 'text-bear'}`}>{formatPct(data.medianReturnPct, 1)}</div>
          <div className="mt-1.5 text-[13px] font-semibold text-foreground">{data.computedCount} 类资产近半年收益中位数</div>
        </div>
        <div className="min-w-[320px] flex-1 space-y-2">
          <div className="flex overflow-hidden rounded-md text-[12.5px] font-semibold text-white" title={`${data.downCount} 类资产下跌，${data.upCount} 类资产上涨`}>
            <span className="bg-bear px-2.5 py-1.5 text-center whitespace-nowrap" style={{ width: downPct + '%' }}>{data.downCount} 类资产下跌，占 {downPct}%</span>
            <span className="bg-bull px-2.5 py-1.5 text-center whitespace-nowrap" style={{ width: upPct + '%' }}>{data.upCount} 类资产上涨，占 {upPct}%</span>
          </div>
          <p className="text-xs leading-relaxed text-secondary">区间 <b className="font-semibold text-bear">{formatPct(data.minReturnPct, 2)}</b> 至 <b className="font-semibold text-bull">{formatPct(data.maxReturnPct, 2)}</b>，首尾相差 <b className="font-semibold text-foreground tabular-nums">{data.spanPct?.toFixed(1)}</b> 个百分点；中位年化波动 <b className="font-semibold text-foreground tabular-nums">{medianVol.toFixed(1)}%</b>。</p>
          <p className="text-xs leading-relaxed text-secondary">高波动端：{high}；低波动端：{low}。</p>
        </div>
      </div>
    </section>
  )
}

export function Quadrant({ data }: { data: MarketOverviewData }) {
  const computed = data.assets.filter(item => item.status === 'ok')
  if (computed.length < 2 || data.medianVolPct === null) return null
  const medianVol = data.medianVolPct
  const X0 = 58, X1 = 760, Y0 = 26, Y1 = 360
  const midX = (X0 + X1) / 2
  const maxVol = Math.max(...computed.map(item => item.volPct ?? 0), 10)
  const xRight = Math.ceil(maxVol / 10) * 10
  const returns = computed.map(item => item.returnPct ?? 0)
  const yMax = Math.max(10, Math.ceil(Math.max(...returns.map(Math.abs)) / 10) * 10)
  const px = (vol: number) => medianVol <= 0 ? X0 + vol / xRight * (X1 - X0) : vol <= medianVol ? X0 + (vol / medianVol) * (midX - X0) : midX + ((vol - medianVol) / Math.max(1, xRight - medianVol)) * (X1 - midX)
  const py = (ret: number) => Y1 - (ret + yMax) / (2 * yMax) * (Y1 - Y0)
  const zeroY = py(0)
  const xTicks = medianVol > 0 ? Array.from(new Set([0, Math.round(medianVol / 2 * 10) / 10, Math.round(medianVol * 10) / 10, Math.round((medianVol + xRight) / 2 * 10) / 10, xRight])) : [0, xRight / 2, xRight]
  const yTicks = [-yMax, -yMax / 2, 0, yMax / 2, yMax]
  const top = [...computed].sort((a, b) => (b.volPct ?? 0) - (a.volPct ?? 0))
  const bottom = [...computed].sort((a, b) => (a.volPct ?? 0) - (b.volPct ?? 0))
  const highCut = Math.floor(Math.min(...top.slice(0, 2).map(item => item.volPct ?? 0)) / 5) * 5
  const lowCut = Math.ceil(Math.max(...bottom.slice(0, 2).map(item => item.volPct ?? 0)))
  // 标签避让：候选方位逐个尝试，不压圆点、不压其他标签、不出版面。
  const pts = computed.map(item => ({ key: item.key, cx: px(item.volPct ?? 0), cy: py(item.returnPct ?? 0) }))
  const reserved = [
    { x0: midX - 60, x1: midX + 60, y0: Y0, y1: Y0 + 20 },
    { x0: X1 - 86, x1: X1, y0: zeroY - 20, y1: zeroY },
  ]
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [...reserved]
  const labelPos = new Map<string, { x: number; y: number; anchor: 'start' | 'end' | 'middle' }>()
  const cands: [number, number, 'start' | 'end' | 'middle'][] = [
    [10, -8, 'start'], [10, 15, 'start'], [-10, -8, 'end'], [-10, 15, 'end'],
    [0, -18, 'middle'], [0, 22, 'middle'], [10, -27, 'start'], [-10, -27, 'end'],
    [10, 34, 'start'], [-10, 34, 'end'], [0, -36, 'middle'], [0, 40, 'middle'],
    [10, -44, 'start'], [-10, -44, 'end'], [10, 52, 'start'], [-10, 52, 'end'],
    [0, -52, 'middle'], [0, 56, 'middle'], [24, 0, 'start'], [-24, 0, 'end'],
    [24, -20, 'start'], [-24, -20, 'end'], [24, 20, 'start'], [-24, 20, 'end'],
    [36, 0, 'start'], [-36, 0, 'end'], [36, -30, 'start'], [-36, -30, 'end'],
    [36, 30, 'start'], [-36, 30, 'end'], [0, -66, 'middle'], [0, 70, 'middle'],
    [12, -60, 'start'], [-12, -60, 'end'], [12, 64, 'start'], [-12, 64, 'end'],
  ]
  for (const item of [...computed].sort((a, b) => (a.volPct ?? 0) - (b.volPct ?? 0))) {
    const cx = px(item.volPct ?? 0); const cy = py(item.returnPct ?? 0)
    const w = [...item.name].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 12 : 7), 0) + 6
    let chosen: { x: number; y: number; anchor: 'start' | 'end' | 'middle' } | null = null
    for (const [dx, dy, anc] of cands) {
      const lx = anc === 'start' ? cx + dx : anc === 'end' ? cx + dx - w : cx + dx - w / 2
      const box = { x0: lx - 2, x1: lx + w + 2, y0: cy + dy - 11, y1: cy + dy + 4 }
      if (box.x0 < X0 || box.x1 > X1 || box.y0 < Y0 || box.y1 > Y1) continue
      if (placed.some(p => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0)) continue
      if (pts.some(p => p.cx > box.x0 - 6 && p.cx < box.x1 + 6 && p.cy > box.y0 - 6 && p.cy < box.y1 + 6 && p.key !== item.key)) continue
      chosen = { x: lx, y: cy + dy, anchor: anc }; placed.push(box); break
    }
    if (!chosen) {
      const right = cx < midX
      const lx = right ? cx + 10 : cx - 10 - w
      chosen = { x: lx, y: cy - 7, anchor: right ? 'start' : 'end' }
      placed.push({ x0: lx - 2, x1: lx + w + 2, y0: cy - 18, y1: cy - 3 })
    }
    labelPos.set(item.key, chosen)
  }
  const title = `近半年风险收益分化：${top[0].name}、${top[1].name}年化波动超 ${highCut}%，${bottom[0].name}、${bottom[1].name}不足 ${lowCut}%`
  return (
    <section aria-label="近半年风险收益四象限" className="pb-mp-card rounded-card border border-border bg-surface p-4">
      <h2 className="text-[15px] font-semibold">收益波动四象限</h2>
      <p className="mt-0.5 text-[11.5px] text-secondary">{title}</p>
      <svg viewBox="0 0 800 430" role="img" aria-label="近半年收益波动四象限散点图" className="mt-1 w-full">
        {xTicks.map(tick => <g key={'x' + tick}>
          <line x1={px(tick)} y1={Y0} x2={px(tick)} y2={Y1} style={{ stroke: Math.abs(tick - medianVol) < 0.01 ? 'hsl(var(--gold))' : 'hsl(var(--border))', strokeWidth: Math.abs(tick - medianVol) < 0.01 ? 1.6 : 1, strokeDasharray: Math.abs(tick - medianVol) < 0.01 ? '5 4' : undefined }} />
          <text x={px(tick)} y={Y1 + 18} textAnchor="middle" fontSize={12} fill="hsl(var(--fg-secondary))">{tick}%</text>
        </g>)}
        {yTicks.map(tick => <g key={'y' + tick}>
          <line x1={X0} y1={py(tick)} x2={X1} y2={py(tick)} style={{ stroke: tick === 0 ? 'hsl(var(--navy, 220 40% 30%))' : 'hsl(var(--border))', strokeWidth: tick === 0 ? 1.4 : 1 }} />
          <text x={X0 - 8} y={py(tick) + 4} textAnchor="end" fontSize={12} fill="hsl(var(--fg-secondary))">{tick > 0 ? '+' + tick : tick}</text>
        </g>)}
        <text x={midX + 4} y={Y0 + 14} fontSize={11.5} fill="hsl(var(--gold))">中位波动 {medianVol.toFixed(1)}%</text>
        <text x={X1 - 4} y={zeroY - 5} textAnchor="end" fontSize={11.5} fill="hsl(var(--fg-secondary))">0% 收益线</text>
        <line x1={X0} y1={Y1} x2={X1} y2={Y1} style={{ stroke: 'hsl(var(--border))' }} />
        <line x1={X0} y1={Y0} x2={X0} y2={Y1} style={{ stroke: 'hsl(var(--border))' }} />
        <text x={midX} y={Y1 + 38} textAnchor="middle" fontSize={12} fill="hsl(var(--fg-secondary))">年化波动率（%）</text>
        <text transform={`rotate(-90 15 ${(Y0 + Y1) / 2})`} x={15} y={(Y0 + Y1) / 2} textAnchor="middle" fontSize={12} fill="hsl(var(--fg-secondary))">近半年收益（%）</text>
        {computed.map(item => {
          const cx = px(item.volPct ?? 0); const cy = py(item.returnPct ?? 0)
          const lp = labelPos.get(item.key)!
          const tooltip = `${item.name}；近半年 ${formatPct(item.returnPct, 2)}；年化波动 ${item.volPct?.toFixed(1)}%；截止 ${item.last ?? '—'}；${sourceLabel({ dataset: item.dataset, source: item.source }, item.lagDays)}`
          return (
            <Link key={item.key} to={item.href} aria-label={tooltip} className="ovq-point">
              <title>{tooltip}</title>
              <circle cx={cx} cy={cy} r="6" style={{ fill: item.colorVar }} stroke="hsl(var(--surface))" strokeWidth={2} />
              <text className="ovq-label" x={lp.x} y={lp.y} textAnchor={lp.anchor} fontSize={11.5} fill="hsl(var(--fg-primary))" stroke="hsl(var(--surface))" strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
                <tspan style={{ fill: item.colorVar }}>{item.name}</tspan>
              </text>
            </Link>
          )
        })}
      </svg>
      {data.gapItems.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
          <span className="font-medium text-foreground">数据缺口（未入图）</span>
          {data.gapItems.map(item => <span key={item.key} className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded-full border-2 border-dashed border-muted" />{item.name}（{item.note}）</span>)}
        </div>
      )}
    </section>
  )
}

export function Bars({ data }: { data: MarketOverviewData }) {
  const rows = data.sortedByReturn
  if (rows.length < 2 || data.minReturnPct === null || data.maxReturnPct === null) return null
  const minRet = data.minReturnPct
  const maxRet = data.maxReturnPct
  const lo = Math.floor(minRet / 10) * 10
  const hi = Math.max(10, Math.ceil(maxRet / 10) * 10)
  const span = hi - lo
  const pos = (v: number) => (v - lo) / span * 100
  const ticks = Array.from(new Set([lo, lo + span / 2, 0, hi])).filter((t, i, arr) => arr.indexOf(t) === i)
  const top = rows[0]
  const bottom = rows[rows.length - 1]
  const title = data.upCount > 0
    ? `近半年 ${data.upCount} 类资产上涨：${top.name} ${formatPct(top.returnPct, 2)} 领跑，${bottom.name} ${formatPct(bottom.returnPct, 2)} 垫底`
    : `近半年全部下跌：${bottom.name} ${formatPct(bottom.returnPct, 2)} 垫底，${top.name} ${formatPct(top.returnPct, 2)} 跌幅最小`
  const scale = (key: string) => <div key={key} className="pb-bars-scale" aria-hidden="true">
    {ticks.map(t => {
      const p = pos(t)
      const transform = p > 82 ? 'translateX(-100%)' : p < 10 ? 'translateX(0)' : 'translateX(-50%)'
      return <span key={t} style={{ left: `${p}%`, transform }}>{t > 0 ? '+' + t : t}%</span>
    })}
  </div>
  return (
    <section aria-label="资产表现条" className="pb-mp-card rounded-card border border-border bg-surface p-4">
      <h2 className="text-[15px] font-semibold">资产表现条</h2>
      <p className="mt-0.5 text-[11.5px] text-secondary">{title}</p>
      <div className="pb-bars-head"><span>资产</span>{scale('h')}<span>日期</span><span>收益</span></div>
      <div className="mt-0.5 flex flex-col gap-[3px]">
        {rows.map(item => {
          const value = item.returnPct ?? 0
          const positive = value >= 0
          const left = Math.min(pos(value), pos(0))
          const width = Math.abs(pos(value) - pos(0))
          const tooltip = `${item.name}；近半年 ${formatPct(item.returnPct, 2)}；年化波动 ${item.volPct?.toFixed(1)}%；截止 ${item.last ?? '—'}；${sourceLabel({ dataset: item.dataset, source: item.source }, item.lagDays)}`
          return (
            <Link key={item.key} to={item.href} title={tooltip} className="pb-bar-row grid grid-cols-[84px_minmax(0,1fr)_44px_58px] items-center gap-2 rounded px-1 py-[1px] text-[11.5px] no-underline hover:bg-elevated">
              <span className="truncate font-medium" style={{ color: item.colorVar }}>{item.name}</span>
              <span className="pb-bars-track relative h-2.5 rounded-[3px] bg-elevated">
                <i aria-hidden="true" className="pb-bars-zero" style={{ left: `${pos(0)}%` }} />
                <i aria-hidden="true" className={`pb-bar-fill absolute top-0 bottom-0 rounded-[2px] ${positive ? 'bg-bull' : 'bg-bear'}`} style={{ left: `${left}%`, width: `${Math.max(2, width)}%` }} />
              </span>
              <span className="text-right text-[10.5px] tabular-nums text-muted">{mmdd(item.last)}</span>
              <span className={`text-right font-semibold tabular-nums ${positive ? 'text-bull' : 'text-bear'}`}>{formatPct(item.returnPct, 2)}</span>
            </Link>
          )
        })}
      </div>
      <div className="pb-bars-foot">{scale('f')}</div>
    </section>
  )
}

export function MarketPerformance({ data }: { data?: MarketOverviewData }) {
  if (!data || data.computedCount < 2 || data.medianVolPct === null) return null
  return <div aria-label="近半年市场表现" className="pb-mp-grid"><Quadrant data={data} /><Bars data={data} /></div>
}

export function MarketCards({ data }: { data: MarketOverviewData }) {
  const cards = data.cards.filter(card => card.status === 'ok')
  if (cards.length === 0) return null
  const changes = cards.map(card => Math.sign(card.changePct ?? 0))
  const allDown = changes.every(value => value < 0)
  const allUp = changes.every(value => value > 0)
  const direction = allDown ? '齐跌' : allUp ? '齐涨' : '涨跌互现'
  const parts = cards.map(card => `${card.name} ${formatPct(card.changePct, 2)}`)
  const lagged = cards.filter(card => (card.lagDays ?? 0) >= 1)
  const title = `最新交易日三市${direction}：${parts.join('，')}`
  return (
    <section aria-label="市场状态" className="rounded-card border border-border bg-surface p-4">
      <h2 className="font-medium">{title}</h2>
      {lagged.length > 0 && (
        <p className="mt-1 text-xs text-secondary">
          {lagged.map(card => `${card.market}${card.name} 截至 ${card.date}，滞后 ${card.lagDays} 天`).join('；')}。
        </p>
      )}
      <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
        {cards.map(card => (
          <Link key={card.key} to={card.href} className="pb-mcard block rounded-lg border border-border p-2.5 no-underline hover:border-accent/60 hover:bg-elevated/60">
            <div className="text-xs text-secondary">{card.market}</div>
            <div className="mt-0.5 text-[13px] font-semibold text-foreground">
              {card.name}
              {(card.lagDays ?? 0) >= 1 && <span className="ml-1.5 rounded border border-warning/40 bg-warning/10 px-1 align-[1px] text-[10.5px] font-normal text-warning">滞后 {card.lagDays} 天</span>}
            </div>
            <div className="mt-1 text-[21px] font-bold tabular-nums text-foreground">
              {card.close?.toFixed(2)}
              <span className={`ml-1.5 text-[13px] font-semibold ${(card.changePct ?? 0) >= 0 ? 'text-bull' : 'text-bear'}`}>{formatPct(card.changePct, 2)}</span>
            </div>
            <div className="mt-0.5 text-[11.5px] tabular-nums text-muted">{card.date} 收盘</div>
          </Link>
        ))}
      </div>
    </section>
  )
}

export function MarketSourceFooter({ data }: { data: MarketOverviewData }) {
  if (!data.sourceNames.length) return null
  const usNote = data.usLagDays !== null && data.usLagDays >= 1
    ? `美股 Yahoo 源截至 ${data.usLatestDate}（滞后 ${data.usLagDays} 天）`
    : ''
  const gapNote = data.gapItems.length
    ? data.gapItems.map(item => `${item.name} ${item.note}`).join('；') + '，不入图。'
    : ''
  return (
    <p className="mt-2 border-t border-border pt-2 text-[10.5px] leading-relaxed text-muted">
      资料来源：本地 API（{data.sourceNames.join('、')}）{data.maxDate ? `，截至 ${data.maxDate}` : ''}；{usNote}；{gapNote}
    </p>
  )
}

export function MarketOverview({ data }: { data: MarketOverviewData }) {
  if (data.computedCount === 0 && data.loading) {
    return <Notice loading subject="全市场行情" />
  }
  if (data.computedCount === 0 && data.hasError && data.gapItems.length > 0) {
    return <Notice error={new Error('全市场行情读取失败')} subject="全市场行情" stillWorks="后台管理与资产研究入口照常可用" onRetry={data.refetch} />
  }
  if (data.computedCount === 0) return null
  return (
    <div className="space-y-3.5">
      <Hero data={data} />
      <Quadrant data={data} />
      <Bars data={data} />
      <MarketCards data={data} />
    </div>
  )
}
