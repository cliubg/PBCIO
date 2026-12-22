import { useMemo, useState } from 'react'
import compassData from './compassData.json'
import { useSelection } from './ui'
import { MarketPerformance, type MarketOverviewData } from './OverviewMarket'

interface ScoreRow {
  动量: number; 基本面: number; 流动性: number; 反转: number; 便宜: number; 胜率: number; 赔率: number; quad: string | null
}
interface Snapshot { date: string; scores: Record<string, ScoreRow>; cuts: { high_win: string[]; high_odds: string[]; win_cut: number; odds_cut: number } }
interface CompassData {
  generated_at: string; cutoff: string
  assets: { name: string; family: string; code: string }[]
  snapshots: Snapshot[]
  backtest: { strategy_monthly: Record<string, Record<string, number>>; transition: Record<string, Record<string, Record<string, number>>>;
    quadrant_returns: Record<string, Record<string, { n: number; mean: number; median: number }>>; sample: string; note: string }
  temperature: { date: string; quads: Record<string, string | null> }[]
}
const DATA = compassData as unknown as CompassData
const DIMS: (keyof ScoreRow)[] = ['动量', '基本面', '流动性', '反转', '便宜']
const QUAD_NAME: Record<string, string> = { M1: '高胜率高赔率', M2: '高胜率低赔率', M3: '低胜率高赔率', M4: '低胜率低赔率' }
const QUAD_ACTION: Record<string, string> = { M1: '重点持有、超配', M2: '趋势跟随、持有', M3: '左侧布局、建仓', M4: '风险规避、减仓' }
const QUAD_COLOR: Record<string, string> = { M1: '#9e2f2a', M2: '#1f3c6b', M3: '#a38433', M4: '#6b7078' }
const QUAD_ORDER: Record<string, number> = { M1: 0, M2: 1, M3: 2, M4: 3 }
/** 四组卡片按左图方位排布：上排为高胜率（左低赔率、右高赔率），下排为低胜率（左低赔率、右高赔率）。 */
const GRID_ORDER = ['M2', 'M1', 'M4', 'M3']
const displayName = (name: string) => name === '核心美债' ? '美债' : name
const fmt2 = (v: number | null | undefined) => v == null ? '—' : v.toFixed(2)
const FAMILY_COLOR: Record<string, string> = { stock: '#9E2F2A', bond: '#1F3C6B', convertible: '#5B4B8A', commodity: '#A38433' }
const FAMILY_NAME: Record<string, string> = { stock: '股票', bond: '债券', convertible: '类债（转债）', commodity: '商品（黄金）' }
const ASSET_NOTE: Record<string, string> = {
  中债综合: '报告口径为中债综合财富指数，本页以中证全债指数 H11001.CSI 代理。',
  核心美债: '核心美债指 iShares Core U.S. Aggregate Bond ETF（AGG），覆盖美国国债、机构抵押贷款支持证券与投资级公司债。报告采用核心美债综指 AGG.P，本页以 AGG.US 代理。',
  纳斯达克: '报告口径为纳斯达克综合指数 IXIC.GI；本页估值使用 Wind 指数每日 PB_LF 与股息率。',
  黄金: '伦敦金现货（FXCM 报价，美元计价）；报告未对其做人民币换算。',
  中证转债: '中证转债指数；估值腿为可转债到期收益率中位数，由 Tushare 现金流自算。',
  恒生指数: '恒生指数，按港元兑人民币中间价换算为人民币。',
  标普500: '标普 500 指数，按美元兑人民币中间价换算为人民币。',
  '沪深300': '沪深 300 指数，人民币计价。',
}

