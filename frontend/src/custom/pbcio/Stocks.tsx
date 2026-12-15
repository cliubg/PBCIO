import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { AnalysisKChart } from '@/components/stock-analysis/AnalysisKChart'
import { StockPanel } from '@/components/StockPanel'
import { Dashboard } from '@/pages/Dashboard'
import { api, type KlineRow } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchRow } from '@/lib/pbcioTypes'
import type { AssistantContext } from '@/custom/assistant/client'
import { IndexAnalysisPanel } from './IndexAnalysisPanel'
import { IndexConstituentOverview } from './index-analysis/IndexConstituentOverview'
import { InstrumentCoverageTimeline } from './index-analysis/InstrumentCoverageTimeline'
import { IndexMarketOverview } from './index-analysis/MarketOverview'
import { MarketEnvironmentPanel } from './index-analysis/MarketEnvironmentPanel'
import {
  ActionableError, Button, CatalogEntries, CatalogLayout, ComparisonChart, DateRange, inputClass, initialDates, LineChart, Notice, Records, ResearchHeader, securityTypeLabel,
  Tabs, Metrics, actionError, basisLabel, displayValue, formatNumber, signedNumber, usePageContext, useSelection,
} from './ui'
import { IndexDiscovery } from './index-research/IndexDiscovery'

const VIEWS = [['overview', '市场概览（A股）'], ['index', '指数'], ['sector', '行业与主题']] as const
const SOURCE_LABELS: Record<string, string> = {
  tsp: '本机原生历史',
  tushare: 'Tushare',
  tickflow: 'TickFlow',
  'pbcio.demo.bundle': '内置演示数据',
  yahoo: 'Yahoo Finance',
  sec: 'SEC',
  csi: '中证指数',
  fred: 'FRED',
  ifind: '同花顺 iFinD',
  csrc_eid: '中国证监会',
  eastmoney: '东方财富',
  sina: '新浪财经',
  shiller: 'Robert Shiller',
}

function sourceLabel(value: unknown): string {
  const sourceId = String(value || '').trim()
  if (!sourceId) return '来源未说明'
  return SOURCE_LABELS[sourceId.toLowerCase()] || sourceId
}

