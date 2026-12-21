import { useQueries } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { Notice } from './ui'

/**
 * 商品分析框架（2026-12-18，方案 v3）：每个品种族一套自己的框架——
 * 黄金（金融属性 · 保值/避险 + 商品属性 + 比价量化）、白银（货币属性 + 工业属性 + 供给 + 比价量化）、
 * 原油（供给 + 需求 + EIA 库存 + 价差结构 + 宏观与估值风险）。只复述真实数据的读数，不出买卖建议；
 * 没有数据的维度用虚线「待接入」卡写明来源，不编数字。
 * 数据：PBCIO 本地序列（XAU/XAG/WTI/Brent/DXY/CFETS 中间价）、FRED（DFII10/DGS10/DGS2/T10YIE/VIXCLS）、
 * EIA API v2（WCESTUS1/WCSSTUS1 周度原油库存）。
 */

export type FrameworkFamily = 'gold' | 'silver' | 'oil'
type Tone = 'up' | 'down'

export interface FrameworkMetric {
  label: string
  sub?: string
  value: string
  detail?: string
  tone?: Tone
  pending?: boolean
}

export interface FrameworkMeter { label: string; value: number; detail?: string }

export interface FrameworkBranchItem { text: string; value?: string; pending?: boolean }

export interface FrameworkBranch { title: string; items: FrameworkBranchItem[] }

export interface FrameworkCard {
  key: string
  no: string
  title: string
  tag: string
  kind: 'metrics' | 'pending'
  metrics?: FrameworkMetric[]
  meter?: FrameworkMeter
  hint?: string
  slots?: string[]
}

export interface FrameworkModel {
  family: FrameworkFamily
  title: string
  root: { name: string; note: string }
  branches: FrameworkBranch[]
  cards: FrameworkCard[]
  summary: string
  sourceNote: string
}

type DataMap = Record<string, ResearchRow[] | undefined>
type Pt = { date: string; value: number }

export function frameworkFamily(symbol: string): FrameworkFamily {
  if (symbol === 'XAUUSD.FXCM') return 'gold'
  if (symbol === 'XAGUSD.FXCM') return 'silver'
  return 'oil'
}

export interface FrameworkRequest { symbol: string; limit: number; dataset?: 'series' | 'futures_daily' }

/** 每个族只取该框架真正用到的序列；limit 取最近 N 条（接口按升序返回最近 N 条）。 */
export function frameworkRequests(symbol: string): FrameworkRequest[] {
  const family = frameworkFamily(symbol)
  const requests: FrameworkRequest[] = [{ symbol, limit: 2600 }]
  if (family === 'gold') {
    requests.push({ symbol: 'XAGUSD.FXCM', limit: 2600 }, { symbol: 'DCOILWTICO', limit: 2600 })
    requests.push({ symbol: 'GCZ26.CMX', limit: 5 }, { symbol: 'GCJ27.CMX', limit: 5 })
    requests.push({ symbol: 'AU2702.SHF', limit: 5, dataset: 'futures_daily' }, { symbol: 'AU2706.SHF', limit: 5, dataset: 'futures_daily' })
    requests.push({ symbol: 'CFTC_GOLD', limit: 5 })
  }
  if (family === 'silver') {
    requests.push({ symbol: 'XAUUSD.FXCM', limit: 2600 }, { symbol: 'CFTC_SILVER', limit: 5 })
  }
  if (family === 'oil') {
    requests.push({ symbol: symbol === 'DCOILBRENTEU' ? 'DCOILWTICO' : 'DCOILBRENTEU', limit: 2600 })
    requests.push({
      symbol: symbol === 'DCOILBRENTEU' ? 'BZG27.NYM' : 'CLF27.NYM', limit: 5,
    }, {
      symbol: symbol === 'DCOILBRENTEU' ? 'BZZ27.NYM' : 'CLX27.NYM', limit: 5,
    })
    requests.push({ symbol: 'SC2702.INE', limit: 5, dataset: 'futures_daily' }, { symbol: 'SC2712.INE', limit: 5, dataset: 'futures_daily' })
  }
  requests.push({ symbol: 'DXY', limit: 2600 }, { symbol: 'CFETS_USDCNY.CN', limit: 2600 })
  for (const code of ['DFII10', 'DGS10', 'DGS2', 'T10YIE', 'VIXCLS']) requests.push({ symbol: code, limit: 60 })
  if (family === 'oil') {
    for (const code of ['WCESTUS1', 'WCSSTUS1', 'WCRFPUS2', 'WCRRIUS2', 'WPULEUS3', 'WGFUPUS2', 'WKJUPUS2', 'WDIUPUS2',
      'EIA_OPEC_CRUDE', 'STEO_COPS_OPEC', 'INDPRO']) {
      requests.push({ symbol: code, limit: code === 'INDPRO' ? 60 : 320 })
    }
  }
  return requests
}

export function seriesPoints(rows: ResearchRow[] | undefined): Pt[] {
  return (rows ?? [])
    .map(row => ({ date: String(row.date ?? ''), value: Number(row.value) }))
    .filter((point): point is Pt => /^\d{4}-\d{2}-\d{2}$/.test(point.date) && Number.isFinite(point.value))
    .sort((a, b) => a.date.localeCompare(b.date))
}

function yearsAgo(date: string, years: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y - years, m - 1, d)).toISOString().slice(0, 10)
}

function valueBack(points: Pt[], steps: number): Pt | undefined {
  return points.length > steps ? points[points.length - 1 - steps] : undefined
}

function changePct(points: Pt[], steps: number): number | null {
  const last = points.at(-1)
  const previous = valueBack(points, steps)
  if (!last || !previous || previous.value === 0) return null
  return (last.value / previous.value - 1) * 100
}

/** 5 年（含当前）日度价格分位：华泰口径 A1 p.12 / p.29。 */
export function percentile5y(points: Pt[]): number | null {
  const last = points.at(-1)
  if (!last) return null
  const cutoff = yearsAgo(last.date, 5)
  const window = points.filter(point => point.date >= cutoff)
  if (window.length < 2) return null
  return window.filter(point => point.value <= last.value).length / window.length * 100
}