function Scatter({ snapshot }: { snapshot: Snapshot }) {
  const W = 680, H = 540, L = 68, R = 660, T = 30, B = 452
  const midX = (L + R) / 2, midY = (T + B) / 2
  const values = DATA.assets.map(asset => ({ asset, score: snapshot.scores[asset.name] })).filter(x => x.score && x.score.quad)
  const winCut = snapshot.cuts.win_cut
  const oddsCut = snapshot.cuts.odds_cut
  const maxWin = Math.max(...values.map(v => v.score.胜率))
  const maxOdds = Math.max(...values.map(v => v.score.赔率))
  const yMax = Math.max(0.55, Math.ceil(maxWin * 20) / 20)
  const xMax = Math.max(0.8, Math.ceil(maxOdds * 20) / 20)
  const [hover, setHover] = useState<string | null>(null)
  const hovered = hover ? values.find(item => item.asset.name === hover) : null
  const X = (o: number) => o <= oddsCut ? L + (Math.max(0, o) / oddsCut) * (midX - L) : midX + ((Math.min(xMax, o) - oddsCut) / (xMax - oddsCut)) * (R - midX)
  const Y = (w: number) => w <= winCut ? B - (Math.max(0, w) / winCut) * (B - midY) : T + ((yMax - Math.min(yMax, w)) / (yMax - winCut)) * (midY - T)
  const xTicks = [0, oddsCut / 2, oddsCut, (oddsCut + xMax) / 2, xMax]
  const yTicks = [0, winCut / 2, winCut, (winCut + yMax) / 2, yMax]
  interface Box { x1: number; y1: number; x2: number; y2: number }
  const hit = (a: Box, b: Box) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2)
  const labels = (() => {
    const reserved: Box[] = [
      { x1: L + 2, y1: T + 2, x2: L + 190, y2: T + 52 },
      { x1: R - 195, y1: T + 2, x2: R - 2, y2: T + 52 },
      { x1: R - 195, y1: B - 54, x2: R - 2, y2: B - 2 },
      { x1: L + 2, y1: B - 54, x2: L + 190, y2: B - 2 },
      { x1: midX + 2, y1: T + 2, x2: midX + 110, y2: T + 24 },
      { x1: R - 110, y1: midY - 26, x2: R - 2, y2: midY - 2 },
    ]
    const placed: Box[] = []
    const out: Record<string, { x: number; y: number; anchor: string }> = {}
    const cands: [number, number, string][] = [
      [12, -9, 'start'], [12, 18, 'start'], [-12, -9, 'end'], [-12, 18, 'end'],
      [0, -20, 'middle'], [0, 24, 'middle'], [12, 40, 'start'], [-12, 40, 'end'],
      [0, -40, 'middle'], [0, 44, 'middle'], [12, -34, 'start'], [-12, -34, 'end'],
      [0, 62, 'middle'], [0, -60, 'middle'], [26, 4, 'start'], [-26, 4, 'end'], [0, 80, 'middle'],
    ]
    const fontW = (name: string) => [...name].reduce((sum, ch) => sum + (/[一-鿿]/.test(ch) ? 12 : 7), 0) + 4
    const sorted = [...values].sort((a, b) => a.score.赔率 - b.score.赔率)
    for (const { asset, score } of sorted) {
      const label = displayName(asset.name)
      const cx = X(score.赔率); const cy = Y(score.胜率)
      const w = fontW(label)
      const pointBoxes: Box[] = values.map(v => { const px = X(v.score.赔率); const py = Y(v.score.胜率); return { x1: px - 12, y1: py - 12, x2: px + 12, y2: py + 12 } })
      let best: { cand: [number, number, string]; box: Box } | null = null
      let bestBad = 1e9
      for (const cand of cands) {
        const [dx, dy, anc] = cand
        const lx = anc === 'start' ? cx + dx : anc === 'end' ? cx + dx - w : cx + dx - w / 2
        const box: Box = { x1: lx - 4, y1: cy + dy - 13, x2: lx + w + 4, y2: cy + dy + 5 }
        let bad = 0
        if (box.x1 < L + 2 || box.x2 > R - 2 || box.y1 < T + 2 || box.y2 > B - 2) bad += 100
        for (const r of reserved) if (hit(box, r)) bad += 2
        for (const p of placed) if (hit(box, p)) bad += 2
        for (const p of pointBoxes) if (hit(box, p)) bad += 4
        if (bad < bestBad) { bestBad = bad; best = { cand, box } }
        if (bad === 0) break
      }
      const chosen = best!.cand
      placed.push(best!.box)
      out[asset.name] = { x: cx + chosen[0], y: cy + chosen[1], anchor: chosen[2] }
    }
    return out
  })()
  return <div className="pb-cp-scatter-wrap">
    <svg viewBox={`0 0 ${W} ${H}`} className="pb-cp-scatter" role="img" aria-label="胜率与赔率分布散点图">
      <rect x={L} y={T} width={midX - L} height={midY - T} fill="rgba(31,60,107,.05)" />
      <rect x={midX} y={T} width={R - midX} height={midY - T} fill="rgba(158,47,42,.06)" />
      <rect x={midX} y={midY} width={R - midX} height={B - midY} fill="rgba(163,132,51,.08)" />
      <rect x={L} y={midY} width={midX - L} height={B - midY} fill="rgba(120,126,135,.06)" />
      {xTicks.map((t, i) => <g key={`x${i}`}>
        <line x1={X(t)} y1={T} x2={X(t)} y2={B} stroke={i === 2 ? '#a38433' : '#e7dfd0'} strokeWidth={i === 2 ? 1.7 : 1} strokeDasharray={i === 2 ? '6 4' : undefined} />
        <text x={X(t)} y={B + 22} textAnchor="middle" className="pb-cp-tick">{t.toFixed(2)}</text>
      </g>)}
      {yTicks.map((t, i) => <g key={`y${i}`}>
        <line x1={L} y1={Y(t)} x2={R} y2={Y(t)} stroke={i === 2 ? '#a38433' : '#e7dfd0'} strokeWidth={i === 2 ? 1.7 : 1} strokeDasharray={i === 2 ? '6 4' : undefined} />
        <text x={L - 10} y={Y(t) + 4.5} textAnchor="end" className="pb-cp-tick">{t.toFixed(2)}</text>
      </g>)}
      <text x={L + 10} y={T + 24} className="pb-cp-qty" fill="#1f3c6b">高胜率、低赔率</text><text x={L + 10} y={T + 42} className="pb-cp-qsub">趋势跟随、持有</text>
      <text x={R - 10} y={T + 24} textAnchor="end" className="pb-cp-qty" fill="#9e2f2a">高胜率、高赔率</text><text x={R - 10} y={T + 42} textAnchor="end" className="pb-cp-qsub">重点持有、超配</text>
      <text x={R - 10} y={B - 22} textAnchor="end" className="pb-cp-qty" fill="#8a6a1e">低胜率、高赔率</text><text x={R - 10} y={B - 5} textAnchor="end" className="pb-cp-qsub">左侧布局、建仓</text>
      <text x={L + 10} y={B - 22} className="pb-cp-qty" fill="#6b7078">低胜率、低赔率</text><text x={L + 10} y={B - 5} className="pb-cp-qsub">风险规避、减仓</text>
      <text x={(L + R) / 2} y={H - 30} textAnchor="middle" className="pb-cp-axis">赔率得分（中位数居中）</text>
      <text x={20} y={(T + B) / 2} transform={`rotate(-90 20 ${(T + B) / 2})`} textAnchor="middle" className="pb-cp-axis">胜率得分（中位数居中）</text>
      <text x={midX + 6} y={T + 16} className="pb-cp-cut">赔率中位 {oddsCut.toFixed(2)}</text>
      <text x={R - 6} y={midY - 6} textAnchor="end" className="pb-cp-cut">胜率中位 {winCut.toFixed(2)}</text>
      {values.map(({ asset, score }) => {
        const cx = X(score.赔率); const cy = Y(score.胜率)
        const lab = labels[asset.name] || { x: cx + 12, y: cy - 9, anchor: 'start' }
        const name = displayName(asset.name)
        return <g key={asset.name} className="pb-cp-pt" onMouseEnter={() => setHover(asset.name)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(asset.name)} onBlur={() => setHover(null)}>
          <circle cx={cx} cy={cy} r={hover === asset.name ? 11 : 9} fill={FAMILY_COLOR[asset.family] || '#5b6170'} fillOpacity=".92" stroke="#fff" strokeWidth="1.8" />
          <circle cx={cx} cy={cy} r="15" fill="transparent" />
          <text x={lab.x} y={lab.y} textAnchor={lab.anchor as 'start' | 'middle' | 'end'} className="pb-cp-label">{name}</text>
        </g>
      })}
    </svg>
    {hovered && (() => {
      const s = hovered.score
      const cx = X(s.赔率); const cy = Y(s.胜率)
      const leftSide = cx > W * 0.58
      return <div className={`pb-cp-tip${leftSide ? ' is-left' : ''}`} role="tooltip" style={{ left: `${(cx / W) * 100}%`, top: `${(cy / H) * 100}%` }}>
        <div className="pb-cp-tip-h">
          <b>{displayName(hovered.asset.name)}</b>
          <span className={`pb-cp-qtag q-${s.quad || 'x'}`}>{s.quad ? QUAD_NAME[s.quad] : ''} {s.quad ? QUAD_ACTION[s.quad] : ''}</span>
        </div>
        <div className="pb-cp-tip-code">{hovered.asset.code}；{FAMILY_NAME[hovered.asset.family] || hovered.asset.family}{hovered.asset.name !== displayName(hovered.asset.name) ? '；核心美债（AGG 代理）' : ''}</div>
        <div className="pb-cp-tip-main"><span>胜率 <b>{s.胜率.toFixed(2)}</b></span><span>赔率 <b>{s.赔率.toFixed(2)}</b></span></div>
        <div className="pb-cp-tip-grid">{DIMS.map(dim => <span key={dim}>{dim} <b>{((s[dim] as number) ?? 0).toFixed(2)}</b></span>)}</div>
        <p className="pb-cp-tip-note">数据截至 {snapshot.date}。</p>
        {ASSET_NOTE[hovered.asset.name] && <p className="pb-cp-tip-note">{ASSET_NOTE[hovered.asset.name]}</p>}
      </div>
    })()}
  </div>
}