function periodStart(day: string, frequency: string) {
  const date = new Date(day + 'T00:00:00Z')
  if (frequency === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  else date.setUTCDate(1)
  return date.toISOString().slice(0, 10)
}

function InstrumentChart({ symbol, start, end, isIndex = false, latestAvailableDate, latestAvailableLoading = false, latestAvailableError, showSummary = true }: {
  symbol: string
  start: string
  end: string
  isIndex?: boolean
  latestAvailableDate?: string
  latestAvailableLoading?: boolean
  latestAvailableError?: unknown
  showSummary?: boolean
}) {
  const { update } = useSelection()
  const [frequency, setFrequency] = useState('daily')
  const params = { symbol, start_date: start, end_date: end }
  const history = useQuery({ queryKey: QK.pbcioObservations('daily', params), queryFn: () => api.pbcioObservations('daily', params), enabled: !!symbol })
  const technical = useQuery({ queryKey: QK.pbcioTechnical(symbol, start, end), queryFn: () => api.pbcioTechnical(symbol, start, end), enabled: !!symbol && frequency !== 'native' })
  const levelGroups = technical.data?.levels
  const levels = levelGroups && Object.values(levelGroups).some(group => group.length > 0) ? levelGroups : undefined
  const rows = useMemo<KlineRow[]>(() => {
    const daily = (history.data?.rows ?? []).filter(row => ['open', 'high', 'low', 'close'].every(key => typeof row[key] === 'number' && Number.isFinite(row[key]) && Number(row[key]) > 0))
      .map<KlineRow>(row => ({ ...row, date: String(row.date), open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close), volume: typeof row.volume === 'number' ? row.volume : undefined }))
    if (frequency === 'daily' || frequency === 'native') return daily
    const groups = new Map<string, KlineRow>()
    for (const row of daily) {
      const key = periodStart(row.date, frequency)
      const old = groups.get(key)
      groups.set(key, old ? { ...old, high: Math.max(old.high, row.high), low: Math.min(old.low, row.low), close: row.close, volume: old.volume != null && row.volume != null ? old.volume + row.volume : undefined } : { ...row, date: key })
    }
    return [...groups.values()]
  }, [history.data, frequency])
  const closeOnlyRows = useMemo(() => {
    if (rows.length || frequency === 'native') return []
    const daily = (history.data?.rows ?? []).flatMap(row =>
      typeof row.date === 'string' && typeof row.close === 'number' && Number.isFinite(row.close) && row.close > 0
        ? [{ ...row, date: row.date }]
        : [])
    if (frequency === 'daily') return daily
    const closes = new Map<string, ResearchRow>()
    for (const row of daily) closes.set(periodStart(row.date, frequency), row)
    return [...closes.values()]
  }, [history.data, rows.length, frequency])
  const lastObservation = history.data?.rows.at(-1)
  const historySettled = history.isSuccess && !history.isFetching
  const gapSettled = historySettled && !latestAvailableLoading
  const hasPublishedHistory = Boolean(latestAvailableDate)
  const chartError = history.error || (!latestAvailableDate ? latestAvailableError : undefined)
  const hasChartError = Boolean(history.error) || (!latestAvailableDate && Boolean(latestAvailableError))
  // A latest published date is stronger evidence than an empty-window
  // response. Do not let a stale generic observation reason send the user
  // back to data management when the only issue is the selected date range.
  const emptyReason = hasPublishedHistory
    ? `${start} 至 ${end} 与已发布日期没有交集。该标的最近已有收盘数据，最新日期为 ${latestAvailableDate}；可直接查看最近一年，不需要重复同步。`
    : history.data?.reason || (latestAvailableError
      ? '已发布历史为空，且最新覆盖日期读取失败；请展开“来源与更新”查看来源卡片和同步任务状态。'
      : isIndex
        ? `${start} 至 ${end} 未取到 ${symbol} 的日线；覆盖查询已经完成，但目录和最新行情都没有返回可用发布日期。请在“来源与更新”核对来源卡片和同步日志。`
        : `${start} 至 ${end} 未取到 ${symbol} 的已发布日线。请先在数据管理核对标的、来源和同步区间。`)
  const useRecentYear = () => {
    if (!latestAvailableDate) return
    const latest = new Date(latestAvailableDate + 'T00:00:00Z')
    if (!Number.isFinite(latest.getTime())) return
    const first = new Date(latest)
    first.setUTCFullYear(first.getUTCFullYear() - 1)
    update({ start: first.toISOString().slice(0, 10), end: latestAvailableDate })
  }
  return <section className="space-y-4">
    {isIndex && <InstrumentCoverageTimeline start={start} end={end} rows={history.data?.rows ?? []}
      summary={history.data?.summary} latestDate={latestAvailableDate} source={history.data?.source} />}
    {showSummary && !!history.data?.rows.length && <Metrics items={[
      { label: '区间价格变化', value: signedNumber(typeof history.data.summary.change_ratio === 'number' ? history.data.summary.change_ratio * 100 : null) + '%', note: '所选来源的价格变化' },
      { label: '价格最大回撤', value: formatNumber(typeof history.data.summary.max_drawdown_ratio === 'number' ? history.data.summary.max_drawdown_ratio * 100 : null) + '%', note: '按有效价格观测计算' },
      { label: '实际观察区间', value: displayValue(history.data.summary.count) + ' 日', note: String(history.data.summary.start_date || '') + ' 至 ' + String(history.data.summary.end_date || '') },
    ]} />}
    <Tabs value={frequency} choices={[
      ['daily', '日线技术'], ['week', '周线'], ['month', '月线'],
      ...(/\.(SH|SZ|BJ)$/.test(symbol) ? [['native', '日线与分时'] as const] : []),
    ]} onChange={setFrequency} />
    <Notice loading={history.isLoading || history.isFetching && !history.data?.rows.length}
      empty={!hasChartError && gapSettled && !history.data?.rows.length ? emptyReason : undefined} />
    {hasChartError && <ActionableError
      title="行情数据暂时无法读取"
      action="请重试，或前往“来源与更新”检查数据源配置。"
      error={chartError}
      technicalLabel="行情错误技术详情"
    />}
    {historySettled && !history.data?.rows.length && latestAvailableLoading && <Notice loading />}
    {gapSettled && !history.data?.rows.length && hasPublishedHistory && (
      <div className="-mt-3">
        <Button onClick={useRecentYear}>查看最近一年指数行情</Button>
      </div>
    )}
    {!!history.data?.rows.length && history.data.rows.length < 30 && <p className="text-xs text-secondary">所选区间实际发布 {history.data.rows.length} 个观察日，未以零变动代替未取得的历史；上市、停牌及来源覆盖需分别核对。</p>}
    {!!closeOnlyRows.length && <>
      <LineChart rows={closeOnlyRows} field="close" scope={symbol + '-close-' + frequency}
        unit={isIndex ? '原指数收盘点位' : '收盘价' + (lastObservation?.currency ? `（${lastObservation.currency}）` : '')} />
      <p className="text-xs text-secondary">当前来源提供收盘序列，四价和成交量以实际提供字段为准。</p>
    </>}
    {frequency === 'native' ? <StockPanel symbol={symbol} showIntraday dateRange={{ start, end }} height={620} /> : !!rows.length && <>
      <AnalysisKChart rows={rows} scopeKey={symbol + frequency} height={440}
        levels={levels} dailyLevelReference={frequency !== 'daily'}
        series={frequency === 'daily' ? technical.data?.series : undefined} seriesDates={frequency === 'daily' ? technical.data?.dates : undefined} />
      <Notice loading={technical.isLoading}
        empty={!technical.error && technical.isSuccess && !levels ? '当前区间暂无日线关键价位。' : undefined} />
      {technical.error && <ActionableError
        title="技术指标暂时无法读取"
        action="请重试，或前往“来源与更新”检查技术数据服务。"
        error={technical.error}
        technicalLabel="技术指标错误技术详情"
      />}
    </>}
    {frequency !== 'native' && !!(rows.length || closeOnlyRows.length) && <div className="text-sm text-secondary">
      {rows.length || closeOnlyRows.length} 个有效周期 · 实际观察 {String(history.data?.summary.start_date || history.data?.rows[0]?.date || '—')} 至 {String(history.data?.summary.end_date || lastObservation?.date || '—')} · 来源 {sourceLabel(lastObservation?.source)}
      {' · 价格口径 ' + (isIndex && lastObservation?.price_basis === 'raw' ? '原指数点位（收益版本按源披露）' : basisLabel(lastObservation?.price_basis))}
      {history.data?.rows.every(row => row.volume == null) && ' · 来源未提供标准化成交量'}
    </div>}
  </section>
}

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function percent(value: unknown, digits = 2): string {
  const number = numeric(value)
  return number === null ? '—' : `${number > 0 ? '+' : ''}${number.toFixed(digits)}%`
}

