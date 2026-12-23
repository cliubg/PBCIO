import type { CompassCompare, CompassCompareRow, Quad } from './api'

export const QUAD_LABELS: Record<Quad, string> = {
  M1: '高胜率高赔率',
  M2: '高胜率低赔率',
  M3: '低胜率高赔率',
  M4: '低胜率低赔率',
}

export const QUAD_COLORS: Record<Quad, string> = {
  M1: '#9e2f2a',
  M2: '#1f3c6b',
  M3: '#a38433',
  M4: '#6b7078',
}

export const DIMENSIONS = ['动量', '基本面', '流动性', '反转', '便宜'] as const
export type Dimension = (typeof DIMENSIONS)[number]

/** 默认展示顺序只用于让默认两期图表保持稳定；其它日期按比较接口返回顺序补充。 */
const CHART_ORDER = ['中债综合', '核心美债', '标普500', '黄金', '中证红利', '中证转债', '沪深300', '中证500', '中证1000', '恒生指数', '纳斯达克']

export interface InsightHighlight {
  name: string
  displayName: string
  quadFrom: Quad
  quadTo: Quad
  text: string
}

export interface WorkbenchInsight {
  title: string
  summary: string
  changedCount: number
  unchangedNames: string[]
  highlights: InsightHighlight[]
  fromTop: string[]
  toTop: string[]
}

export interface DriverRow {
  name: string
  displayName: string
  text: string
}

export interface Suggestion {
  label: string
  prompt: string
}

function displayName(row: CompassCompareRow): string {
  return row.display_name || (row.name === '核心美债' ? '美债' : row.name)
}

function totalChange(row: CompassCompareRow): number {
  return Math.abs(row.win_change ?? 0) + Math.abs(row.odds_change ?? 0)
}

function namesOf(rows: CompassCompareRow[], quad: Quad): string[] {
  return rows.filter(row => row.to.quad === quad).map(displayName)
}

export function buildInsight(compare: CompassCompare): WorkbenchInsight {
  const rows = compare.assets
  const changed = rows.filter(row => row.quad_changed)
  const unchanged = rows.filter(row => !row.quad_changed).map(displayName)
  const fromGroup = rows.filter(row => row.from.quad === 'M1').map(displayName)
  const toGroup = namesOf(rows, 'M1')
  const title = fromGroup.join('|') === toGroup.join('|')
    ? `高胜率高赔率组维持 ${toGroup.join('、') || '空'}`
    : `高胜率高赔率组从 ${fromGroup.join('、') || '空'} 切换到 ${toGroup.join('、') || '空'}`
  const summary = `${compare.from_date} 高胜率高赔率组为 ${fromGroup.join('、') || '空'}；${compare.to_date} 变为 ${toGroup.join('、') || '空'}。${changed.length} 类资产分组发生变化，${unchanged.join('、') || '全部资产'}维持不变。`
  const m1Changed = changed.filter(row => row.from.quad === 'M1' || row.to.quad === 'M1')
  const pool = m1Changed.length ? m1Changed : changed
  const highlights = [...pool]
    .sort((a, b) => totalChange(a) - totalChange(b))
    .slice(0, 4)
    .map(row => ({
      name: row.name,
      displayName: displayName(row),
      quadFrom: row.from.quad,
      quadTo: row.to.quad,
      text: `${row.from.quad_name || QUAD_LABELS[row.from.quad]}变为${row.to.quad_name || QUAD_LABELS[row.to.quad]}`,
    }))
  return { title, summary, changedCount: changed.length, unchangedNames: unchanged, highlights, fromTop: fromGroup, toTop: toGroup }
}

function dimensionChanges(row: CompassCompareRow): Array<{ dim: Dimension; from: number; to: number; diff: number }> {
  return DIMENSIONS.map(dim => {
    const before = Number(row.from[dim] ?? 0)
    const after = Number(row.to[dim] ?? 0)
    return { dim, from: before, to: after, diff: after - before }
  })
}