function MigrationTable({ snapshot, previous }: { snapshot: Snapshot; previous?: Snapshot }) {
  const rows = DATA.assets.map(asset => {
    const now = snapshot.scores[asset.name]?.quad || '—'
    const before = previous?.scores[asset.name]?.quad || '—'
    const change = before === '—' ? '' : now === before ? '维持不变' : '发生变化'
    return { name: asset.name, before, now, change }
  }).sort((a, b) => (QUAD_ORDER[a.now] ?? 9) - (QUAD_ORDER[b.now] ?? 9))
  return <table className="pb-cp-mig">
    <thead><tr><th>资产</th><th>上期</th><th>本期</th><th>变化</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.name}>
      <td>{displayName(row.name)}</td>
      <td>{row.before === '—' ? '—' : QUAD_NAME[row.before]}</td><td>{row.now === '—' ? '—' : QUAD_NAME[row.now]}</td>
      <td className={row.change === '发生变化' ? 'is-changed' : ''}>{row.change || '—'}</td>
    </tr>)}</tbody>
  </table>
}

function ScoreTable({ snapshot }: { snapshot: Snapshot }) {
  const rows = DATA.assets.map(asset => ({ name: asset.name, family: asset.family, score: snapshot.scores[asset.name] }))
    .sort((a, b) => (QUAD_ORDER[a.score.quad || 'M9'] ?? 9) - (QUAD_ORDER[b.score.quad || 'M9'] ?? 9) || b.score.胜率 - a.score.胜率)
  const dimCell = (value: number) => (
    <td className="pb-cp-dimcell" style={{ background: `rgba(31,60,107,${(0.04 + value * 0.26).toFixed(2)})` }}>
      <span>{fmt2(value)}</span>
      <span className="pb-cp-mini"><i style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} /></span>
    </td>
  )
  return <table className="pb-cp-table pb-cp-scorevis">
    <thead>
      <tr>
        <th rowSpan={2}>资产</th><th rowSpan={2}>分组</th>
        <th colSpan={4} className="pb-cp-grp">胜率</th>
        <th colSpan={3} className="pb-cp-grp">赔率</th>
      </tr>
      <tr>
        <th className="num">综合</th><th className="num">动量</th><th className="num">基本面</th><th className="num">流动性</th>
        <th className="num">综合</th><th className="num">反转</th><th className="num">便宜</th>
      </tr>
    </thead>
    <tbody>{rows.map(row => {
      const q = row.score.quad || ''
      const col = QUAD_COLOR[q] || '#6b7078'
      return <tr key={row.name} style={{ boxShadow: `inset 3px 0 0 ${col}` }}>
        <td className="pb-cp-aname"><i style={{ background: col }} />{displayName(row.name)}</td>
        <td><span className="pb-cp-qpill" style={{ borderColor: col, color: col, background: `${col}14` }}>{QUAD_NAME[q] || '—'}</span></td>
        <td className="num pb-cp-composite"><div className="pb-cp-cv"><b>{fmt2(row.score.胜率)}</b><span><i style={{ width: `${Math.min(100, row.score.胜率 / 0.5 * 100)}%`, background: col }} /></span></div></td>
        {dimCell(row.score.动量)}{dimCell(row.score.基本面)}{dimCell(row.score.流动性)}
        <td className="num pb-cp-composite"><div className="pb-cp-cv"><b>{fmt2(row.score.赔率)}</b><span><i style={{ width: `${Math.min(100, row.score.赔率 / 0.8 * 100)}%`, background: col }} /></span></div></td>
        {dimCell(row.score.反转)}{dimCell(row.score.便宜)}
      </tr>
    })}</tbody>
  </table>
}