function maDeviation(points: Pt[], length = 200): number | null {
  if (points.length < length) return null
  const window = points.slice(-length)
  const mean = window.reduce((sum, point) => sum + point.value, 0) / length
  return mean === 0 ? null : (points[points.length - 1].value / mean - 1) * 100
}

function annualizedVol(points: Pt[], length: number): number | null {
  if (points.length < length + 1) return null
  const window = points.slice(-(length + 1))
  const returns: number[] = []
  for (let i = 1; i < window.length; i += 1) {
    if (window[i - 1].value !== 0) returns.push(window[i].value / window[i - 1].value - 1)
  }
  if (returns.length < 2) return null
  const mean = returns.reduce((sum, item) => sum + item, 0) / returns.length
  const variance = returns.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (returns.length - 1)
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

function maxDrawdown1y(points: Pt[]): number | null {
  const last = points.at(-1)
  if (!last) return null
  const cutoff = yearsAgo(last.date, 1)
  const window = points.filter(point => point.date >= cutoff)
  if (window.length < 2) return null
  let peak = window[0].value
  let worst = 0
  for (const point of window) {
    peak = Math.max(peak, point.value)
    if (peak !== 0) worst = Math.min(worst, point.value / peak - 1)
  }
  return worst * 100
}

interface RatioStats { value: number | null; date: string; pct5y: number | null; median: number | null }

function ratioStats(a: Pt[], b: Pt[], spread = false): RatioStats {
  const mapB = new Map(b.map(point => [point.date, point.value]))
  const points: Pt[] = []
  for (const point of a) {
    const other = mapB.get(point.date)
    if (other === undefined || other === 0) continue
    points.push({ date: point.date, value: spread ? point.value - other : point.value / other })
  }
  const last = points.at(-1)
  if (!last) return { value: null, date: '', pct5y: null, median: null }
  const cutoff = yearsAgo(last.date, 5)
  const window = points.filter(point => point.date >= cutoff).map(point => point.value).sort((x, y) => x - y)
  const median = window.length ? window[Math.floor(window.length / 2)] : null
  return { value: last.value, date: last.date, pct5y: percentile5y(points), median }
}

function fmt(value: number | null | undefined, digits = 2, suffix = ''): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}${suffix}`
}

function fmtSigned(value: number | null | undefined, digits = 1, suffix = '%'): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}${suffix}`
}

function fmtInt(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : Math.round(value).toLocaleString('en-US')
}

function fmtIntSigned(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString('en-US')}`
}

function signedBp(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(0)}bp`
}

function mmdd(date: string): string {
  return date ? date.slice(5) : '—'
}

function toneOf(value: number | null | undefined): Tone | undefined {
  if (value == null || !Number.isFinite(value) || value === 0) return undefined
  return value > 0 ? 'up' : 'down'
}

interface MacroBlock {
  metrics: {
    realRate: FrameworkMetric
    dxy: FrameworkMetric
    curve: FrameworkMetric
    breakeven: FrameworkMetric
    vix: FrameworkMetric
    cny: FrameworkMetric
  }
  raw: {
    realRatePct: number | null
    realRateBp: number | null
    realRateDate: string
    dxyValue: number | null
    dxyPct5y: number | null
    dxyDate: string
    curveSpread: number | null
    tenYear: number | null
    twoYear: number | null
    curveDate: string
    breakevenPct: number | null
    breakevenDate: string
    vixValue: number | null
    vixDelta: number | null
    vixDate: string
    cnyValue: number | null
    cnyPct5y: number | null
    cnyDate: string
  }
}

function buildMacro(data: DataMap): MacroBlock {
  const real = seriesPoints(data.DFII10)
  const realLast = real.at(-1)
  const realPrev = valueBack(real, 20)
  const realRatePct = realLast?.value ?? null
  const realRateBp = realLast && realPrev ? (realLast.value - realPrev.value) * 100 : null
  const realRate: FrameworkMetric = {
    label: '美国 10 年期实际利率', sub: '10Y TIPS · DFII10',
    value: fmt(realRatePct, 2, '%'),
    detail: realLast ? `${realRateBp == null ? '' : `20日 ${signedBp(realRateBp)} · `}${mmdd(realLast.date)}` : '未取到',
  }

  const dxy = seriesPoints(data.DXY)
  const dxyLast = dxy.at(-1)
  const dxyPct5 = percentile5y(dxy)
  const dxyMetric: FrameworkMetric = {
    label: '美元指数', sub: 'DXY',
    value: fmt(dxyLast?.value, 2),
    detail: dxyLast ? `5年 ${fmt(dxyPct5, 1, '%')} 分位 · ${mmdd(dxyLast.date)}` : '未取到',
  }

  const ten = seriesPoints(data.DGS10).at(-1)
  const two = seriesPoints(data.DGS2).at(-1)
  const curveSpread = ten && two ? ten.value - two.value : null
  const curveMetric: FrameworkMetric = {
    label: '美债 10Y−2Y 利差', sub: ten && two ? `10Y ${ten.value.toFixed(2)}% / 2Y ${two.value.toFixed(2)}%` : 'DGS10 − DGS2',
    value: curveSpread == null ? '—' : `${curveSpread > 0 ? '+' : ''}${curveSpread.toFixed(2)}`,
    detail: ten ? `百分点 · ${mmdd(ten.date)}` : '未取到',
  }

  const breakeven = seriesPoints(data.T10YIE).at(-1)
  const breakevenMetric: FrameworkMetric = {
    label: '10 年期盈亏平衡通胀', sub: 'T10YIE',
    value: fmt(breakeven?.value, 2, '%'),
    detail: breakeven ? mmdd(breakeven.date) : '未取到',
  }

  const vix = seriesPoints(data.VIXCLS)
  const vixLast = vix.at(-1)
  const vixPrev = valueBack(vix, 20)
  const vixDelta = vixLast && vixPrev ? vixLast.value - vixPrev.value : null
  const vixMetric: FrameworkMetric = {
    label: 'VIX 恐慌指数', sub: 'VIXCLS',
    value: fmt(vixLast?.value, 2),
    detail: vixLast ? `${vixDelta == null ? '' : `20日 ${fmtSigned(vixDelta, 2, '')} · `}${mmdd(vixLast.date)}` : '未取到',
  }

  const cny = seriesPoints(data['CFETS_USDCNY.CN'])
  const cnyLast = cny.at(-1)
  const cnyPct5 = percentile5y(cny)
  const cnyMetric: FrameworkMetric = {
    label: '美元兑人民币中间价', sub: 'CFETS',
    value: fmt(cnyLast?.value, 4),
    detail: cnyLast ? `5年 ${fmt(cnyPct5, 1, '%')} 分位 · ${mmdd(cnyLast.date)}` : '未取到',
  }

  return {
    metrics: { realRate, dxy: dxyMetric, curve: curveMetric, breakeven: breakevenMetric, vix: vixMetric, cny: cnyMetric },
    raw: {
      realRatePct, realRateBp, realRateDate: realLast?.date ?? '',
      dxyValue: dxyLast?.value ?? null, dxyPct5y: dxyPct5, dxyDate: dxyLast?.date ?? '',
      curveSpread, tenYear: ten?.value ?? null, twoYear: two?.value ?? null, curveDate: ten?.date ?? '',
      breakevenPct: breakeven?.value ?? null, breakevenDate: breakeven?.date ?? '',
      vixValue: vixLast?.value ?? null, vixDelta, vixDate: vixLast?.date ?? '',
      cnyValue: cnyLast?.value ?? null, cnyPct5y: cnyPct5, cnyDate: cnyLast?.date ?? '',
    },
  }
}

