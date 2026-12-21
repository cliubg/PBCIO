import { useQueries } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchRow } from '@/lib/pbcioTypes'
import { Notice } from './ui'

/**
 * 商品分析框架（2026-12-21）：每个品种族一套自己的框架——黄金（双属性）、白银（货币+工业周期）、
 * 原油（供需库存价差）。每个子项不只列读数，还给「边际变化 → 意味着什么 → 利多/利空」的规则化解读；
 * 没有数据的维度不展示（不再放"待接入"占位）；全部为规则机械映射，不构成投资建议。
 */

export type FrameworkFamily = 'gold' | 'silver' | 'oil'
type Tone = 'up' | 'down'
export type Signal = 'bull' | 'bear' | 'neutral'

export interface FrameworkMetric {
  label: string
  sub?: string
  value: string
  detail?: string
  tone?: Tone
  signal?: Signal
  meaning?: string
  brief?: string
}

export interface FrameworkMeter {
  label: string
  value: number
  detail?: string
  signal?: Signal
  meaning?: string
  brief?: string
}

export interface FrameworkBranchItem { text: string; value: string }

export interface FrameworkBranch { title: string; items: FrameworkBranchItem[] }

export interface FrameworkCard {
  key: string
  title: string
  tag: string
  metrics: FrameworkMetric[]
  meter?: FrameworkMeter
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
      'EIA_OPEC_CRUDE', 'COPS_OPEC', 'INDPRO']) {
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

interface RatioStats { value: number | null; date: string; pct5y: number | null; median: number | null; chg20: number | null }

function ratioStats(a: Pt[], b: Pt[], spread = false): RatioStats {
  const mapB = new Map(b.map(point => [point.date, point.value]))
  const points: Pt[] = []
  for (const point of a) {
    const other = mapB.get(point.date)
    if (other === undefined || other === 0) continue
    points.push({ date: point.date, value: spread ? point.value - other : point.value / other })
  }
  const last = points.at(-1)
  if (!last) return { value: null, date: '', pct5y: null, median: null, chg20: null }
  const cutoff = yearsAgo(last.date, 5)
  const window = points.filter(point => point.date >= cutoff).map(point => point.value).sort((x, y) => x - y)
  const median = window.length ? window[Math.floor(window.length / 2)] : null
  return { value: last.value, date: last.date, pct5y: percentile5y(points), median, chg20: changePct(points, 20) }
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

function dirSignal(value: number | null | undefined, up: Signal = 'bull', down: Signal = 'bear'): Signal | undefined {
  if (value == null || !Number.isFinite(value)) return undefined
  if (value > 0) return up
  if (value < 0) return down
  return 'neutral'
}

function pctSignal(pct: number | null | undefined): Signal | undefined {
  if (pct == null || !Number.isFinite(pct)) return undefined
  if (pct >= 80) return 'bear'
  if (pct <= 20) return 'bull'
  return 'neutral'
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
    dxyValue: number | null
    curveSpread: number | null
    breakevenPct: number | null
    vixValue: number | null
    cnyValue: number | null
  }
}

function buildMacro(data: DataMap, asset = '黄金', oil = false): MacroBlock {
  const real = seriesPoints(data.DFII10)
  const realLast = real.at(-1)
  const realPrev = valueBack(real, 20)
  const realRatePct = realLast?.value ?? null
  const realRateBp = realLast && realPrev ? (realLast.value - realPrev.value) * 100 : null
  const realRate: FrameworkMetric = {
    label: '美国 10 年期实际利率', sub: '10Y TIPS · DFII10',
    value: fmt(realRatePct, 2, '%'),
    detail: realLast ? `${realRateBp == null ? '' : `20日 ${signedBp(realRateBp)} · `}${mmdd(realLast.date)}` : '未取到',
    signal: dirSignal(realRateBp == null ? null : -realRateBp),
    meaning: realRateBp == null ? '缺少 20 日前读数，无法判断边际变化'
      : `20日 ${signedBp(realRateBp)}：实际利率${realRateBp < 0 ? '回落' : '上行'} → ${oil ? '融资与持有成本' : `持有${asset}的机会成本`}${realRateBp < 0 ? '下降' : '上升'}，${realRateBp < 0 ? '利多' : '利空'}${asset}`,
    brief: `实际利率 20日 ${signedBp(realRateBp)}`,
  }

  const dxy = seriesPoints(data.DXY)
  const dxyLast = dxy.at(-1)
  const dxyPct5 = percentile5y(dxy)
  const dxyChg20 = changePct(dxy, 20)
  const dxyMetric: FrameworkMetric = {
    label: '美元指数', sub: 'DXY',
    value: fmt(dxyLast?.value, 2),
    detail: dxyLast ? `${dxyChg20 == null ? '' : `20日 ${fmtSigned(dxyChg20, 2)} · `}5年 ${fmt(dxyPct5, 1, '%')} 分位 · ${mmdd(dxyLast.date)}` : '未取到',
    signal: dxyChg20 == null ? undefined : dirSignal(dxyChg20, 'bear', 'bull'),
    meaning: dxyChg20 == null ? '缺少 20 日前读数，无法判断边际变化'
      : `20日 ${fmtSigned(dxyChg20, 2)}：美元${dxyChg20 > 0 ? '走强' : '走弱'} → 美元计价${asset}${dxyChg20 > 0 ? '承压' : '获得支撑'}，${dxyChg20 > 0 ? '利空' : '利多'}${asset}`,
    brief: `美元指数 20日 ${fmtSigned(dxyChg20, 2)}`,
  }

  const tenPts = seriesPoints(data.DGS10)
  const twoPts = seriesPoints(data.DGS2)
  const ten = tenPts.at(-1)
  const two = twoPts.at(-1)
  const tenPrev = valueBack(tenPts, 20)
  const twoPrev = valueBack(twoPts, 20)
  const curveSpread = ten && two ? ten.value - two.value : null
  const curveDeltaBp = ten && two && tenPrev && twoPrev ? ((ten.value - two.value) - (tenPrev.value - twoPrev.value)) * 100 : null
  const curveMetric: FrameworkMetric = {
    label: '美债 10Y−2Y 利差', sub: ten && two ? `10Y ${ten.value.toFixed(2)}% / 2Y ${two.value.toFixed(2)}%` : 'DGS10 − DGS2',
    value: curveSpread == null ? '—' : `${curveSpread > 0 ? '+' : ''}${curveSpread.toFixed(2)}`,
    detail: ten ? `百分点${curveDeltaBp == null ? '' : ` · 20日 ${signedBp(curveDeltaBp)}`} · ${mmdd(ten.date)}` : '未取到',
    signal: curveDeltaBp == null ? undefined : dirSignal(curveDeltaBp, 'bear', 'bull'),
    meaning: curveDeltaBp == null ? '缺少 20 日前读数，无法判断边际变化'
      : `20日 ${signedBp(curveDeltaBp)}：曲线${curveDeltaBp > 0 ? '走陡 → 增长与通胀预期升温、避险降温，偏空黄金' : '走平/倒挂加深 → 增长预期放缓、避险升温，偏多黄金'}`,
    brief: `10Y−2Y 20日 ${signedBp(curveDeltaBp)}`,
  }

  const be = seriesPoints(data.T10YIE)
  const beLast = be.at(-1)
  const bePrev = valueBack(be, 20)
  const beDelta = beLast && bePrev ? (beLast.value - bePrev.value) * 100 : null
  const breakevenMetric: FrameworkMetric = {
    label: '10 年期盈亏平衡通胀', sub: 'T10YIE',
    value: fmt(beLast?.value, 2, '%'),
    detail: beLast ? `${beDelta == null ? '' : `20日 ${signedBp(beDelta)} · `}${mmdd(beLast.date)}` : '未取到',
    signal: dirSignal(beDelta),
    meaning: beDelta == null ? '缺少 20 日前读数，无法判断边际变化'
      : `20日 ${signedBp(beDelta)}：通胀预期${beDelta > 0 ? '升温' : '回落'} → ${asset}抗通胀需求${beDelta > 0 ? '增加' : '减弱'}，${beDelta > 0 ? '利多' : '利空'}${asset}`,
    brief: `盈亏平衡通胀 20日 ${signedBp(beDelta)}`,
  }

  const vix = seriesPoints(data.VIXCLS)
  const vixLast = vix.at(-1)
  const vixPrev = valueBack(vix, 20)
  const vixDelta = vixLast && vixPrev ? vixLast.value - vixPrev.value : null
  const vixMetric: FrameworkMetric = {
    label: 'VIX 恐慌指数', sub: 'VIXCLS',
    value: fmt(vixLast?.value, 2),
    detail: vixLast ? `${vixDelta == null ? '' : `20日 ${fmtSigned(vixDelta, 2, '')} · `}${mmdd(vixLast.date)}` : '未取到',
    signal: oil ? dirSignal(vixDelta, 'bear', 'bull') : dirSignal(vixDelta, 'bull', 'bear'),
    meaning: vixDelta == null ? '缺少 20 日前读数，无法判断边际变化'
      : oil
        ? `20日 ${fmtSigned(vixDelta, 2, '')}：恐慌指数${vixDelta > 0 ? '上升 → 风险偏好下降、需求担忧升温，利空原油' : '回落 → 风险偏好回升、需求担忧缓解，利多原油'}`
        : `20日 ${fmtSigned(vixDelta, 2, '')}：恐慌指数${vixDelta > 0 ? '上升 → 避险需求升温，利多' : '回落 → 避险需求降温，利空'}${asset}`,
    brief: `VIX 20日 ${fmtSigned(vixDelta, 2, '')}`,
  }

  const cny = seriesPoints(data['CFETS_USDCNY.CN'])
  const cnyLast = cny.at(-1)
  const cnyPct5 = percentile5y(cny)
  const cnyChg20 = changePct(cny, 20)
  const cnyMetric: FrameworkMetric = {
    label: '美元兑人民币中间价', sub: 'CFETS',
    value: fmt(cnyLast?.value, 4),
    detail: cnyLast ? `${cnyChg20 == null ? '' : `20日 ${fmtSigned(cnyChg20, 2)} · `}5年 ${fmt(cnyPct5, 1, '%')} 分位 · ${mmdd(cnyLast.date)}` : '未取到',
    signal: dirSignal(cnyChg20),
    meaning: cnyChg20 == null ? '缺少 20 日前读数，无法判断边际变化'
      : `20日 ${fmtSigned(cnyChg20, 2)}：人民币${cnyChg20 > 0 ? '走弱（美元兑人民币上升）→ 人民币计价' + asset + '获得支撑，利多' + asset : '走强（美元兑人民币下降）→ 人民币计价' + asset + '承压，利空' + asset}`,
    brief: `人民币 20日 ${fmtSigned(cnyChg20, 2)}`,
  }

  return {
    metrics: { realRate, dxy: dxyMetric, curve: curveMetric, breakeven: breakevenMetric, vix: vixMetric, cny: cnyMetric },
    raw: {
      realRatePct, realRateBp,
      dxyValue: dxyLast?.value ?? null,
      curveSpread,
      breakevenPct: beLast?.value ?? null,
      vixValue: vixLast?.value ?? null,
      cnyValue: cnyLast?.value ?? null,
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

function buildQuantCard(st: PriceStats, date: string, scope: string, extra: FrameworkMetric[]): FrameworkCard {
  const pct = st.pct5y
  const meter: FrameworkMeter | undefined = pct != null
    ? {
      label: '5 年价格分位（估值）', value: pct, detail: `近 5 年日度样本 · ${mmdd(date)}`,
      signal: pctSignal(pct),
      meaning: `近 5 年 ${pct.toFixed(1)}% 分位：${pct >= 80 ? '价格处于历史高位，估值偏高，追高性价比下降，估值面利空' : pct <= 20 ? '价格处于历史低位，估值偏低，安全边际较厚，估值面利多' : '价格处于历史中段，估值适中，方向中性'}`,
      brief: `5年分位 ${pct.toFixed(1)}%`,
    }
    : undefined
  return {
    key: `${scope}-quant`, title: '比价与量化', tag: '估值 · 趋势 · 比价',
    meter,
    metrics: [
      {
        label: '偏离 200 日均线', value: fmtSigned(st.ma200Dev, 1), detail: mmdd(date),
        signal: dirSignal(st.ma200Dev),
        meaning: st.ma200Dev == null ? '样本不足 200 日' : `偏离 ${fmtSigned(st.ma200Dev, 1)}：价格${st.ma200Dev >= 0 ? '站上' : '低于'} 200 日均线 → 中期趋势${st.ma200Dev >= 0 ? '偏强' : '偏弱'}，${st.ma200Dev >= 0 ? '利多' : '利空'}`,
        brief: `MA200偏离 ${fmtSigned(st.ma200Dev, 1)}`,
      },
      {
        label: '20 日变化', value: fmtSigned(st.chg20, 1), detail: mmdd(date), tone: toneOf(st.chg20),
        signal: dirSignal(st.chg20),
        meaning: st.chg20 == null ? '样本不足' : `20日 ${fmtSigned(st.chg20, 1)}：短线动量${st.chg20 >= 0 ? '向上' : '向下'} → ${st.chg20 >= 0 ? '短期偏多' : '短期偏空'}`,
        brief: `20日 ${fmtSigned(st.chg20, 1)}`,
      },
      {
        label: '60 日变化', value: fmtSigned(st.chg60, 1), detail: mmdd(date), tone: toneOf(st.chg60),
        signal: dirSignal(st.chg60),
        meaning: st.chg60 == null ? '样本不足' : `60日 ${fmtSigned(st.chg60, 1)}：中期趋势${st.chg60 >= 0 ? '向上' : '向下'} → ${st.chg60 >= 0 ? '中期偏多' : '中期偏空'}`,
        brief: `60日 ${fmtSigned(st.chg60, 1)}`,
      },
      ...extra,
    ],
  }
}

function buildRiskCard(st: PriceStats, date: string, scope: string): FrameworkCard {
  const volSignal: Signal = 'neutral'
  return {
    key: `${scope}-risk`, title: '波动与风险', tag: '波动 · 回撤',
    metrics: [
      {
        label: '20 日年化波动率', value: fmt(st.vol20, 1, '%'), detail: '日收益×√252', signal: volSignal,
        meaning: st.vol20 == null || st.vol60 == null ? '样本不足'
          : `20 日波动 ${st.vol20.toFixed(1)}% ${st.vol20 > st.vol60 ? '高于' : '低于'} 60 日 ${st.vol60.toFixed(1)}% → 短期波动${st.vol20 > st.vol60 ? '放大' : '收敛'}，风险${st.vol20 > st.vol60 ? '上升' : '下降'}`,
      },
      {
        label: '60 日年化波动率', value: fmt(st.vol60, 1, '%'), detail: mmdd(date), signal: volSignal,
        meaning: `60 日波动 ${fmt(st.vol60, 1, '%')}：中期波动水平，只衡量风险，不直接给方向`,
      },
      {
        label: '近 1 年最大回撤', value: fmtSigned(st.mdd1y, 1), detail: date ? `${date} 起` : '未取到', signal: volSignal,
        meaning: st.mdd1y == null ? '样本不足' : `过去一年自高点最大回撤 ${fmtSigned(st.mdd1y, 1)}：衡量尾部风险，幅度越大说明前期跌势越剧烈，不直接给方向`,
      },
    ],
  }
}

function ratioMetric(label: string, stats: RatioStats, digits: number, meaningFor: (stats: RatioStats) => { signal: Signal; meaning: string; brief: string }): FrameworkMetric {
  if (stats.value == null) return { label, value: '—', detail: '未取到', signal: 'neutral', meaning: '暂无数据' }
  const read = meaningFor(stats)
  return {
    label, value: stats.value.toFixed(digits),
    detail: `5年 ${fmt(stats.pct5y, 1, '%')} 分位${stats.chg20 == null ? '' : ` · 20日 ${fmtSigned(stats.chg20, 1)}`} · ${mmdd(stats.date)}`,
    signal: read.signal, meaning: read.meaning, brief: read.brief,
  }
}

function ratioChangePhrase(stats: RatioStats): string {
  return stats.chg20 == null ? '' : `20日 ${fmtSigned(stats.chg20, 1)}`
}

/** EIA 周度流量/库存指标：带周变化 + 利多/利空规则。 */
function flowMetric(label: string, sub: string, points: Pt[], opts: { unit: string; digits?: number; up: string; down: string; upSignal: Signal; downSignal: Signal }): FrameworkMetric {
  const last = points.at(-1)
  const previous = valueBack(points, 1)
  if (!last) return { label, sub, value: '—', detail: '未取到', signal: 'neutral', meaning: '暂无数据' }
  const delta = previous ? last.value - previous.value : null
  const digits = opts.digits ?? 0
  const value = digits > 0 ? `${last.value.toFixed(digits)}${opts.unit === '%' ? '%' : ''}` : fmtInt(last.value)
  const deltaText = delta == null ? '' : digits > 0 ? `${delta > 0 ? '+' : ''}${delta.toFixed(digits)}` : fmtIntSigned(delta)
  const detail = `${opts.unit} · ${mmdd(last.date)}${deltaText ? ` · 周 ${deltaText}` : ''}`
  const signal: Signal | undefined = delta == null ? undefined : delta > 0 ? opts.upSignal : delta < 0 ? opts.downSignal : 'neutral'
  const meaning = delta == null ? '缺少上期读数，无法判断边际变化'
    : `周 ${deltaText}${opts.unit === '%' ? 'pct' : ''}：${delta > 0 ? opts.up : opts.down}`
  return { label, sub, value, detail, signal, meaning, brief: delta == null ? undefined : `${label} 周 ${deltaText}` }
}

/** EIA 月度指标：带环比变化 + 利多/利空规则。 */
function monthlyMetric(label: string, sub: string, points: Pt[], opts: { unit: string; digits?: number; note?: string; up: string; down: string; upSignal: Signal; downSignal: Signal }): FrameworkMetric {
  const last = points.at(-1)
  const previous = valueBack(points, 1)
  if (!last) return { label, sub, value: '—', detail: '未取到', signal: 'neutral', meaning: '暂无数据' }
  const delta = previous ? last.value - previous.value : null
  const digits = opts.digits ?? 0
  const value = digits > 0 ? last.value.toFixed(digits) : fmtInt(last.value)
  const deltaText = delta == null ? '' : digits > 0 ? `${delta > 0 ? '+' : ''}${delta.toFixed(digits)}` : fmtIntSigned(delta)
  const month = last.date.slice(0, 7)
  const detail = `${opts.unit} · ${month}${opts.note ? ` · ${opts.note}` : ''}`
  const signal: Signal | undefined = delta == null ? undefined : delta > 0 ? opts.upSignal : delta < 0 ? opts.downSignal : 'neutral'
  const meaning = delta == null ? '缺少上月读数，无法判断边际变化' : `${month} 环比 ${deltaText}：${delta > 0 ? opts.up : opts.down}`
  return { label, sub, value, detail, signal, meaning, brief: delta == null ? undefined : `${label} 月 ${deltaText}` }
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
  if (!reading) return { label, sub, value: '—', detail: '未取到（CFTC）', signal: 'neutral', meaning: '暂无数据' }
  const ratio = reading.oi ? reading.net / reading.oi * 100 : null
  const signal: Signal | undefined = reading.change == null ? undefined : dirSignal(reading.change)
  const meaning = reading.change == null ? '缺少上周对比'
    : `周 ${fmtIntSigned(reading.change)} 张：基金非商业净多头${reading.change > 0 ? '加仓' : '减仓'} → 资金面${reading.change > 0 ? '边际利多' : '边际利空'}${ratio == null ? '' : `；净多头占总持仓 ${ratio.toFixed(1)}%`}`
  return {
    label, sub,
    value: `${reading.net > 0 ? '+' : ''}${fmtInt(reading.net)}`,
    detail: `${mmdd(reading.date)}${reading.change == null ? '' : ` · 周 ${fmtIntSigned(reading.change)}`}${reading.oi == null ? '' : ` · 总持仓 ${fmtInt(reading.oi)}`}`,
    signal, meaning, brief: reading.change == null ? undefined : `CFTC 周 ${fmtIntSigned(reading.change)} 张`,
  }
}

interface CurveReading { near: Pt; far: Pt; slope: number }

function futuresCurve(data: DataMap, nearSymbol: string, farSymbol: string): CurveReading | null {
  const near = seriesPoints(data[nearSymbol]).at(-1)
  const far = seriesPoints(data[farSymbol]).at(-1)
  if (!near || !far || near.value === 0) return null
  return { near, far, slope: (far.value / near.value - 1) * 100 }
}

function curveMetricFor(kind: 'gold' | 'oil', curve: CurveReading | null, names: [string, string], asset: string): FrameworkMetric {
  const isDomestic = names[0].includes('SHF') || names[0].includes('INE')
  const isComexGold = kind === 'gold' && names[0].includes('GC')
  const label = kind === 'gold' ? `期限结构 · ${isComexGold ? 'COMEX 黄金' : '沪金 AU'}`
    : `期限结构 · ${names[0].startsWith('BZ') ? 'NYMEX Brent' : names[0].startsWith('CL') ? 'NYMEX WTI' : '上海原油 SC'}`
  const unit = kind === 'gold' ? (isComexGold ? '美元/盎司' : '元/克') : (names[0].startsWith('SC') ? '元/桶' : '美元/桶')
  const digits = kind === 'gold' ? 1 : 2
  if (!curve) return { label, value: '—', detail: '未取到', signal: 'neutral', meaning: '暂无期货曲线数据' }
  const direction = curve.slope >= 0 ? '升水' : '贴水'
  const isBackwardation = curve.slope < 0
  const signal: Signal = kind === 'gold' ? 'neutral' : isBackwardation ? 'bull' : 'bear'
  const meaning = kind === 'gold'
    ? `远月${direction} ${Math.abs(curve.slope).toFixed(2)}%：${isComexGold ? 'COMEX 黄金' : '沪金'}期货曲线${isBackwardation ? '近高远低（backwardation），现货偏紧' : '近低远高（contango），主要反映持有成本'}；对金价方向${isBackwardation ? '偏多' : '中性'}`
    : `远月${direction} ${Math.abs(curve.slope).toFixed(1)}%：${isBackwardation ? '近高远低，现货偏紧，利多' : '近低远高，供给宽松，利空'}${asset}`
  return {
    label,
    sub: `近月 ${names[0].split('.')[0]} ${curve.near.value.toFixed(digits)} / 远月 ${names[1].split('.')[0]} ${curve.far.value.toFixed(digits)} ${unit}`,
    value: `${kind === 'oil' ? '远月' : ''}${direction} ${Math.abs(curve.slope).toFixed(kind === 'gold' ? 2 : 1)}%`,
    detail: `${mmdd(curve.far.date)} · ${isDomestic ? '国内期货代理' : '原生曲线'}`,
    signal, meaning, brief: `期限结构 ${direction} ${Math.abs(curve.slope).toFixed(kind === 'gold' ? 2 : 1)}%`,
  }
}

function summarize(cards: FrameworkCard[], dateLabel: string, priceLine: string): string {
  const counted: { signal?: Signal; brief?: string; label: string }[] = []
  for (const card of cards) {
    if (card.meter?.signal) counted.push({ signal: card.meter.signal, brief: card.meter.brief, label: card.meter.label })
    for (const metric of card.metrics) counted.push({ signal: metric.signal, brief: metric.brief, label: metric.label })
  }
  const withSignal = counted.filter(item => item.signal)
  const bulls = withSignal.filter(item => item.signal === 'bull').slice(0, 3).map(item => item.brief || item.label)
  const bears = withSignal.filter(item => item.signal === 'bear').slice(0, 3).map(item => item.brief || item.label)
  const bull = withSignal.filter(item => item.signal === 'bull').length
  const bear = withSignal.filter(item => item.signal === 'bear').length
  const neutral = withSignal.filter(item => item.signal === 'neutral').length
  return `${dateLabel}：${priceLine}。${withSignal.length} 项有数读数中，利多 ${bull} 项、利空 ${bear} 项、中性 ${neutral} 项。主要利多：${bulls.join('、') || '无'}；主要利空：${bears.join('、') || '无'}。`
}

function goldModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data, '黄金')
  const raw = macro.raw
  const silver = seriesPoints(data['XAGUSD.FXCM'])
  const goldSilver = ratioStats(own, silver)
  const wti = seriesPoints(data['DCOILWTICO'])
  const goldOil = ratioStats(own, wti)
  const comexCurve = futuresCurve(data, 'GCZ26.CMX', 'GCJ27.CMX')
  const auCurve = futuresCurve(data, 'AU2702.SHF', 'AU2706.SHF')
  const cftc = cftcReading(data, 'CFTC_GOLD')
  const date = st.last?.date ?? ''
  const usedCurve = comexCurve ?? auCurve
  const curveNames: [string, string] = comexCurve ? ['GCZ26.CMX', 'GCJ27.CMX'] : ['AU2702.SHF', 'AU2706.SHF']

  const extra: FrameworkMetric[] = [
    ratioMetric('金银比', goldSilver, 2, stats => ({
      signal: 'neutral',
      meaning: `金银比 ${stats.value!.toFixed(2)}（5年 ${fmt(stats.pct5y, 1, '%')} 分位，${ratioChangePhrase(stats) || '20日 —'}）：比值${(stats.chg20 ?? 0) >= 0 ? '上升，黄金相对白银走强' : '回落，黄金相对白银走弱'}；这是相对强弱指标，对黄金方向中性`,
      brief: `金银比 ${stats.value!.toFixed(2)}`,
    })),
    ratioMetric('金油比', goldOil, 1, stats => ({
      signal: 'neutral',
      meaning: `金油比 ${stats.value!.toFixed(1)}（5年 ${fmt(stats.pct5y, 1, '%')} 分位）：处于历史${(stats.pct5y ?? 50) >= 80 ? '高位' : (stats.pct5y ?? 50) <= 20 ? '低位' : '中段'}，反映黄金相对原油的强弱，对黄金方向中性`,
      brief: `金油比 ${stats.value!.toFixed(1)}`,
    })),
    curveMetricFor('gold', usedCurve, curveNames, '黄金'),
  ]

  const cards: FrameworkCard[] = [
    { key: 'gold-macro', title: '金融属性 · 保值', tag: '实际利率 · 美元', metrics: [macro.metrics.realRate, macro.metrics.dxy, macro.metrics.curve, macro.metrics.breakeven] },
    { key: 'gold-haven', title: '金融属性 · 避险', tag: 'VIX · 人民币', metrics: [macro.metrics.vix, macro.metrics.cny] },
    buildQuantCard(st, date, 'gold', extra),
    { key: 'gold-flows', title: '资金与持仓', tag: 'CFTC · 周度', metrics: [cftcMetric('COMEX 黄金非商业净多头', 'CFTC 周报', cftc)] },
    buildRiskCard(st, date, 'gold'),
  ]
  const branches: FrameworkBranch[] = [
    { title: '金融属性 · 保值', items: [
      { text: '10Y 实际利率', value: `${fmt(raw.realRatePct, 2, '%')}${raw.realRateBp == null ? '' : `（20日 ${signedBp(raw.realRateBp)}）`}` },
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: '10Y−2Y 利差', value: raw.curveSpread == null ? '—' : `${raw.curveSpread > 0 ? '+' : ''}${raw.curveSpread.toFixed(2)}` },
      { text: '盈亏平衡通胀', value: fmt(raw.breakevenPct, 2, '%') },
    ] },
    { title: '金融属性 · 避险', items: [
      { text: 'VIX', value: fmt(raw.vixValue, 2) },
      { text: '美元兑人民币', value: fmt(raw.cnyValue, 4) },
    ] },
    { title: '比价与量化', items: [
      { text: '金银比', value: `${fmt(goldSilver.value, 2)}（5年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）` },
      { text: '金油比', value: fmt(goldOil.value, 1) },
      { text: '5 年价格分位（估值）', value: fmt(st.pct5y, 1, '%') },
      { text: 'COMEX 黄金期限结构', value: usedCurve ? `${usedCurve.slope >= 0 ? '升水' : '贴水'} ${Math.abs(usedCurve.slope).toFixed(2)}%（${curveNames[0].split('.')[0]}→${curveNames[1].split('.')[0]}）` : '—' },
    ] },
    { title: '资金与持仓', items: [
      { text: 'COMEX 黄金非商业净多头', value: cftc ? `${cftc.net > 0 ? '+' : ''}${fmtInt(cftc.net)} 张${cftc.change == null ? '' : `（周 ${fmtIntSigned(cftc.change)}）`}` : '—' },
    ] },
  ]
  const priceLine = `金价 ${fmt(st.last?.value, 2)}，5 年 ${fmt(st.pct5y, 1, '%')} 分位，20 日 ${fmtSigned(st.chg20, 1)}，60 日 ${fmtSigned(st.chg60, 1)}`
  return {
    family: 'gold', title: '黄金分析框架',
    root: { name: '黄金', note: `伦敦金现货 · ${fmt(st.last?.value, 2)} · ${date || '—'}` },
    branches, cards, summary: summarize(cards, `截至 ${date || '最新观察日'}`, priceLine),
    sourceNote: '方法出处：华泰期货《黄金框架》A3 p.1 双属性分析框架、A3 p.5 金银比价；5 年日度价格分位口径 A1 p.12 / p.29。数据：PBCIO 本地序列、FRED、Yahoo（COMEX 黄金期货）、Tushare（沪金期货，代理回退）、CFTC；逐项带截至日，缺失显示「—」。利多/利空为规则机械映射，不构成投资建议。',
  }
}

function silverModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data, '白银')
  const raw = macro.raw
  const gold = seriesPoints(data['XAUUSD.FXCM'])
  const goldSilver = ratioStats(gold, own)
  const cftc = cftcReading(data, 'CFTC_SILVER')
  const date = st.last?.date ?? ''

  const extra: FrameworkMetric[] = [
    ratioMetric('金银比', goldSilver, 2, stats => {
      const pct = stats.pct5y ?? 50
      const signal: Signal = pct >= 70 ? 'bull' : pct <= 30 ? 'bear' : 'neutral'
      const position = pct >= 70 ? '白银相对黄金偏便宜（估值面偏多）' : pct <= 30 ? '白银相对黄金偏贵（估值面偏空）' : '比值处于中段，相对估值中性'
      return {
        signal,
        meaning: `金银比 ${stats.value!.toFixed(2)}（5年 ${fmt(stats.pct5y, 1, '%')} 分位，${ratioChangePhrase(stats) || '20日 —'}）：${position}`,
        brief: `金银比 5年 ${fmt(stats.pct5y, 1, '%')} 分位`,
      }
    }),
  ]
  const cards: FrameworkCard[] = [
    { key: 'silver-money', title: '货币属性', tag: '实际利率 · 美元', metrics: [macro.metrics.realRate, macro.metrics.dxy, macro.metrics.vix] },
    buildQuantCard(st, date, 'silver', extra),
    { key: 'silver-flows', title: '资金与持仓', tag: 'CFTC · 周度', metrics: [cftcMetric('COMEX 白银非商业净多头', 'CFTC 周报', cftc)] },
    buildRiskCard(st, date, 'silver'),
  ]
  const branches: FrameworkBranch[] = [
    { title: '货币属性', items: [
      { text: '10Y 实际利率', value: fmt(raw.realRatePct, 2, '%') },
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: 'VIX', value: fmt(raw.vixValue, 2) },
    ] },
    { title: '比价与量化', items: [
      { text: '金银比', value: `${fmt(goldSilver.value, 2)}（5年 ${fmt(goldSilver.pct5y, 1, '%')} 分位）` },
      { text: '5 年价格分位（估值）', value: fmt(st.pct5y, 1, '%') },
      { text: '偏离 200 日均线', value: fmtSigned(st.ma200Dev, 1) },
      { text: '20 日年化波动', value: fmt(st.vol20, 1, '%') },
    ] },
    { title: '资金与持仓', items: [
      { text: 'COMEX 白银非商业净多头', value: cftc ? `${cftc.net > 0 ? '+' : ''}${fmtInt(cftc.net)} 张${cftc.change == null ? '' : `（周 ${fmtIntSigned(cftc.change)}）`}` : '—' },
    ] },
  ]
  const priceLine = `银价 ${fmt(st.last?.value, 3)}，5 年 ${fmt(st.pct5y, 1, '%')} 分位，20 日 ${fmtSigned(st.chg20, 1)}，60 日 ${fmtSigned(st.chg60, 1)}`
  return {
    family: 'silver', title: '白银分析框架',
    root: { name: '白银', note: `伦敦银现货 · ${fmt(st.last?.value, 3)} · ${date || '—'}` },
    branches, cards, summary: summarize(cards, `截至 ${date || '最新观察日'}`, priceLine),
    sourceNote: '方法出处：华泰期货《黄金框架》A3 p.1（双属性）、A3 p.5（白银叠加工业与光伏周期）；5 年分位口径 A1 p.12 / p.29。数据：PBCIO 本地序列、FRED、CFTC；逐项带截至日，缺失显示「—」。利多/利空为规则机械映射，不构成投资建议。',
  }
}