function HistorySection({ snapshots }: { snapshots: Snapshot[] }) {
  const [gap, setGap] = useState('1')
  const strategy = DATA.backtest.strategy_monthly
  const strategyLabels: Record<string, string> = { low_60d: '低风险组合，60 天调仓', low_120d: '低风险组合，120 天调仓', mid_60d: '中低风险组合，60 天调仓', mid_120d: '中低风险组合，120 天调仓' }
  const qs = ['M1', 'M2', 'M3', 'M4']
  const gradMax = Object.fromEntries(['60', '120', '240'].map(h => [h, Math.max(...qs.map(q => DATA.backtest.quadrant_returns[h]?.[q]?.mean ?? 0), 1)]))
  const transition = DATA.backtest.transition[gap] || {}
  const aShare = ['沪深300', '中证500', '中证1000', '中证红利']
  const temperature = DATA.temperature || []
  return <section className="pb-cp-panel pb-cp-hist" aria-label="历史与回测">
    <div className="pb-cp-ph"><h3>历史与回测</h3><span>样本 {DATA.backtest.sample}，共 {snapshots.length} 期</span></div>
    <div className="pb-cp-rulesbar">
      <div><b>规则一</b>　每次调仓时，高胜率高赔率组每个资产的仓位加 3 个百分点，低胜率低赔率组每个资产的仓位减 3 个百分点。</div>
      <div><b>规则二</b>　每次调仓时，高胜率高赔率组内按得分排序，前一半资产加 4 个百分点，后一半资产加 2 个百分点；低胜率低赔率组反过来减。</div>
    </div>
    <div className="pb-cp-hgrid2">
      <div className="pb-cp-hcard">
        <h4>策略调仓回测</h4>
        <table className="pb-cp-table pb-cp-histtable">
          <thead><tr><th>组合与调仓周期</th><th className="num">不调仓年化</th><th className="num">规则一调仓后年化</th><th className="num">规则二调仓后年化</th></tr></thead>
          <tbody>{Object.entries(strategy).map(([key, row]) => <tr key={key}>
            <td>{strategyLabels[key] || key}</td>
            <td className="num">{row.base_ann.toFixed(2)}%</td>
            <td className="num"><b>{row.simple_ann.toFixed(2)}%</b><small>多赚 {row.excess_simple >= 0 ? '+' : ''}{row.excess_simple.toFixed(2)} 个百分点</small></td>
            <td className="num"><b>{row.group_ann.toFixed(2)}%</b><small>多赚 {row.excess_group >= 0 ? '+' : ''}{row.excess_group.toFixed(2)} 个百分点</small></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="pb-cp-hcard">
        <h4>分组收益梯度</h4>
        <table className="pb-cp-table pb-cp-histtable">
          <thead><tr><th>分组</th><th className="num">未来 60 天</th><th className="num">未来 120 天</th><th className="num">未来 240 天</th></tr></thead>
          <tbody>{qs.map(q => <tr key={q}>
            <td><i className="pb-cp-qdot" style={{ background: QUAD_COLOR[q] }} />{QUAD_NAME[q]}</td>
            {['60', '120', '240'].map(h => {
              const row = DATA.backtest.quadrant_returns[h]?.[q]
              return <td key={h} className="num">{row ? <><b>{row.mean.toFixed(1)}%</b><span className="pb-cp-gbar"><i style={{ width: `${Math.max(4, Math.min(100, row.mean / gradMax[h] * 100))}%`, background: QUAD_COLOR[q] }} /></span></> : '—'}</td>
            })}
          </tr>)}</tbody>
        </table>
      </div>
    </div>
    <div className="pb-cp-hgrid2" style={{ marginTop: 12 }}>
      <div className="pb-cp-hcard">
        <h4>分组迁移矩阵</h4>
        <div className="pb-cp-migbtns" role="group" aria-label="迁移窗口">
          {['1', '3', '6', '12'].map(g => <button key={g} type="button" className={gap === g ? 'is-on' : ''} onClick={() => setGap(g)}>{g} 个月</button>)}
        </div>
        <table className="pb-cp-table pb-cp-heat">
          <thead><tr><th>期初至期末</th>{qs.map(q => <th key={q} className="num">{QUAD_NAME[q]}</th>)}</tr></thead>
          <tbody>{qs.map(q0 => <tr key={q0}><td>{QUAD_NAME[q0]}</td>
            {qs.map(q1 => {
              const v = transition[q0]?.[q1]
              return <td key={q1} className="num" style={{ background: v == null ? undefined : `rgba(31,60,107,${(0.06 + v * 0.5).toFixed(2)})` }}>{v == null ? '—' : (v * 100).toFixed(1)}</td>
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="pb-cp-hcard">
        <h4>A 股市场温度时间带</h4>
        <div className="pb-cp-ribbon-rows">
          {aShare.map(name => <div className="pb-cp-rrow" key={name}>
            <b>{displayName(name)}</b>
            <div className="pb-cp-ribbon" aria-label={`${name} 历史分组`}>
              {temperature.map(item => {
                const q = item.quads[name]
                return <i key={item.date} className={`q-${q || 'x'}`} title={`${item.date} ${name} ${q ? QUAD_NAME[q] : '无数据'}`} />
              })}
            </div>
          </div>)}
        </div>
        <div className="pb-cp-rlegend">{qs.map(q => <span key={q}><i className={`q-${q}`} />{QUAD_NAME[q]}</span>)}</div>
      </div>
    </div>
  </section>
}

export function AssetCompass({ market }: { market?: MarketOverviewData }) {
  const { params, update } = useSelection()
  const snapshots = DATA.snapshots
  const datesDesc = [...snapshots].reverse().map(s => s.date)
  const requested = params.get('snap')
  const date = requested && snapshots.some(s => s.date === requested) ? requested : snapshots[snapshots.length - 1].date
  const index = snapshots.findIndex(s => s.date === date)
  const snapshot = snapshots[index]
  const latest = snapshots[snapshots.length - 1]
  const previous = index > 0 ? snapshots[index - 1] : undefined
  const byQuad = useMemo(() => {
    const out: Record<string, string[]> = { M1: [], M2: [], M3: [], M4: [] }
    for (const asset of DATA.assets) {
      const q = snapshot.scores[asset.name]?.quad
      if (q && out[q]) out[q].push(asset.name)
    }
    return out
  }, [snapshot])
  const aShare = ['沪深300', '中证500', '中证1000', '中证红利']
  return <section aria-label="资产罗盘" className="pb-cp">
    <div className="pb-cp-panel">
      <div className="pb-cp-s3head">
        <h3>资产配置胜率赔率四象限</h3>
        <label>快照日期
          <select aria-label="快照日期" className="pb-cp-select" value={date} onChange={event => update({ snap: event.target.value })}>
            {datesDesc.map(d => <option key={d} value={d}>{d}{d === latest.date ? '（最新）' : ''}</option>)}
          </select>
        </label>
      </div>
      <div className="pb-cp-grid">
        <div>
          <Scatter snapshot={snapshot} />
        </div>
        <aside className="pb-cp-side">
          <h3>分组分布（方位与左侧散点图一致）</h3>
          <div className="pb-cp-quads">
            {GRID_ORDER.map(q => <div key={q} className={`pb-cp-ql q-${q}`}>
              <b>{QUAD_NAME[q]}</b><small>{QUAD_ACTION[q]}</small>
              <div>{byQuad[q].length ? byQuad[q].map(n => <span key={n} className="pb-cp-chip">{displayName(n)}</span>) : <em>暂无</em>}</div>
            </div>)}
          </div>
          <h3>A 股市场温度（{date}）</h3>
          <div className="pb-cp-temp">
            {aShare.map(name => <span key={name} className={`pb-cp-tchip q-${snapshot.scores[name]?.quad || 'x'}`}>{displayName(name)} <b>{snapshot.scores[name]?.quad ? QUAD_NAME[snapshot.scores[name]!.quad!] : '—'}</b></span>)}
          </div>
          <h3>分组变化（相对上期{previous ? ` ${previous.date}` : '：无上期'}）</h3>
          <MigrationTable snapshot={snapshot} previous={previous} />
        </aside>
      </div>
    </div>

    <div className="pb-cp-panel">
      <div className="pb-cp-ph"><h3>五维得分明细（{date}）</h3></div>
      <ScoreTable snapshot={snapshot} />
    </div>

    {market && <MarketPerformance data={market} />}

    <HistorySection snapshots={snapshots} />
  </section>
}

export default AssetCompass