interface PriceStats {
  last: Pt | undefined
  pct5y: number | null
  ma200Dev: number | null
  chg20: number | null
  chg60: number | null
  vol20: number | null
  vol60: number | null
  mdd1y: number | null
}

function priceStats(points: Pt[]): PriceStats {
  return {
    last: points.at(-1),
    pct5y: percentile5y(points),
    ma200Dev: maDeviation(points),
    chg20: changePct(points, 20),
    chg60: changePct(points, 60),
    vol20: annualizedVol(points, 20),
    vol60: annualizedVol(points, 60),
    mdd1y: maxDrawdown1y(points),
  }
}

function percentMetric(label: string, value: number | null | undefined, detail: string, signed = false, digits = 1): FrameworkMetric {
  return { label, value: signed ? fmtSigned(value, digits) : fmt(value, digits, '%'), detail, tone: toneOf(value) }
}

function ratioMetric(label: string, stats: RatioStats, digits: number, suffix = ''): FrameworkMetric {
  return {
    label,
    value: stats.value == null ? '—' : `${stats.value.toFixed(digits)}${suffix}`,
    detail: stats.value == null ? '未取到' : `5年 ${fmt(stats.pct5y, 1, '%')} 分位 · ${mmdd(stats.date)}`,
  }
}

function quantCards(st: PriceStats, extraMetrics: FrameworkMetric[], scope: string, withMeter = true, riskNo = '05'): FrameworkCard[] {
  const date = st.last?.date ?? ''
  const meter = withMeter && st.pct5y != null
    ? { label: '5 年价格分位（华泰口径）', value: st.pct5y, detail: `近 5 年日度样本 · ${mmdd(date)}` }
    : undefined
  return [
    {
      key: `${scope}-quant`, no: '04', title: '比价与量化', tag: '估值 · 趋势 · 比价', kind: 'metrics',
      meter,
      metrics: [
        { label: '偏离 200 日均线', value: fmtSigned(st.ma200Dev, 1), detail: mmdd(date) },
        percentMetric('20 日变化', st.chg20, mmdd(date), true),
        percentMetric('60 日变化', st.chg60, mmdd(date), true),
        ...extraMetrics,
      ],
    },
    {
      key: `${scope}-risk`, no: riskNo, title: '波动与风险', tag: '波动 · 回撤', kind: 'metrics',
      metrics: [
        { label: '20 日年化波动率', value: fmt(st.vol20, 1, '%'), detail: '日收益×√252' },
        { label: '60 日年化波动率', value: fmt(st.vol60, 1, '%'), detail: mmdd(date) },
        percentMetric('近 1 年最大回撤', st.mdd1y, date ? `${date} 起` : '未取到'),
      ],
    },
  ]
}

interface CftcReading { net: number; change: number | null; oi: number | null; date: string }

function cftcReading(data: DataMap, symbol: string): CftcReading | null {
  const rows = (data[symbol] ?? []).filter(row => row && row.date)
  const last = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date))).at(-1)
  if (!last) return null
  const net = Number(last.value)
  if (!Number.isFinite(net)) return null
  const readOptional = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  return { net, change: readOptional(last.net_change), oi: readOptional(last.open_interest), date: String(last.date) }
}

function cftcMetric(label: string, sub: string, reading: CftcReading | null): FrameworkMetric {
  if (!reading) return { label, sub, value: '—', detail: '未取到（CFTC）' }
  return {
    label, sub,
    value: `${reading.net > 0 ? '+' : ''}${fmtInt(reading.net)}`,
    detail: `${mmdd(reading.date)}${reading.change == null ? '' : ` · 周 ${fmtIntSigned(reading.change)}`}${reading.oi == null ? '' : ` · 总持仓 ${fmtInt(reading.oi)}`}`,
  }
}

function cftcBranchValue(reading: CftcReading | null): string {
  if (!reading) return '未取到'
  return `${reading.net > 0 ? '+' : ''}${fmtInt(reading.net)} 张${reading.change == null ? '' : `（周 ${fmtIntSigned(reading.change)}）`}`
}

interface CurveReading { near: Pt; far: Pt; slope: number }

function futuresCurve(data: DataMap, nearSymbol: string, farSymbol: string): CurveReading | null {
  const near = seriesPoints(data[nearSymbol]).at(-1)
  const far = seriesPoints(data[farSymbol]).at(-1)
  if (!near || !far || near.value === 0) return null
  return { near, far, slope: (far.value / near.value - 1) * 100 }
}