function SampleIndexDiagnostic({ symbol, start, end, bundleId }: { symbol: string; start: string; end: string; bundleId: string }) {
  const params = { asset_type: 'index', symbol, start_date: start, end_date: end, bundle_id: bundleId }
  const history = useQuery({
    queryKey: QK.pbcioSampleObservations('daily', params),
    queryFn: () => api.pbcioSampleObservations('daily', params),
    enabled: true,
  })
  const rows = history.data?.rows ?? []
  const closes = rows.map(row => numeric(row.close)).filter((value): value is number => value !== null && value > 0)
  const periodReturn = closes.length > 1 ? (closes.at(-1)! / closes[0]! - 1) * 100 : null

  return (
    <section className="space-y-4" aria-label="指数样本诊断">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-accent/30 bg-accent/[0.06] p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold text-foreground">{symbol}</h2><span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent">sample · synthetic</span></div>
          <p className="mt-1 text-xs text-secondary">指数样本诊断 · 只读取内置样本日线；不调用恐贪、估值分位、相对强弱或真实来源健康接口。</p>
        </div>
        <span className="rounded-full bg-elevated px-2.5 py-1 text-xs text-secondary">{rows.length} 行 · 截止 {history.data?.coverage.last_date || '—'}</span>
      </div>
      <Notice error={history.error} loading={history.isLoading} />
      {history.error && <Button onClick={() => void history.refetch()}>重试样本</Button>}
      {!!rows.length && <>
        <div className="rounded-lg border border-border p-3 text-sm text-secondary">
          样本窗口 {String(history.data?.coverage.first_date || rows[0]?.date || '—')} → {String(history.data?.coverage.last_date || rows.at(-1)?.date || '—')}
          {periodReturn !== null && <> · 区间收益 {percent(periodReturn)}</>}
        </div>
        <LineChart rows={rows} field="close" scope={`pbcio-sample-${symbol}`} unit="内置演示指数点位" />
        <Records rows={rows.slice().reverse()} columns={[['date', '交易日'], ['close', '收盘点位'], ['source', '来源'], ['price_basis', '价格口径']]} />
      </>}
      <div className="rounded-md border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
        样本不足：22 个交易日不满足恐贪、估值分位和相对强弱的完整历史要求。本页只展示实际样本观察，不显示零值、中性分或伪造结论。
      </div>
    </section>
  )
}