export function buildDrivers(compare: CompassCompare, limit = 3): DriverRow[] {
  const byName = new Map(compare.assets.map(row => [row.name, row]))
  const insight = buildInsight(compare)
  const picked = insight.highlights.slice(0, limit)
  return picked.map(item => {
    const row = byName.get(item.name)
    if (!row) return { name: item.name, displayName: item.displayName, text: '两期五维得分变化不足 0.05' }
    const parts = dimensionChanges(row)
      .filter(item => Math.abs(item.diff) >= 0.05)
      .slice(0, 3)
      .map(item => `${item.dim} ${item.from.toFixed(2)} ${item.diff >= 0 ? '升至' : '降至'} ${item.to.toFixed(2)}`)
    return {
      name: row.name,
      displayName: displayName(row),
      text: parts.join('；') || '两期五维得分变化不足 0.05',
    }
  })
}

export function chartRows(compare: CompassCompare): CompassCompareRow[] {
  const changed = compare.assets.filter(row => row.quad_changed)
  const byName = new Map(changed.map(row => [row.name, row]))
  const ordered = CHART_ORDER.map(name => byName.get(name)).filter((row): row is CompassCompareRow => Boolean(row))
  const rest = changed.filter(row => !CHART_ORDER.includes(row.name))
  return [...ordered, ...rest]
}

export function buildSuggestions(compare: CompassCompare, insight = buildInsight(compare)): Suggestion[] {
  const first = insight.highlights[0]
  const second = insight.highlights[1]
  const byName = new Map(compare.assets.map(row => [row.name, row]))
  const firstRow = first ? byName.get(first.name) : undefined
  const secondRow = second ? byName.get(second.name) : undefined
  const firstVerb = firstRow
    ? firstRow.to.quad === 'M1' && firstRow.from.quad !== 'M1' ? '为什么升级'
      : firstRow.from.quad === 'M1' && firstRow.to.quad !== 'M1' ? '为什么降级' : '为什么变化'
    : '为什么变化'
  let secondLabel = second ? `${second.displayName}为什么变化` : '主要驱动是什么'
  if (secondRow) {
    const top = dimensionChanges(secondRow).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0]
    if (top && Math.abs(top.diff) >= 0.05) {
      secondLabel = `${second.displayName}${top.dim}为什么${top.diff > 0 ? '上升' : '下降'}`
    }
  }
  return [
    { label: first ? `${first.displayName}${firstVerb}` : '哪些资产变化最大', prompt: `请解释 ${compare.from_date} 到 ${compare.to_date}，${first ? first.displayName : '变化最大的资产'}的分组和主要驱动变化。` },
    { label: secondLabel, prompt: `请解释 ${compare.from_date} 到 ${compare.to_date}，${second ? second.displayName : '主要驱动'}为什么发生变化。` },
    { label: '和上一期比哪些没变', prompt: `对比 ${compare.from_date} 和 ${compare.to_date}，哪些资产分组没有变化？` },
  ]
}

/** 默认区间：截止日默认取最新或指定日期，起始日默认取截止日上一年的最后一个快照。 */
export function defaultRange(dates: string[], preferredTo?: string, preferredFrom?: string): { from: string; to: string } {
  if (!dates.length) return { from: '', to: '' }
  const sorted = [...dates].sort()
  const to = preferredTo && sorted.includes(preferredTo) ? preferredTo : sorted[sorted.length - 1]
  if (preferredFrom && sorted.includes(preferredFrom)) return { from: preferredFrom, to }
  const year = Number(to.slice(0, 4))
  const previousYear = sorted.filter(item => item.startsWith(`${year - 1}-`))
  let from = previousYear.length ? previousYear[previousYear.length - 1] : ''
  if (!from) {
    const index = sorted.indexOf(to)
    from = index > 0 ? sorted[index - 1] : to
  }
  if (from === to) {
    const index = sorted.indexOf(to)
    from = index > 0 ? sorted[index - 1] : to
  }
  return { from, to }
}

export function statusLabel(status?: string): string {
  if (status === 'saved') return '已保存'
  if (status === 'done' || status === 'completed') return '已完成'
  if (status === 'error' || status === 'failed') return '失败'
  return '进行中'
}