function macroBranchSummary(block: MacroBlock): FrameworkBranch {
  const raw = block.raw
  return {
    title: '金融属性 · 保值',
    items: [
      { text: '10Y 实际利率', value: `${fmt(raw.realRatePct, 2, '%')}${raw.realRateBp == null ? '' : `（20日 ${signedBp(raw.realRateBp)}）`}` },
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: '10Y−2Y 利差', value: raw.curveSpread == null ? '—' : `${raw.curveSpread > 0 ? '+' : ''}${raw.curveSpread.toFixed(2)}` },
      { text: '盈亏平衡通胀', value: fmt(raw.breakevenPct, 2, '%') },
    ],
  }
}

function goldModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data)
  const silver = seriesPoints(data['XAGUSD.FXCM'])
  const goldSilver = ratioStats(own, silver)
  const wti = seriesPoints(data['DCOILWTICO'])
  const goldOil = ratioStats(own, wti)
  const comexCurve = futuresCurve(data, 'GCZ26.CMX', 'GCJ27.CMX')
  const auCurve = futuresCurve(data, 'AU2702.SHF', 'AU2706.SHF')
  const cftc = cftcReading(data, 'CFTC_GOLD')
  const date = st.last?.date ?? ''
  const raw = macro.raw
  const curveText = comexCurve
    ? `COMEX 黄金期限结构${comexCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(comexCurve.slope).toFixed(2)}%`
    : auCurve
      ? `沪金期限结构${auCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(auCurve.slope).toFixed(2)}%`
      : '黄金期限结构待接入'
  const curveMetric: FrameworkMetric = comexCurve
    ? {
      label: '期限结构 · COMEX 黄金', sub: `近月 GCZ26 ${comexCurve.near.value.toFixed(1)} / 远月 GCJ27 ${comexCurve.far.value.toFixed(1)} 美元/盎司`,
      value: `${comexCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(comexCurve.slope).toFixed(2)}%`,
      detail: `${mmdd(comexCurve.far.date)} · 原生曲线`,
    }
    : auCurve
      ? {
        label: '期限结构 · 沪金 AU', sub: `近月 AU2702 ${auCurve.near.value.toFixed(2)} / 远月 AU2706 ${auCurve.far.value.toFixed(2)} 元/克`,
        value: `${auCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(auCurve.slope).toFixed(2)}%`,
        detail: `${mmdd(auCurve.far.date)} · 国内期货代理`,
      }
      : { label: '期限结构', sub: 'COMEX / 沪金近远月', value: '待接入', detail: '期货曲线', pending: true }

  const goodsPending: FrameworkCard = {
    key: 'gold-goods', no: '03', title: '商品属性 · 需求', tag: '待接入数据源', kind: 'pending',
    hint: '央行购金、ETF 持仓、金饰与工业需求暂无接入数据源（World Gold Council 免费季度数据，待接入）。A3 p.1 给出的需求结构：金饰 50.9%、投资 26.48%、央行 14.9%、工业 7.61%。',
    slots: ['央行购金', 'ETF 持仓', '金饰需求', '工业用金', '矿产/再生'],
  }
  const [quantCard, riskCard] = quantCards(st, [
    ratioMetric('金银比', goldSilver, 2),
    ratioMetric('金油比', goldOil, 1),
    curveMetric,
  ], 'gold', true, '06')
  const flowsCard: FrameworkCard = {
    key: 'gold-flows', no: '05', title: '资金与持仓', tag: 'CFTC · 周度', kind: 'metrics',
    metrics: [cftcMetric('COMEX 黄金非商业净多头', 'CFTC 周报', cftc)],
  }
  const cards: FrameworkCard[] = [
    { key: 'gold-macro', no: '01', title: '金融属性 · 保值', tag: '实际利率 · 美元', kind: 'metrics',
      metrics: [macro.metrics.realRate, macro.metrics.dxy, macro.metrics.curve, macro.metrics.breakeven] },
    { key: 'gold-haven', no: '02', title: '金融属性 · 避险', tag: 'VIX · 人民币', kind: 'metrics',
      metrics: [macro.metrics.vix, macro.metrics.cny] },
    goodsPending, quantCard, flowsCard, riskCard,
  ]
  const branches: FrameworkBranch[] = [
    macroBranchSummary(macro),
    { title: '金融属性 · 避险', items: [
      { text: 'VIX', value: fmt(raw.vixValue, 2) },
      { text: '美元兑人民币', value: fmt(raw.cnyValue, 4) },
    ] },
    { title: '商品属性', items: [{ text: '央行购金 · 金饰 · ETF · 工业需求', value: '待接入', pending: true }] },
    { title: '比价与量化', items: [
      { text: '金银比', value: `${fmt(goldSilver.value, 2)}（5年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）` },
      { text: '金油比', value: fmt(goldOil.value, 1) },
      { text: '5 年分位', value: fmt(st.pct5y, 1, '%') },
      { text: '20 日年化波动', value: fmt(st.vol20, 1, '%') },
      { text: 'COMEX 黄金期限结构', value: comexCurve ? `${comexCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(comexCurve.slope).toFixed(2)}%（GCZ26→GCJ27）` : auCurve ? `${auCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(auCurve.slope).toFixed(2)}%（沪金 AU）` : '待接入', pending: !comexCurve && !auCurve },
    ] },
    { title: '资金与持仓', items: [
      { text: 'COMEX 黄金非商业净多头', value: cftcBranchValue(cftc), pending: !cftc },
    ] },
  ]
  const summary = `截至 ${date || '最新观察日'}：实际利率 ${fmt(raw.realRatePct, 2, '%')}${raw.realRateBp == null ? '' : `（20日 ${signedBp(raw.realRateBp)}）`}，美元指数 ${fmt(raw.dxyValue, 2)}；金价处于 5 年 ${fmt(st.pct5y, 1, '%')} 分位，偏离 200 日均线 ${fmtSigned(st.ma200Dev, 1)}，60 日 ${fmtSigned(st.chg60, 1)}；20 日年化波动 ${fmt(st.vol20, 1, '%')}，近 1 年最大回撤 ${fmtSigned(st.mdd1y, 1)}；金银比 ${fmt(goldSilver.value, 2)}（5 年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）；${curveText}；COMEX 黄金非商业净多头 ${cftcBranchValue(cftc)}。商品属性数据（央行购金、金饰、ETF）待接入。`
  return {
    family: 'gold', title: '黄金分析框架',
    root: { name: '黄金', note: `伦敦金现货 · ${fmt(st.last?.value, 2)} · ${date || '—'}` },
    branches, cards, summary,
    sourceNote: '方法出处：华泰期货《黄金框架》A3 p.1 双属性分析框架、A3 p.5 金银比价；5 年日度价格分位口径 A1 p.12 / p.29。数据：PBCIO 本地序列、FRED、Yahoo（COMEX 黄金期货）、Tushare（沪金期货，代理回退）、CFTC；逐项带截至日，缺失显示「—」。',
  }
}

function silverModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data)
  const gold = seriesPoints(data['XAUUSD.FXCM'])
  const goldSilver = ratioStats(gold, own)
  const cftc = cftcReading(data, 'CFTC_SILVER')
  const date = st.last?.date ?? ''
  const raw = macro.raw
  const [quantCard, riskCard] = quantCards(st, [ratioMetric('金银比', goldSilver, 2)], 'silver', true, '06')
  const flowsCard: FrameworkCard = {
    key: 'silver-flows', no: '05', title: '资金与持仓', tag: 'CFTC · 周度', kind: 'metrics',
    metrics: [cftcMetric('COMEX 白银非商业净多头', 'CFTC 周报', cftc)],
  }

  const cards: FrameworkCard[] = [
    { key: 'silver-money', no: '01', title: '货币属性', tag: '实际利率 · 美元', kind: 'metrics',
      metrics: [macro.metrics.realRate, macro.metrics.dxy, macro.metrics.vix] },
    { key: 'silver-industry', no: '02', title: '工业属性', tag: '待接入数据源', kind: 'pending',
      hint: '光伏、电子与工业用银需求、全球制造业景气暂无接入数据源（World Gold Council / 行业机构，待接入）。A3 p.5：白银在货币属性之外叠加工业与光伏周期。',
      slots: ['工业用银', '光伏用银', '制造业景气'] },
    { key: 'silver-supply', no: '03', title: '供给', tag: '待接入数据源', kind: 'pending',
      hint: '矿产银、再生银与主产国数据待接入。',
      slots: ['矿产银', '再生银', '主产国'] },
    quantCard, flowsCard, riskCard,
  ]
  const branches: FrameworkBranch[] = [
    { title: '货币属性', items: [
      { text: '10Y 实际利率', value: fmt(raw.realRatePct, 2, '%') },
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: 'VIX', value: fmt(raw.vixValue, 2) },
    ] },
    { title: '工业属性', items: [{ text: '光伏 · 电子 · 工业用银需求', value: '待接入', pending: true }] },
    { title: '供给', items: [{ text: '矿产银 · 再生银', value: '待接入', pending: true }] },
    { title: '比价与量化', items: [
      { text: '金银比', value: `${fmt(goldSilver.value, 2)}（5年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）` },
      { text: '5 年分位', value: fmt(st.pct5y, 1, '%') },
      { text: '偏离 200 日均线', value: fmtSigned(st.ma200Dev, 1) },
      { text: '20 日年化波动', value: fmt(st.vol20, 1, '%') },
    ] },
    { title: '资金与持仓', items: [
      { text: 'COMEX 白银非商业净多头', value: cftcBranchValue(cftc), pending: !cftc },
    ] },
  ]
  const summary = `截至 ${date || '最新观察日'}：实际利率 ${fmt(raw.realRatePct, 2, '%')}，美元指数 ${fmt(raw.dxyValue, 2)}，VIX ${fmt(raw.vixValue, 2)}；银价处于 5 年 ${fmt(st.pct5y, 1, '%')} 分位，偏离 200 日均线 ${fmtSigned(st.ma200Dev, 1)}，60 日 ${fmtSigned(st.chg60, 1)}；20 日年化波动 ${fmt(st.vol20, 1, '%')}，近 1 年最大回撤 ${fmtSigned(st.mdd1y, 1)}；金银比 ${fmt(goldSilver.value, 2)}（5 年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）；COMEX 白银非商业净多头 ${cftcBranchValue(cftc)}。工业用银与供给数据待接入。`
  return {
    family: 'silver', title: '白银分析框架',
    root: { name: '白银', note: `伦敦银现货 · ${fmt(st.last?.value, 3)} · ${date || '—'}` },
    branches, cards, summary,
    sourceNote: '方法出处：华泰期货《黄金框架》A3 p.1（双属性）、A3 p.5（白银叠加工业与光伏周期）；5 年分位口径 A1 p.12 / p.29。数据：PBCIO 本地序列、FRED、CFTC；逐项带截至日，缺失显示「—」。',
  }
}

/** EIA API v2 周度序列：整数型（库存千桶、产量千桶/日）与一位小数型（炼厂产能利用率 %）。 */
function weeklyMetric(label: string, sub: string, points: Pt[], unit: string, digits = 0): FrameworkMetric {
  const last = points.at(-1)
  const previous = valueBack(points, 1)
  if (!last) return { label, sub, value: '—', detail: '未取到（EIA）' }
  const delta = previous ? last.value - previous.value : null
  if (digits > 0) {
    return {
      label, sub,
      value: `${last.value.toFixed(digits)}${unit === '%' ? '%' : ''}`,
      detail: `${unit} · ${mmdd(last.date)}${delta == null ? '' : ` · 周 ${delta > 0 ? '+' : ''}${delta.toFixed(digits)}`}`,
    }
  }
  return {
    label, sub,
    value: fmtInt(last.value),
    detail: `${unit} · ${mmdd(last.date)}${delta == null ? '' : ` · 周 ${fmtIntSigned(delta)}`}`,
  }
}

function weeklyChange(points: Pt[], digits = 0): string {
  const last = points.at(-1)
  const previous = valueBack(points, 1)
  if (!last || !previous) return ''
  const delta = last.value - previous.value
  return digits > 0 ? `${delta > 0 ? '+' : ''}${delta.toFixed(digits)}` : fmtIntSigned(delta)
}