function oilModel(symbol: string, data: DataMap): FrameworkModel {
  const own = seriesPoints(data[symbol])
  const st = priceStats(own)
  const macro = buildMacro(data, '原油', true)
  const raw = macro.raw
  const isBrent = symbol === 'DCOILBRENTEU'
  const ownLabel = isBrent ? 'Brent 欧洲现货' : 'WTI 库欣现货'
  const brent = isBrent ? own : seriesPoints(data['DCOILBRENTEU'])
  const wti = isBrent ? seriesPoints(data['DCOILWTICO']) : own
  const spread = ratioStats(brent, wti, true)
  const stocks = seriesPoints(data.WCESTUS1)
  const spr = seriesPoints(data.WCSSTUS1)
  const production = seriesPoints(data.WCRFPUS2)
  const util = seriesPoints(data.WPULEUS3)
  const refinery = seriesPoints(data.WCRRIUS2)
  const gasoline = seriesPoints(data.WGFUPUS2)
  const jet = seriesPoints(data.WKJUPUS2)
  const distillate = seriesPoints(data.WDIUPUS2)
  const opec = seriesPoints(data.EIA_OPEC_CRUDE)
  const spare = seriesPoints(data.COPS_OPEC)
  const indpro = seriesPoints(data.INDPRO)
  const opecLast = opec.at(-1)
  const spareLast = spare.at(-1)
  const indproLast = indpro.at(-1)
  const nativeCurve = isBrent
    ? futuresCurve(data, 'BZG27.NYM', 'BZZ27.NYM')
    : futuresCurve(data, 'CLF27.NYM', 'CLX27.NYM')
  const nativeNames: [string, string] = isBrent ? ['BZG27.NYM', 'BZZ27.NYM'] : ['CLF27.NYM', 'CLX27.NYM']
  const scCurve = futuresCurve(data, 'SC2702.INE', 'SC2712.INE')
  const usedCurve = nativeCurve ?? scCurve
  const curveNames: [string, string] = nativeCurve ? nativeNames : ['SC2702.INE', 'SC2712.INE']
  const date = st.last?.date ?? ''

  const stockMetric = flowMetric('EIA 商业原油库存', 'WCESTUS1', stocks, {
    unit: '千桶', upSignal: 'bear', downSignal: 'bull',
    up: '库存累积 → 供需偏松，利空原油', down: '库存去化 → 供需偏紧，利多原油',
  })
  const sprMetric = flowMetric('战略石油储备', 'WCSSTUS1', spr, {
    unit: '千桶', upSignal: 'bull', downSignal: 'bear',
    up: '战略储备回补 → 吸收即期供应，偏利多原油', down: '战略储备下降（释放）→ 即期供应增加，偏利空原油',
  })
  const spreadMetric = ratioMetric('Brent−WTI 价差', spread, 2, stats => ({
    signal: 'neutral',
    meaning: `价差 ${stats.value!.toFixed(2)} 美元/桶（5年 ${fmt(stats.pct5y, 1, '%')} 分位，${ratioChangePhrase(stats) || '20日 —'}）：反映 Brent 相对 WTI 的区域/海运溢价，对油价方向中性（走阔=非美偏紧）`,
    brief: `Brent−WTI 价差 ${stats.value!.toFixed(2)}`,
  }))
  const termMetric = curveMetricFor('oil', usedCurve, curveNames, '原油')

  const cards: FrameworkCard[] = [
    { key: 'oil-supply', title: '供给', tag: 'EIA · 周度 / 月', metrics: [
      flowMetric('美国原油产量', 'WCRFPUS2', production, {
        unit: '千桶/日', upSignal: 'bear', downSignal: 'bull',
        up: '美国产量上升 → 供给增加，利空原油', down: '美国产量下降 → 供给收缩，利多原油',
      }),
      monthlyMetric('OPEC 原油产量（12 国合计）', 'EIA 国际 · 月', opec, {
        unit: '千桶/日', note: '12 国合计', upSignal: 'bear', downSignal: 'bull',
        up: 'OPEC 增产 → 供给增加，利空原油', down: 'OPEC 减产 → 供给收缩，利多原油',
      }),
      monthlyMetric('OPEC 剩余产能', 'EIA STEO · 月', spare, {
        unit: '百万桶/日', digits: 2, note: 'STEO 预估', upSignal: 'bear', downSignal: 'bull',
        up: '剩余产能回升 → 供应缓冲变厚，利空原油', down: '剩余产能下降 → 供应缓冲变薄、地缘扰动更敏感，利多原油',
      }),
    ] },
    { key: 'oil-demand', title: '需求', tag: 'EIA · 周度', metrics: [
      flowMetric('炼厂产能利用率', 'WPULEUS3', util, {
        unit: '%', digits: 1, upSignal: 'bull', downSignal: 'bear',
        up: '炼厂开工回升 → 原油需求走强，利多原油', down: '炼厂开工回落 → 原油需求走弱，利空原油',
      }),
      flowMetric('炼厂原油净投入', 'WCRRIUS2', refinery, {
        unit: '千桶/日', upSignal: 'bull', downSignal: 'bear',
        up: '炼厂投料增加 → 原油需求走强，利多原油', down: '炼厂投料减少 → 原油需求走弱，利空原油',
      }),
      flowMetric('汽油产品供应', 'WGFUPUS2', gasoline, {
        unit: '千桶/日', upSignal: 'bull', downSignal: 'bear',
        up: '汽油需求回升 → 利多原油', down: '汽油需求回落 → 利空原油',
      }),
      flowMetric('航煤产品供应', 'WKJUPUS2', jet, {
        unit: '千桶/日', upSignal: 'bull', downSignal: 'bear',
        up: '航煤需求回升 → 利多原油', down: '航煤需求回落 → 利空原油',
      }),
      flowMetric('馏分油产品供应', 'WDIUPUS2', distillate, {
        unit: '千桶/日', upSignal: 'bull', downSignal: 'bear',
        up: '馏分油需求回升 → 利多原油', down: '馏分油需求回落 → 利空原油',
      }),
      monthlyMetric('全球增长 · 美国工业产出', 'INDPRO · 月', indpro, {
        unit: '指数', digits: 2, upSignal: 'bull', downSignal: 'bear',
        up: '全球增长代理回升 → 原油需求预期改善，利多原油', down: '全球增长代理回落 → 原油需求预期转弱，利空原油',
      }),
    ] },
    { key: 'oil-inventory', title: '库存', tag: 'EIA · 周度', metrics: [stockMetric, sprMetric] },
    { key: 'oil-curve', title: '价差与结构', tag: '价差 · 期限', metrics: [spreadMetric, termMetric] },
    { key: 'oil-macro', title: '宏观金融条件', tag: '美元 · 实际利率', metrics: [macro.metrics.dxy, macro.metrics.realRate, macro.metrics.vix] },
    buildQuantCard(st, date, 'oil', []),
    buildRiskCard(st, date, 'oil'),
  ]
  const supplyLast = production.at(-1)
  const utilLast = util.at(-1)
  const refineryLast = refinery.at(-1)
  const gasolineLast = gasoline.at(-1)
  const jetLast = jet.at(-1)
  const indproPrev = valueBack(indpro, 1)
  const indproChange = indproLast && indproPrev && indproPrev.value ? (indproLast.value / indproPrev.value - 1) * 100 : null
  const branches: FrameworkBranch[] = [
    { title: '供给', items: [
      { text: '美国原油产量', value: supplyLast ? `${fmtInt(supplyLast.value)} 千桶/日（${mmdd(supplyLast.date)}）` : '—' },
      { text: 'OPEC 原油产量（12 国）', value: opecLast ? `${fmtInt(opecLast.value)} 千桶/日（${opecLast.date.slice(0, 7)}）` : '—' },
      { text: 'OPEC 剩余产能', value: spareLast ? `${spareLast.value.toFixed(2)} 百万桶/日（${spareLast.date.slice(0, 7)}，STEO）` : '—' },
    ] },
    { title: '需求', items: [
      { text: '炼厂产能利用率', value: utilLast ? `${utilLast.value.toFixed(1)}%（${mmdd(utilLast.date)}）` : '—' },
      { text: '炼厂原油净投入', value: refineryLast ? `${fmtInt(refineryLast.value)} 千桶/日` : '—' },
      { text: '汽油产品供应', value: gasolineLast ? `${fmtInt(gasolineLast.value)} 千桶/日` : '—' },
      { text: '航煤产品供应', value: jetLast ? `${fmtInt(jetLast.value)} 千桶/日` : '—' },
      { text: '美国工业产出（全球增长代理）', value: indproLast ? `${indproLast.value.toFixed(2)}（${indproLast.date.slice(0, 7)}${indproChange == null ? '' : `，月 ${fmtSigned(indproChange, 1)}`}）` : '—' },
    ] },
    { title: '库存', items: [
      { text: 'EIA 商业原油库存', value: stocks.at(-1) ? `${fmtInt(stocks.at(-1)!.value)} 千桶（${mmdd(stocks.at(-1)!.date)}）` : '—' },
      { text: '战略石油储备', value: spr.at(-1) ? `${fmtInt(spr.at(-1)!.value)} 千桶` : '—' },
    ] },
    { title: '价差与结构', items: [
      { text: 'Brent−WTI 价差', value: spread.value == null ? '—' : `${spread.value.toFixed(2)} 美元/桶（5年 ${fmt(spread.pct5y, 1, '%')} 分位）` },
      { text: '期限结构', value: usedCurve ? `${usedCurve.slope >= 0 ? '远月升水' : '远月贴水'} ${Math.abs(usedCurve.slope).toFixed(1)}%（${curveNames[0].split('.')[0]}→${curveNames[1].split('.')[0]}）` : '—' },
    ] },
    { title: '宏观与量化', items: [
      { text: '美元指数', value: fmt(raw.dxyValue, 2) },
      { text: '实际利率', value: fmt(raw.realRatePct, 2, '%') },
      { text: '5 年价格分位（估值）', value: fmt(st.pct5y, 1, '%') },
      { text: '20 日年化波动', value: fmt(st.vol20, 1, '%') },
    ] },
  ]
  const priceLine = `${ownLabel} ${fmt(st.last?.value, 2)}，5 年 ${fmt(st.pct5y, 1, '%')} 分位，20 日 ${fmtSigned(st.chg20, 1)}，60 日 ${fmtSigned(st.chg60, 1)}`
  return {
    family: 'oil', title: '原油分析框架',
    root: { name: '原油', note: `${ownLabel} · ${fmt(st.last?.value, 2)} · ${date || '—'}` },
    branches, cards, summary: summarize(cards, `截至 ${date || '最新观察日'}`, priceLine),
    sourceNote: '方法出处：华泰期货附件 1 p.12 / p.29（5 年日度价格分位）、p.27（商业原油库存与浮仓跟踪）、p.31（六步框架）。数据：PBCIO 本地序列、FRED（含 INDPRO）、EIA API v2（库存 / 产量 / 炼厂开工 / 成品油供应 / OPEC 产量与剩余产能）、Yahoo（NYMEX 原油期货）、Tushare（上海原油期货，代理回退）；逐项带截至日，缺失显示「—」。利多/利空为规则机械映射，不构成投资建议。',
  }
}