export function Stocks({ focus }: { focus?: 'index' } = {}) {
  const { params, update } = useSelection()
  const [locationParams, setLocationParams] = useSearchParams()
  const qc = useQueryClient()
  const defaults = initialDates()
  // 个股研究标签已删除（2026-12-16 用户指令）：旧 ?tab=stock 首帧即按市场概览渲染，
  // 随后用 replace 改写地址栏，防止死链（P5）；不跳 /stock-analysis，个股研究由其原装承接。
  const tab = focus === 'index' ? 'index' : (params.get('tab') === 'stock' ? 'overview' : params.get('tab') || 'overview')
  useEffect(() => {
    if (focus === 'index' || locationParams.get('tab') !== 'stock') return
    setLocationParams(previous => {
      const next = new URLSearchParams(previous)
      next.set('tab', 'overview')
      return next
    }, { replace: true })
  }, [focus, locationParams, setLocationParams])
  const market = params.get('market') || 'CN'
  const symbol = params.get('symbol') || ''
  const start = params.get('start') || defaults.start
  const end = params.get('end') || defaults.end
  const isSample = params.get('data_mode') === 'sample'
  const bundleId = params.get('bundle_id') || 'pbcio-demo-2026-12-01-v1'
  const sampleAssetType: 'stock' | 'index' = focus === 'index' || tab === 'index' || tab === 'sector' ? 'index' : 'stock'
  const sampleParams = {
    asset_type: sampleAssetType,
    symbol,
    start_date: start,
    end_date: end,
    bundle_id: bundleId,
  }
  const sampleHistory = useQuery({
    queryKey: QK.pbcioSampleObservations('daily', sampleParams),
    queryFn: () => api.pbcioSampleObservations('daily', sampleParams),
    enabled: isSample && !!symbol,
  })
  const search = params.get('q') || ''
  const category = params.get('category') || ''
  const exchange = params.get('exchange') || ''
  const securityType = params.get('security_type') || ''
  const offset = Number(params.get('offset') || 0)
  const scope = params.get('scope') || 'common'
  // 个股研究标签删除后，目录只在 index/sector 两个标签下渲染，asset_type 恒为 index。
  const catalogParams = { asset_type: 'index', market, q: search, category, exchange, security_type: securityType, common_only: tab === 'index' && scope === 'common' && !search && !category ? 1 : 0, offset, limit: 40 }
  const directory = useQuery({ queryKey: QK.pbcioCatalog(catalogParams), queryFn: () => api.pbcioCatalog(catalogParams), enabled: !isSample && tab !== 'overview' && tab !== 'basis' })
  const selectedQuery = { q: symbol, limit: 20 }
  const selected = useQuery({ queryKey: QK.pbcioCatalog(selectedQuery), queryFn: () => api.pbcioCatalog(selectedQuery), enabled: !!symbol && !isSample })
  const entity = selected.data?.items.find(row => row.symbol === symbol)
  const directoryEntity = (directory.data?.items ?? []).find(row => row.symbol === symbol)
  const quoteParams = { symbol, limit: 2 }
  const latestQuote = useQuery({ queryKey: QK.pbcioObservations('daily', quoteParams), queryFn: () => api.pbcioObservations('daily', quoteParams), enabled: !!symbol && !isSample, refetchInterval: isSample ? false : 60000 })
  // IDX-ALIAS-01 successor：前端不猜映射。旧 URL 先原样请求，只有当后端
  // observations 对同一请求回读出不同的官方 symbol 时，才用 replace 更新地址；
  // 后端没有 canonical 回应时 URL 保持原样。
  const quotedSymbol = isSample
    ? String(sampleHistory.data?.object.id || sampleHistory.data?.rows[0]?.symbol || '')
    : typeof latestQuote.data?.symbol === 'string' ? latestQuote.data.symbol : ''
  useEffect(() => {
    const current = locationParams.get('symbol') || ''
    if (current && quotedSymbol && quotedSymbol !== current) {
      setLocationParams(previous => {
        const next = new URLSearchParams(previous)
        next.set('symbol', quotedSymbol)
        return next
      }, { replace: true })
    }
  }, [quotedSymbol, locationParams, setLocationParams])
  // fail closed：只有后端目录按当前代码返回了同码对象（entity）才视为身份已确认，
  // 才允许把 symbol 写入比较集与页面 AI 上下文；别名查询会命中官方行、find 失败，
  // 因此确认前一律不发布，前端不参与任何判断。
  const sampleIdentityConfirmed = isSample && (
    sampleHistory.data?.object.id === symbol || sampleHistory.data?.rows[0]?.symbol === symbol
  )
  const identityConfirmed = Boolean(entity) || sampleIdentityConfirmed
  const isIndexDetailRoute = focus === 'index' || tab === 'index'
  // 指数详情必须先由后端目录确认同码对象；加载、失败、空目录和非同码响应都 fail closed。
  const identityBlocked = isIndexDetailRoute && !identityConfirmed
  const [confirmedSymbols, setConfirmedSymbols] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (identityConfirmed && symbol) setConfirmedSymbols(prev => new Set(prev).add(symbol))
  }, [identityConfirmed, symbol])
  const quote = (isSample ? sampleHistory.data?.rows.at(-1) : latestQuote.data?.rows.at(-1))
  const directoryLatestDate = typeof entity?.latest_date === 'string' && entity.latest_date
    ? entity.latest_date
    : typeof directoryEntity?.latest_date === 'string' && directoryEntity.latest_date
      ? directoryEntity.latest_date
      : undefined
  const latestPublishedDate = typeof quote?.date === 'string' ? quote.date : directoryLatestDate
  const latestPublishedPending = !latestPublishedDate && (
    isSample
      ? sampleHistory.isLoading || sampleHistory.isFetching && !sampleHistory.data
      : selected.isLoading || selected.isFetching && !selected.data ||
        latestQuote.isLoading || latestQuote.isFetching && !latestQuote.data
  )
  const latestPublishedError = !latestPublishedDate
    ? isSample ? sampleHistory.error : latestQuote.error ?? selected.error
    : undefined
  const [compareSymbols, setCompareSymbols] = useState<string[]>([])
  const pagePath = focus === 'index'
    ? '资产研究 / 指数研究'
    : '资产研究 / 股票 / ' + (VIEWS.find(([key]) => key === tab)?.[1] ?? '指数基差')
  const headerContext: AssistantContext = {
    page_id: focus === 'index' || tab === 'index' ? 'asset.index.detail' : 'asset.stock.general',
    // 逐页授权（P1-7）：指数详情下发 favorite/reminder/sync；列表态只发 sync。
    action_ids: focus === 'index' || tab === 'index'
      ? symbol
        ? ['research_favorite', 'research_reminder', 'research_sync']
        : ['research_sync']
      : [],
    domain: '资产研究', asset_type: tab === 'index' || tab === 'sector' ? 'index' : 'stock',
    market: tab === 'overview' ? 'CN' : market,
    symbol: identityConfirmed ? symbol : undefined,
    symbols: compareSymbols,
    start_date: start, end_date: end,
    dataset: params.get('view') === 'members' ? 'index_constituents' : 'daily',
    report_period: params.get('period') || '',
    filters: {
      tab, category, exchange, security_type: securityType, common_only: !!catalogParams.common_only,
      statement: params.get('statement') || '', source: String(quote?.source || ''),
      ...(isSample ? {
        data_mode: 'sample', bundle_id: bundleId, provider_id: sampleHistory.data?.provider_id || '',
        data_origin: sampleHistory.data?.data_origin || '', network_required: false, credential_required: false,
      } : {}),
    },
  }
  // 指数根页的宽基环境面板会发布高优先级子上下文；用同一 header context
  // 覆盖它，确保页面级 page_id/action_ids 不被子面板丢失。
  usePageContext(headerContext, focus === 'index', 3)
  const memberQuery = { symbol, end_date: end, limit: 10000 }
  const members = useQuery({ queryKey: QK.pbcioObservations('index_constituents', memberQuery), queryFn: () => api.pbcioObservations('index_constituents', memberQuery), enabled: !isSample && !!symbol && params.get('view') === 'members' })
  const favorites = useMutation({ mutationFn: () => api.pbcioFavorite(symbol, true), onSuccess: () => qc.invalidateQueries({ queryKey: QK.pbcioFavorites }), onError: actionError })
  // 比较请求原样发出，由后端做身份归一与去重；成功后用返回的官方 symbol
  // 回写比较集与页面 AI 上下文，前端不维护任何别名映射。
  const comparison = useMutation({
    mutationFn: () => api.pbcioCompare(compareSymbols, start, end),
    onSuccess: (data) => {
      // 以后端返回为准：空结果也清空比较集，不留下未归一/未确认对象。
      const official = [...new Set((data.series ?? []).map(row => String(row.symbol || '')).filter(Boolean))]
      setConfirmedSymbols(prev => {
        const next = new Set(prev)
        official.forEach(item => next.add(item))
        return next
      })
      setCompareSymbols(official)
    },
    onError: (error) => {
      // fail closed：失败时只保留后端已确认过的对象，任何未归一条目直接移除。
      setCompareSymbols(prev => prev.filter(item => confirmedSymbols.has(item)))
      actionError(error)
    },
  })
  const select = (row: ResearchRow) => update({ symbol: String(row.symbol), view: 'price', period: '', period_start: '', currency: '', accession: '' })
  return <>
    <ResearchHeader title={focus === 'index' ? '指数研究' : '股票'} path={pagePath} context={headerContext} />
    <div className="pbcio-body space-y-5">
      {focus !== 'index' && <Tabs value={tab === 'basis' ? 'index' : tab} choices={VIEWS} onChange={value => update({ tab: value, symbol: '', q: '', offset: '', view: '', category: '', exchange: '', security_type: '' })} />}
      {tab === 'overview' ? <div className="[&>header]:hidden"><Dashboard /></div> : tab === 'basis' ? <FuturesBasis /> : <>
        {focus === 'index' && <Tabs value={market} choices={[['CN', 'A股'], ['HK', '港股'], ['US', '美股']]} onChange={value => update({ market: value, symbol: '', offset: '', category: '', exchange: '', security_type: '' })} />}
        {tab === 'index' && <Tabs value={scope} choices={[['common', '常看指数'], ['all', '全部指数目录']]} onChange={value => update({ scope: value, offset: '', category: '' })} />}
        {focus === 'index' && !symbol && <MarketEnvironmentPanel asOf={end} />}
        {focus === 'index' && !symbol && <IndexMarketOverview />}
        {focus === 'index' && !symbol && <IndexDiscovery />}
        <div className="flex flex-wrap items-center gap-3">
          {focus !== 'index' && <label className="text-sm">市场 <select aria-label="研究市场" value={market} className={inputClass} onChange={event => update({ market: event.target.value, symbol: '', offset: '', exchange: '', security_type: '' })}>
            <option value="CN">A 股</option><option value="HK">港股</option><option value="US">美股</option>
          </select></label>}
          <input aria-label="搜索股票或指数" className={inputClass} placeholder="名称或代码" value={search} onChange={event => update({ q: event.target.value, offset: '' })} />
          {(tab === 'index' || tab === 'sector') && <label className="text-sm">分类 <select value={category} className={inputClass} onChange={event => update({ category: event.target.value, offset: '', symbol: '' })}>
            <option value="">全部</option><option>宽基</option><option>行业</option><option>主题</option>
          </select></label>}
          {tab === 'index' && <Button onClick={() => update({ tab: 'basis', symbol: '' })}>股指期货基差</Button>}
        </div>
        <CatalogLayout selected={symbol} onClear={() => update({ symbol: '', view: '', period: '', period_start: '', currency: '', accession: '' })} catalog={<section className="min-w-0 space-y-3">
            {isSample ? <>
              <div className="text-sm text-secondary">样本模式 · 内置演示标的不进目录</div>
              <Notice empty="样本数据不进入标的目录，右侧为所选样本详情。" />
            </> : <>
              <div className="text-sm text-secondary">目录 {directory.data?.total ?? 0} 项 · 第 {offset / 40 + 1} 页</div>
              <Notice error={directory.error} loading={directory.isLoading} empty={!directory.isLoading && !directory.data?.items.length ? '当前筛选没有匹配标的，可调整市场、分类或关键词。' : undefined} />
              {symbol ? <CatalogEntries rows={directory.data?.items ?? []} symbol={symbol} onSelect={select} /> : <div className="pbcio-directory-full"><Records rows={directory.data?.items ?? []} renderers={{ type: securityTypeLabel }} columns={[['name', '名称'], ['symbol', '原代码'], ['compiler', '编制方'], ['category', '分类'], ['day_change_pct', '较上次值（%）'], ['latest_date', '有效日期']]} onSelect={select} /></div>}
              <div className="flex gap-2"><Button disabled={!offset} onClick={() => update({ offset: String(Math.max(0, offset - 40)) })}>上一页</Button><Button disabled={offset + 40 >= (directory.data?.total ?? 0)} onClick={() => update({ offset: String(offset + 40) })}>下一页</Button></div>
            </>}
          </section>}>
          <section className="min-w-0 space-y-4">
            {!symbol ? <Notice empty="从目录选择标的查看历史、财务与来源。" />
              : identityBlocked ? (
                <div className="rounded-md border border-border bg-elevated/40 p-4 text-sm text-secondary" role="status">
                  <p>{selected.isLoading
                    ? '正在确认研究对象…'
                    : selected.isError
                      ? '暂时无法确认研究对象，请重试或返回目录。'
                      : (selected.data?.items.length ?? 0) === 0
                        ? '目录没有返回可确认的研究对象，详情已暂停展示。'
                        : '当前地址对应的研究对象尚未确认，详情已暂停展示。'}</p>
                  {selected.isError && <div className="mt-3"><Button onClick={() => void selected.refetch()}>重试确认</Button></div>}
                </div>
              ) : isSample ? <SampleIndexDiagnostic
                symbol={symbol}
                start={start}
                end={end}
                bundleId={bundleId}
              /> : <>
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">{entity?.name || symbol}</h2><div className="text-xs text-secondary">{symbol} · {entity?.currency || ''} · {entity?.source || ''}</div>
                {quote && <div className="mt-1 text-sm">{quote.quote_state === 'provisional' ? '当日未定日线价格' : '最近有效收盘'} {formatNumber(quote.close, typeof quote.close === 'number' && quote.close < 1 ? 4 : 2)} 点 · {String(quote.date)}</div>}
              </div>
                <Button onClick={() => favorites.mutate()}>加入关注</Button>
              </div>
              <DateRange start={start} end={end} onChange={update} />
              <Tabs value={params.get('view') || 'price'} choices={[['price', '行情与技术'], ['members', '成分与权重']]} onChange={view => update({ view })} />
              {params.get('view') === 'members' ? <><Notice error={members.error} loading={members.isLoading} empty={!members.isLoading && !members.data?.rows.length ? '该观察日以前暂无已发布的成分快照。可在数据源同步官方当前成分。' : undefined} /><IndexConstituentOverview rows={members.data?.rows ?? []} /><Records rows={members.data?.rows ?? []} columns={[['snapshot_date', '真实快照日'], ['constituent_name', '成分'], ['constituent_symbol', '代码'], ['weight', '原披露权重'], ['effective_date', '已核生效日']]} /><p className="text-xs text-secondary">未披露权重及单只证券加入日时保留空值；当前快照不会反推为历史成分。</p></> :
                <InstrumentChart symbol={symbol} start={start} end={end}
                  isIndex={entity?.asset_type === 'index'}
                  latestAvailableDate={latestPublishedDate}
                  latestAvailableLoading={latestPublishedPending}
                  latestAvailableError={latestPublishedError} />}
              {focus === 'index' && !isSample && <IndexAnalysisPanel symbol={symbol} name={entity?.name} start={start} end={end} />}
              <Button
                disabled={!identityConfirmed}
                title={identityConfirmed ? undefined : '等待后端确认研究对象后再加入比较'}
                onClick={() => setCompareSymbols(old => old.includes(symbol) ? old.filter(id => id !== symbol) : [...old.slice(-6), symbol])}
              >
                {compareSymbols.includes(symbol) ? '移出比较' : '加入比较'}
              </Button>
              <div className="text-sm text-secondary">{compareSymbols.join(' · ')}</div>
              <Button disabled={compareSymbols.length < 2} onClick={() => comparison.mutate()}>比较共同区间</Button>
              {comparison.data?.reason && <Notice empty={comparison.data.reason} />}
              {comparison.data?.warnings?.map(warning => <p key={warning} className="text-xs text-secondary">{warning}</p>)}
              {comparison.data && <ComparisonChart series={comparison.data.series} scope="index-comparison" />}
            </>}
          </section>
        </CatalogLayout>
      </>}
    </div>
  </>
}