function monthlyMetric(label: string, sub: string, points: Pt[], unit: string, digits = 0, note = ''): FrameworkMetric {
  const last = points.at(-1)
  if (!last) return { label, sub, value: '—', detail: '未取到' }
  const value = digits > 0 ? last.value.toFixed(digits) : fmtInt(last.value)
  return { label, sub, value, detail: `${unit} · ${last.date.slice(0, 7)}${note ? ` · ${note}` : ''}` }
}

function oilModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data)
  const isBrent = symbol === 'DCOILBRENTEU'
  const ownLabel = isBrent ? 'Brent 欧洲现货' : 'WTI 库欣现货'
  const brent = isBrent ? own : seriesPoints(data['DCOILBRENTEU'])
  const wti = isBrent ? seriesPoints(data['DCOILWTICO']) : own
  const spread = ratioStats(brent, wti, true)
  const stocks = seriesPoints(data.WCESTUS1)
  const spr = seriesPoints(data.WCSSTUS1)
  const stockLast = stocks.at(-1)
  const stockPrev = valueBack(stocks, 1)
  const stockDelta = stockLast && stockPrev ? stockLast.value - stockPrev.value : null
  const production = seriesPoints(data.WCRFPUS2)
  const util = seriesPoints(data.WPULEUS3)
  const refinery = seriesPoints(data.WCRRIUS2)
  const gasoline = seriesPoints(data.WGFUPUS2)
  const jet = seriesPoints(data.WKJUPUS2)
  const distillate = seriesPoints(data.WDIUPUS2)
  const prodLast = production.at(-1)
  const utilLast = util.at(-1)
  const refineryLast = refinery.at(-1)
  const opec = seriesPoints(data.EIA_OPEC_CRUDE)
  const spare = seriesPoints(data.STEO_COPS_OPEC)
  const indpro = seriesPoints(data.INDPRO)
  const opecLast = opec.at(-1)
  const spareLast = spare.at(-1)
  const indproLast = indpro.at(-1)
  const indproPrev = valueBack(indpro, 1)
  const indproChange = indproLast && indproPrev && indproPrev.value ? (indproLast.value / indproPrev.value - 1) * 100 : null
  const growthMetric: FrameworkMetric = indproLast
    ? {
      label: '全球增长 · 美国工业产出', sub: 'INDPRO · 月',
      value: indproLast.value.toFixed(2),
      detail: `${indproLast.date.slice(0, 7)}${indproChange == null ? '' : ` · 月 ${fmtSigned(indproChange, 1)}`}`,
    }
    : { label: '全球增长 · 美国工业产出', sub: 'INDPRO · 月', value: '—', detail: '未取到' }
  const nativeCurve = symbol === 'DCOILBRENTEU'
    ? futuresCurve(data, 'BZG27.NYM', 'BZZ27.NYM')
    : futuresCurve(data, 'CLF27.NYM', 'CLX27.NYM')
  const nativeNames = symbol === 'DCOILBRENTEU' ? ['BZG27.NYM', 'BZZ27.NYM'] : ['CLF27.NYM', 'CLX27.NYM']
  const scCurve = futuresCurve(data, 'SC2702.INE', 'SC2712.INE')
  const termMetric: FrameworkMetric = nativeCurve
    ? {
      label: `期限结构 · NYMEX ${isBrent ? 'Brent' : 'WTI'}`,
      sub: `近月 ${nativeNames[0].split('.')[0]} ${nativeCurve.near.value.toFixed(2)} / 远月 ${nativeNames[1].split('.')[0]} ${nativeCurve.far.value.toFixed(2)} 美元/桶`,
      value: `${nativeCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(nativeCurve.slope).toFixed(1)}%`,
      detail: `${mmdd(nativeCurve.far.date)} · 原生曲线`,
    }
    : scCurve
      ? {
        label: '期限结构 · 上海原油 SC', sub: `近月 SC2702 ${scCurve.near.value.toFixed(1)} / 远月 SC2712 ${scCurve.far.value.toFixed(1)} 元/桶`,
        value: `${scCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(scCurve.slope).toFixed(1)}%`,
        detail: `${mmdd(scCurve.far.date)} · 国内期货代理`,
      }
      : { label: '期限结构', sub: 'NYMEX / 上海原油近远月', value: '待接入', detail: '期货曲线', pending: true }
  const date = st.last?.date ?? ''
  const raw = macro.raw

  const cards: FrameworkCard[] = [
    { key: 'oil-supply', no: '01', title: '供给', tag: 'EIA · 周度', kind: 'metrics',
      metrics: [
        weeklyMetric('美国原油产量', 'WCRFPUS2', production, '千桶/日'),
        monthlyMetric('OPEC 原油产量（12 国合计）', 'EIA 国际 · 月', opec, '千桶/日', 0, '12 国合计'),
        monthlyMetric('OPEC 剩余产能', 'EIA STEO · 月', spare, '百万桶/日', 2, 'STEO 预估'),
        { label: '地缘事件', sub: '定性', value: '待接入', detail: '不量化', pending: true },
      ] },
    { key: 'oil-demand', no: '02', title: '需求', tag: 'EIA · 周度', kind: 'metrics',
      metrics: [
        weeklyMetric('炼厂产能利用率', 'WPULEUS3', util, '%', 1),
        weeklyMetric('炼厂原油净投入', 'WCRRIUS2', refinery, '千桶/日'),
        weeklyMetric('汽油产品供应', 'WGFUPUS2', gasoline, '千桶/日'),
        weeklyMetric('航煤产品供应', 'WKJUPUS2', jet, '千桶/日'),
        weeklyMetric('馏分油产品供应', 'WDIUPUS2', distillate, '千桶/日'),
        growthMetric,
      ] },
    { key: 'oil-inventory', no: '03', title: '库存', tag: 'EIA · 周度', kind: 'metrics',
      metrics: [
        weeklyMetric('EIA 商业原油库存', 'WCESTUS1', stocks, '千桶'),
        weeklyMetric('战略石油储备', 'WCSSTUS1', spr, '千桶'),
      ] },
    { key: 'oil-curve', no: '04', title: '价差与结构', tag: '价差 · 期限', kind: 'metrics',
      metrics: [
        ratioMetric('Brent−WTI 价差', spread, 2, ' 美元/桶'),
        termMetric,
      ] },
    { key: 'oil-macro', no: '05', title: '宏观金融条件', tag: '美元 · 实际利率', kind: 'metrics',
      metrics: [macro.metrics.dxy, macro.metrics.realRate, macro.metrics.vix] },
    { key: 'oil-quant', no: '06', title: '估值与风险', tag: '估值 · 趋势 · 波动', kind: 'metrics',
      meter: st.pct5y != null ? { label: '5 年价格分位（华泰口径）', value: st.pct5y, detail: `近 5 年日度样本 · ${mmdd(date)}` } : undefined,
      metrics: [
        { label: '偏离 200 日均线', value: fmtSigned(st.ma200Dev, 1), detail: mmdd(date) },
        percentMetric('20 日变化', st.chg20, mmdd(date), true),
        percentMetric('60 日变化', st.chg60, mmdd(date), true),
        { label: '20 日年化波动率', value: fmt(st.vol20, 1, '%'), detail: '日收益×√252' },
        { label: '60 日年化波动率', value: fmt(st.vol60, 1, '%'), detail: mmdd(date) },
        percentMetric('近 1 年最大回撤', st.mdd1y, date ? `${date} 起` : '未取到'),
      ] },
  ]
  const branches: FrameworkBranch[] = [
    { title: '供给', items: [
      prodLast ? { text: '美国原油产量', value: `${fmtInt(prodLast.value)} 千桶/日（${mmdd(prodLast.date)}${weeklyChange(production) ? `，周 ${weeklyChange(production)}` : ''}）` } : { text: '美国原油产量', value: '未取到' },
      opecLast ? { text: 'OPEC 原油产量（12 国）', value: `${fmtInt(opecLast.value)} 千桶/日（${opecLast.date.slice(0, 7)}）` } : { text: 'OPEC 原油产量（12 国）', value: '未取到' },
      spareLast ? { text: 'OPEC 剩余产能', value: `${spareLast.value.toFixed(2)} 百万桶/日（${spareLast.date.slice(0, 7)}，STEO）` } : { text: 'OPEC 剩余产能', value: '未取到' },
      { text: '地缘事件', value: '待接入（定性）', pending: true },
    ] },
    { title: '需求', items: [
      utilLast ? { text: '炼厂产能利用率', value: `${utilLast.value.toFixed(1)}%（${mmdd(utilLast.date)}${weeklyChange(util, 1) ? `，周 ${weeklyChange(util, 1)}` : ''}）` } : { text: '炼厂产能利用率', value: '未取到' },
      refineryLast ? { text: '炼厂原油净投入', value: `${fmtInt(refineryLast.value)} 千桶/日` } : { text: '炼厂原油净投入', value: '未取到' },
      gasoline.at(-1) ? { text: '汽油产品供应', value: `${fmtInt(gasoline.at(-1)!.value)} 千桶/日` } : { text: '汽油产品供应', value: '未取到' },
      jet.at(-1) ? { text: '航煤产品供应', value: `${fmtInt(jet.at(-1)!.value)} 千桶/日` } : { text: '航煤产品供应', value: '未取到' },
      indproLast ? { text: '美国工业产出（全球增长代理）', value: `${indproLast.value.toFixed(2)}（${indproLast.date.slice(0, 7)}）` } : { text: '美国工业产出（全球增长代理）', value: '未取到' },
    ] },
    { title: '库存', items: [
      { text: 'EIA 商业原油库存', value: stockLast ? `${fmtInt(stockLast.value)} 千桶${stockDelta == null ? '' : `（${mmdd(stockLast.date)}，周 ${fmtIntSigned(stockDelta)}）`}` : '未取到' },
      { text: '战略石油储备', value: spr.at(-1) ? `${fmtInt(spr.at(-1)!.value)} 千桶` : '未取到' },
    ] },
    { title: '价差与结构', items: [
      { text: 'Brent−WTI 价差', value: spread.value == null ? '—' : `${spread.value.toFixed(2)} 美元/桶（5年 ${fmt(spread.pct5y, 1, '%')} 分位）` },
      { text: nativeCurve ? `期限结构（NYMEX ${isBrent ? 'Brent' : 'WTI'}）` : '期限结构（上海原油 SC）', value: nativeCurve ? `${nativeCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(nativeCurve.slope).toFixed(1)}%（${nativeNames[0].split('.')[0]}→${nativeNames[1].split('.')[0]}）` : scCurve ? `${scCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(scCurve.slope).toFixed(1)}%（SC2702→SC2712）` : '待接入', pending: !nativeCurve && !scCurve },
    ] },
    { title: '宏观与量化', items: [
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: '实际利率', value: fmt(raw.realRatePct, 2, '%') },
      { text: '5 年分位', value: fmt(st.pct5y, 1, '%') },
      { text: '20 日年化波动', value: fmt(st.vol20, 1, '%') },
    ] },
  ]
  const summary = `截至 ${date || '最新观察日'}：${ownLabel} 处于 5 年 ${fmt(st.pct5y, 1, '%')} 分位，20 日 ${fmtSigned(st.chg20, 1)}，60 日 ${fmtSigned(st.chg60, 1)}；Brent−WTI 价差 ${fmt(spread.value, 2)} 美元/桶（5 年 ${fmt(spread.pct5y, 1, '%')} 分位）；EIA 商业原油库存 ${stockLast ? `${fmtInt(stockLast.value)} 千桶${stockDelta == null ? '' : `（周 ${fmtIntSigned(stockDelta)}）`}` : '未取到'}；美国原油产量 ${prodLast ? `${fmtInt(prodLast.value)} 千桶/日（周 ${weeklyChange(production)}）` : '未取到'}，炼厂产能利用率 ${utilLast ? `${utilLast.value.toFixed(1)}%（周 ${weeklyChange(util, 1)}）` : '未取到'}，汽油产品供应 ${gasoline.at(-1) ? `${fmtInt(gasoline.at(-1)!.value)} 千桶/日` : '未取到'}，OPEC 原油产量 ${opecLast ? `${fmtInt(opecLast.value)} 千桶/日` : '未取到'}；${nativeCurve ? `${isBrent ? 'Brent' : 'WTI'} 期限结构${nativeCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(nativeCurve.slope).toFixed(1)}%` : scCurve ? `SC 期限结构${scCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(scCurve.slope).toFixed(1)}%` : '期限结构待接入'}；美元指数 ${fmt(raw.dxyValue, 2)}，实际利率 ${fmt(raw.realRatePct, 2, '%')}；20 日年化波动 ${fmt(st.vol20, 1, '%')}，近 1 年最大回撤 ${fmtSigned(st.mdd1y, 1)}。地缘事件只做定性，OPEC 以外成员国产量待接入。`
  return {
    family: 'oil', title: '原油分析框架',
    root: { name: '原油', note: `${ownLabel} · ${fmt(st.last?.value, 2)} · ${date || '—'}` },
    branches, cards, summary,
    sourceNote: '方法出处：华泰期货附件 1 p.12 / p.29（5 年日度价格分位）、p.27（商业原油库存与浮仓跟踪）、p.31（六步框架）。数据：PBCIO 本地序列、FRED（含 INDPRO）、EIA API v2（库存 / 产量 / 炼厂开工 / 成品油供应 / OPEC 产量与剩余产能）、Yahoo（NYMEX 原油期货）、Tushare（上海原油期货，代理回退）；逐项带截至日，缺失显示「—」。',
  }
}