export function buildFramework(symbol: string, data: DataMap): FrameworkModel {
  const family = frameworkFamily(symbol)
  if (family === 'gold') return goldModel(symbol, data)
  if (family === 'silver') return silverModel(symbol, data)
  return oilModel(symbol, data)
}

export function signalLabel(signal?: Signal): string {
  return signal === 'bull' ? '利多' : signal === 'bear' ? '利空' : signal === 'neutral' ? '中性' : ''
}

function signalClass(signal?: Signal): string {
  return signal === 'bull' ? ' is-bull' : signal === 'bear' ? ' is-bear' : ' is-neutral'
}

function metricToneClass(tone?: Tone): string {
  return tone === 'up' ? ' is-up' : tone === 'down' ? ' is-down' : ''
}

function MetricRow({ metric }: { metric: FrameworkMetric }) {
  return <div className="pb-fw-item">
    <div className="pb-fw-row">
      <span className="pb-fw-nm">{metric.label}{metric.sub && <small>{metric.sub}</small>}</span>
      <span className={`pb-fw-sig${signalClass(metric.signal)}`}>{signalLabel(metric.signal)}</span>
      <b className={`pb-fw-val${metricToneClass(metric.tone)}`}>{metric.value}</b>
      <span className="pb-fw-detail">{metric.detail}</span>
    </div>
    {metric.meaning && <p className="pb-fw-why">{metric.meaning}</p>}
  </div>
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
            {branch.items.map(item => <li key={item.text}>
              <span>{item.text}</span>
              <em>{item.value}</em>
            </li>)}
          </ul>
        </div>)}
      </div>
    </div>

    <div className="pb-fw-cards">
      {model.cards.map((card, cardIndex) => <article key={card.key} className="pb-fw-card">
        <div className="pb-fw-ch">
          <span className="pb-fw-no">{String(cardIndex + 1).padStart(2, '0')}</span>
          <h3>{card.title}</h3>
          <span className="pb-fw-tag">{card.tag}</span>
        </div>
        {card.meter && <div className="pb-fw-meter">
          <div className="pb-fw-ml">
            <span>{card.meter.label}</span>
            <span className="pb-fw-ml-right">
              <span className={`pb-fw-sig${signalClass(card.meter.signal)}`}>{signalLabel(card.meter.signal)}</span>
              <b>{card.meter.value.toFixed(1)}%</b>
            </span>
          </div>
          <div className="pb-fw-bar"><i style={{ width: `${Math.max(0, Math.min(100, card.meter.value))}%` }} /></div>
          {card.meter.detail && <small>{card.meter.detail}</small>}
          {card.meter.meaning && <p className="pb-fw-why">{card.meter.meaning}</p>}
        </div>}
        <div className="pb-fw-rows">
          {card.metrics.map(metric => <MetricRow key={metric.label} metric={metric} />)}
        </div>
      </article>)}
    </div>

    <div className="pb-fw-summary">
      <span className="pb-fw-eyebrow">策略提炼 · 边际变化汇总</span>
      <p>{model.summary}</p>
      <p className="pb-fw-disc">利多/利空按各项指标与资产的历史关系做规则化机械映射，只复述边际变化，不构成投资建议。</p>
    </div>

    <details className="pb-fw-source">
      <summary>框架口径与出处</summary>
      <p>{model.sourceNote}</p>
    </details>
  </section>
}