function FuturesBasis() {
  const { params, update } = useSelection()
  const product = params.get('product') || 'IM'
  const contract = params.get('contract') || ''
  const expiry = params.get('expiry') || ''
  const dates = initialDates()
  const asOf = params.get('date') || dates.end
  const start = params.get('start') || dates.start
  const end = params.get('end') || dates.end
  const spot: Record<string, string> = { IF: '000300.SH', IH: '000016.SH', IC: '000905.SH', IM: '000852.SH' }
  const request = { contract, expiry_date: expiry, spot: spot[product], start_date: start, end_date: end }
  const matrix = useQuery({ queryKey: ['pbcio', 'futuresMatrix', product, asOf], queryFn: () => api.pbcioFuturesMatrix(product, asOf) })
  const basis = useQuery({ queryKey: QK.pbcioBasis(request), queryFn: () => api.pbcioBasis(request), enabled: !!contract && !!expiry })
  const lastBasis = basis.data?.rows.at(-1)
  const currentQuote = contract ? lastBasis || matrix.data?.rows.find(row => row.symbol === contract) : matrix.data?.rows[0]
  usePageContext({
    page: '资产研究 / 股票 / 指数 / 股指期货基差', page_id: 'asset.stock.general', action_ids: [],
    domain: '资产研究', asset_type: 'future',
    market: 'CN', symbol: contract, symbols: contract ? [contract, spot[product]] : [], start_date: start, end_date: end,
    dataset: 'futures_daily', generation: basis.data?.generation ?? matrix.data?.generation,
    filters: { product, contract, spot: spot[product], expiry_date: expiry, as_of: asOf,
      future_source: contract ? String(currentQuote?.future_source || '') : '', spot_source: String(currentQuote?.spot_source || '') },
  })
  return <section className="space-y-4">
    <Tabs value={product} choices={['IF', 'IH', 'IC', 'IM'].map(id => [id, id])} onChange={value => update({ product: value, contract: '', expiry: '' })} />
    <label className="text-sm">查看当日挂牌合约 <input type="date" className={inputClass} value={asOf} onChange={event => update({ date: event.target.value, end: event.target.value, contract: '', expiry: '' })} /></label>
    <Notice error={matrix.error} loading={matrix.isLoading}
      empty={matrix.data?.rows.length === 0 ? '所选日期暂无可核对的挂牌合约，可从数据源同步合约档案。' : undefined} />
    <p className="text-xs text-secondary">非交易日显示当时最近的有效收盘日，按该行情日计算剩余天数。期现日期不一致时暂停计算。</p>
    <p className="text-xs text-secondary">简单年化按基差率×365÷剩余自然日折算；不足5天不显示。该指标未纳入预期分红、资金成本和交易费用。</p>
    <Records rows={(matrix.data?.rows ?? []).map(row => ({
      ...row,
      basis_pct: typeof row.basis_ratio === 'number' ? (row.basis_ratio * 100).toFixed(3) + '%' : '—',
      annual_pct: typeof row.annualized_ratio === 'number' ? (row.annualized_ratio * 100).toFixed(3) + '%' : '—',
    }))} columns={[
      ['symbol', '实际合约'], ['date', '行情日'], ['basis', '基差点'], ['basis_pct', '基差率'],
      ['annual_pct', '简单年化'], ['expiry_date', '最后交易日'], ['status', '校验'],
    ]} onSelect={row => update({ contract: String(row.symbol), expiry: String(row.expiry_date) })} />
    <details className="rounded-lg border border-border p-4">
      <summary className="cursor-pointer text-sm font-medium">期现价格、结算与流动性明细</summary>
      <div className="mt-3"><Records rows={matrix.data?.rows ?? []} columns={[
        ['symbol', '实际合约'], ['date', '期货日期'], ['future_close', '期货收盘'], ['settlement', '日结算'],
        ['spot_date', '现货日期'], ['spot_close', '现货收盘'], ['future_source', '期货来源'], ['spot_source', '现货来源'],
        ['volume', '成交量（张）'], ['open_interest', '持仓量（张）'],
      ]} /></div>
    </details>
    <div className="flex flex-wrap gap-2"><input aria-label="期指合约" className={inputClass} placeholder="合约代码" value={contract} onChange={event => update({ contract: event.target.value })} /><input type="date" aria-label="最后交易日" className={inputClass} value={expiry} onChange={event => update({ expiry: event.target.value })} /></div>
    <Notice error={basis.error} loading={basis.isLoading} empty={basis.data?.reason} />
    <DateRange start={start} end={end} onChange={update} />
    <LineChart rows={basis.data?.rows ?? []} field="basis" scope={contract + '-basis'} unit="指数点" />
    <details className="rounded-lg border border-border p-4">
      <summary className="cursor-pointer text-sm font-medium">最近基差观测与复算输入</summary>
      <div className="mt-3"><Records rows={(basis.data?.rows ?? []).slice(-12).reverse().map(row => ({
        ...row,
        basis_pct: typeof row.basis_ratio === 'number' ? (row.basis_ratio * 100).toFixed(3) + '%' : '—',
        annual_pct: typeof row.annualized_ratio === 'number' ? (row.annualized_ratio * 100).toFixed(3) + '%' : '—',
      }))} columns={[
        ['date', '交易日'], ['future_close', '期货收盘'], ['settlement', '日结算'], ['spot_close', '现货收盘'],
        ['basis', '基差点'], ['basis_pct', '基差率'], ['annual_pct', '简单年化'],
        ['future_source', '期货来源'], ['spot_source', '现货来源'],
      ]} /></div>
    </details>
  </section>
}

export function IndexResearch() {
  return <Stocks focus="index" />
}