export function buildFramework(symbol: string, data: DataMap): FrameworkModel {
  const family = frameworkFamily(symbol)
  if (family === 'gold') return goldModel(symbol, data)
  if (family === 'silver') return silverModel(symbol, data)
  return oilModel(symbol, data)
}

function metricToneClass(tone?: Tone): string {
  return tone === 'up' ? ' is-up' : tone === 'down' ? ' is-down' : ''
}

export function CommodityFramework({ symbol }: { symbol: string }) {
  const requests = frameworkRequests(symbol)
  const queries = useQueries({
    queries: requests.map(request => {
      const dataset = request.dataset ?? 'series'
      const params = { symbol: request.symbol, limit: request.limit }
      return {
        queryKey: QK.pbcioObservations(dataset, { ...params }),
        queryFn: () => api.pbcioObservations(dataset, { ...params }),
        staleTime: 60_000,
        refetchInterval: 300_000,
      }
    }),
  })
  const data: DataMap = {}
  requests.forEach((request, index) => {
    const rows = queries[index].data?.rows
    data[request.symbol] = request.dataset === 'futures_daily'
      ? (rows ?? []).map(row => ({ ...row, value: row.close ?? row.value }))
      : rows
  })
  const loading = queries.some(query => query.isLoading)
  const error = queries.find(query => query.error)?.error
  const model = buildFramework(symbol, data)

  return <section aria-label="商品分析框架" className="pb-fw">
    <header className="pb-fw-head">
      <div>
        <span className="pb-fw-eyebrow">分析框架</span>
        <h2>{model.title}</h2>
      </div>
      <p className="pb-fw-sub">{model.root.note}</p>
    </header>
    {(loading || error) && <Notice loading={loading} error={error} />}

    <div className="pb-fw-map" role="img" aria-label={`${model.title}思维导图`}>
      <div className="pb-fw-root">
        <b>{model.root.name}</b>
        <small>{model.root.note}</small>
      </div>
      <div className="pb-fw-branches">
        {model.branches.map(branch => <div className="pb-fw-branch" key={branch.title}>
          <div className="pb-fw-bt">{branch.title}</div>
          <ul>
            {branch.items.map(item => <li key={item.text} className={item.pending ? 'is-pending' : ''}>
              <span>{item.text}</span>
              {item.value && <em>{item.value}</em>}
            </li>)}
          </ul>
        </div>)}
      </div>
    </div>

    <div className="pb-fw-cards">
      {model.cards.map(card => card.kind === 'pending' ? <article key={card.key} className="pb-fw-card is-pending">
        <div className="pb-fw-ch">
          <span className="pb-fw-no">{card.no}</span>
          <h3>{card.title}</h3>
          <span className="pb-fw-tag">{card.tag}</span>
        </div>
        <p className="pb-fw-hint">{card.hint}</p>
        <div className="pb-fw-slots">{card.slots?.map(slot => <span key={slot}>{slot}</span>)}</div>
      </article> : <article key={card.key} className="pb-fw-card">
        <div className="pb-fw-ch">
          <span className="pb-fw-no">{card.no}</span>
          <h3>{card.title}</h3>
          <span className="pb-fw-tag">{card.tag}</span>
        </div>
        {card.meter && <div className="pb-fw-meter">
          <div className="pb-fw-ml"><span>{card.meter.label}</span><b>{card.meter.value.toFixed(1)}%</b></div>
          <div className="pb-fw-bar"><i style={{ width: `${Math.max(0, Math.min(100, card.meter.value))}%` }} /></div>
          {card.meter.detail && <small>{card.meter.detail}</small>}
        </div>}
        <div className="pb-fw-rows">
          {card.metrics?.map(metric => <div className="pb-fw-row" key={metric.label}>
            <span className="pb-fw-nm">{metric.label}{metric.sub && <small>{metric.sub}</small>}</span>
            <b className={`pb-fw-val${metric.pending ? ' is-pending' : ''}${metricToneClass(metric.tone)}`}>{metric.value}</b>
            <span className="pb-fw-detail">{metric.detail}</span>
          </div>)}
        </div>
      </article>)}
    </div>

    <div className="pb-fw-summary">
      <span className="pb-fw-eyebrow">策略提炼 · 框架小结</span>
      <p>{model.summary}</p>
      <p className="pb-fw-disc">只复述页面已有数据的读数，不构成投资建议；轮动顺序（华泰 A1 p.9）为典型路径，不作为信号。</p>
    </div>

    <details className="pb-fw-source">
      <summary>框架口径与出处</summary>
      <p>{model.sourceNote}</p>
    </details>
  </section>
}
