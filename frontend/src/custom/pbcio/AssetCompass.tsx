import { useMemo, useState } from 'react'
import compassData from './compassData.json'
import { useSelection } from './ui'

interface ScoreRow {
  动量: number; 基本面: number; 流动性: number; 反转: number; 便宜: number; 胜率: number; 赔率: number; quad: string | null
}
interface Snapshot { date: string; scores: Record<string, ScoreRow>; cuts: { high_win: string[]; high_odds: string[]; win_cut: number; odds_cut: number } }
interface CompassData {
  generated_at: string; cutoff: string
  assets: { name: string; family: string; code: string }[]
  snapshots: Snapshot[]
  validation: { target: string; mean_abs_err: number; max_abs_err: number; n: number; residual_notes: Record<string, string>;
    table: { asset: string; dim: string; ours: number | null; report: number; diff: number | null }[] }
  backtest: { strategy_monthly: Record<string, Record<string, number>>; transition: Record<string, Record<string, Record<string, number>>>;
    quadrant_returns: Record<string, Record<string, { n: number; mean: number; median: number }>>; sample: string; note: string }
  temperature: { date: string; quads: Record<string, string | null> }[]
  sources: string[]
}
const DATA = compassData as unknown as CompassData
const DIMS: (keyof ScoreRow)[] = ['动量', '基本面', '流动性', '反转', '便宜']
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
const QUAD_NAME: Record<string, string> = { M1: '高胜率高赔率', M2: '高胜率低赔率', M3: '低胜率高赔率', M4: '低胜率低赔率' }
const QUAD_ACTION: Record<string, string> = { M1: '重点持有、超配', M2: '趋势跟随、持有', M3: '左侧布局、建仓', M4: '风险规避、减仓' }
const QUAD_ORDER: Record<string, number> = { M1: 0, M2: 1, M3: 2, M4: 3 }
/** 四组卡片按左图方位排布：上排为高胜率（左低赔率、右高赔率），下排为低胜率（左低赔率、右高赔率）。 */
const GRID_ORDER = ['M2', 'M1', 'M4', 'M3']
const displayName = (name: string) => name === '核心美债' ? '美债' : name

const fmt2 = (v: number | null | undefined) => v == null ? '—' : v.toFixed(2)

function Scatter({ snapshot }: { snapshot: Snapshot }) {
  const W = 680, H = 512, L = 66, R = 660, T = 30, B = 420
  const assets = DATA.assets
  const values = assets.map(asset => ({ asset, score: snapshot.scores[asset.name] })).filter(x => x.score && x.score.quad)
  const maxWin = Math.max(...values.map(v => v.score.胜率))
  const yMax = Math.max(0.55, Math.min(1, Math.ceil((maxWin + 0.10) * 20) / 20))
  const [hover, setHover] = useState<string | null>(null)
  const hovered = hover ? values.find(item => item.asset.name === hover) : null
  const X = (o: number) => L + (Math.max(0, Math.min(1, o))) * (R - L)
  const Y = (w: number) => B - (Math.max(0, Math.min(1, w)) / yMax) * (B - T)
  const x = snapshot.cuts.odds_cut
  const xc = X(x)
  const yc = Y(snapshot.cuts.win_cut)
  const xs = [0, 0.2, 0.4, 0.6, 0.8, 1]
  const yTicks = [0, 0.2, 0.4, 0.6, 0.8, 1].map(t => +(t * yMax).toFixed(2))
  interface Box { x1: number; y1: number; x2: number; y2: number }
  const hit = (a: Box, b: Box) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2)
  const labels = (() => {
    const reserved: Box[] = [
      { x1: L + 2, y1: T + 2, x2: L + 205, y2: T + 54 },
      { x1: R - 215, y1: T + 2, x2: R - 2, y2: T + 54 },
      { x1: R - 205, y1: B - 54, x2: R - 2, y2: B - 2 },
      { x1: L + 2, y1: B - 54, x2: L + 205, y2: B - 2 },
      { x1: xc + 2, y1: T + 2, x2: xc + 96, y2: T + 20 },
      { x1: R - 100, y1: yc - 20, x2: R - 2, y2: yc - 2 },
    ]
    const placed: Box[] = []
    const out: Record<string, { x: number; y: number; anchor: string }> = {}
    const cands: [number, number, string][] = [
      [16, -11, 'start'], [16, 22, 'start'], [-16, -11, 'end'], [-16, 22, 'end'],
      [0, -24, 'middle'], [0, 28, 'middle'], [16, 50, 'start'], [-16, 50, 'end'],
      [0, -42, 'middle'], [0, 46, 'middle'], [16, -42, 'start'], [-16, -42, 'end'],
      [0, 66, 'middle'], [0, -62, 'middle'], [-16, 50, 'end'],
    ]
    const fontW = (name: string) => [...name].reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 15.5 : 9.5), 0) + 4
    const sorted = [...values].sort((a, b) => a.score.赔率 - b.score.赔率)
    for (const { asset, score } of sorted) {
      const label = displayName(asset.name)
      const cx = X(score.赔率); const cy = Y(score.胜率)
      const w = fontW(label)
      const pointBoxes: Box[] = values.map(v => {
        const px = X(v.score.赔率); const py = Y(v.score.胜率)
        return { x1: px - 16, y1: py - 16, x2: px + 16, y2: py + 16 }
      })
      let best: { cand: [number, number, string]; box: Box } | null = null
      let bestScore = 1e9
      for (const cand of cands) {
        const [dx, dy, anc] = cand
        const lx = anc === 'start' ? cx + dx : anc === 'end' ? cx + dx - w : cx + dx - w / 2
        const box: Box = { x1: lx - 4, y1: cy + dy - 16, x2: lx + w + 4, y2: cy + dy + 7 }
        let bad = 0
        if (box.x1 < L + 2 || box.x2 > R - 2 || box.y1 < T + 2 || box.y2 > B - 2) bad += 100
        for (const r of reserved) if (hit(box, r)) bad += 1
        for (const p of placed) if (hit(box, p)) bad += 1
        for (const p of pointBoxes) if (hit(box, p)) bad += 1
        if (bad < bestScore) { bestScore = bad; best = { cand, box } }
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
      <rect x={L} y={T} width={xc - L} height={yc - T} fill="rgba(31,60,107,.06)" />
      <rect x={xc} y={T} width={R - xc} height={yc - T} fill="rgba(158,47,42,.07)" />
      <rect x={xc} y={yc} width={R - xc} height={B - yc} fill="rgba(163,132,51,.09)" />
      <rect x={L} y={yc} width={xc - L} height={B - yc} fill="rgba(120,126,135,.06)" />
      {xs.map(t => <g key={`x${t}`}>
        <line x1={X(t)} y1={T} x2={X(t)} y2={B} stroke="#e7dfd0" strokeWidth="1" />
        <text x={X(t)} y={B + 25} textAnchor="middle" className="pb-cp-tick">{t.toFixed(1)}</text>
      </g>)}
      {yTicks.map(t => <g key={`y${t}`}>
        <line x1={L} y1={Y(t)} x2={R} y2={Y(t)} stroke="#e7dfd0" strokeWidth="1" />
        <text x={L - 10} y={Y(t) + 4.5} textAnchor="end" className="pb-cp-tick">{t.toFixed(2)}</text>
      </g>)}
      <line x1={xc} y1={T} x2={xc} y2={B} stroke="#a38433" strokeDasharray="6 5" strokeWidth="1.4" opacity=".8" />
      <line x1={L} y1={yc} x2={R} y2={yc} stroke="#a38433" strokeDasharray="6 5" strokeWidth="1.4" opacity=".8" />
      <text x={L + 8} y={T + 21} className="pb-cp-qty" fill="#1f3c6b">高胜率、低赔率</text><text x={L + 8} y={T + 39} className="pb-cp-qsub">趋势跟随、持有</text>
      <text x={R - 8} y={T + 21} textAnchor="end" className="pb-cp-qty" fill="#9e2f2a">高胜率、高赔率</text><text x={R - 8} y={T + 39} textAnchor="end" className="pb-cp-qsub">重点持有、超配</text>
      <text x={R - 8} y={B - 20} textAnchor="end" className="pb-cp-qty" fill="#8a6a1e">低胜率、高赔率</text><text x={R - 8} y={B - 4} textAnchor="end" className="pb-cp-qsub">左侧布局、建仓</text>
      <text x={L + 8} y={B - 20} className="pb-cp-qty" fill="#6b7078">低胜率、低赔率</text><text x={L + 8} y={B - 4} className="pb-cp-qsub">风险规避、减仓</text>
      <text x={(L + R) / 2} y={H - 18} textAnchor="middle" className="pb-cp-axis">赔率得分（反转 90%，便宜 10%）</text>
      <text x={21} y={(T + B) / 2} transform={`rotate(-90 21 ${(T + B) / 2})`} textAnchor="middle" className="pb-cp-axis">胜率得分（动量 80%，基本面 10%，流动性 10%）</text>
      <text x={xc + 5} y={T + 16} className="pb-cp-cut">赔率分界 {x.toFixed(2)}</text>
      <text x={R - 4} y={yc - 5} textAnchor="end" className="pb-cp-cut">胜率分界 {snapshot.cuts.win_cut.toFixed(2)}</text>
      {values.map(({ asset, score }) => {
        const cx = X(score.赔率); const cy = Y(score.胜率)
        const lab = labels[asset.name] || { x: cx + 15, y: cy - 10, anchor: 'start' }
        const name = displayName(asset.name)
        return <g key={asset.name} className="pb-cp-pt" onMouseEnter={() => setHover(asset.name)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(asset.name)} onBlur={() => setHover(null)}>
          <circle cx={cx} cy={cy} r={hover === asset.name ? 11 : 9} fill={FAMILY_COLOR[asset.family] || '#5b6170'} fillOpacity=".9" stroke="#fff" strokeWidth="1.8" />
          <circle cx={cx} cy={cy} r="15" fill="transparent" />
          <text x={lab.x} y={lab.y} textAnchor={lab.anchor as 'start' | 'middle' | 'end'} className="pb-cp-label">{name}</text>
        </g>
      })}
    </svg>
    {hovered && (() => {
      const s = hovered.score
      const cx = X(s.赔率); const cy = Y(s.胜率)
      const leftSide = cx > W * 0.6
      return <div className={`pb-cp-tip${leftSide ? ' is-left' : ''}`} role="tooltip" style={{ left: `${(cx / W) * 100}%`, top: `${(cy / H) * 100}%` }}>
        <div className="pb-cp-tip-h">
          <b>{displayName(hovered.asset.name)}</b>
          <span className={`pb-cp-qtag q-${s.quad || 'x'}`}>{s.quad ? QUAD_NAME[s.quad] : ''} {s.quad ? QUAD_ACTION[s.quad] : ''}</span>
        </div>
        <div className="pb-cp-tip-code">{hovered.asset.code}；{FAMILY_NAME[hovered.asset.family] || hovered.asset.family}{hovered.asset.name !== displayName(hovered.asset.name) ? '；核心美债（AGG 代理）' : ''}</div>
        <div className="pb-cp-tip-main"><span>胜率 <b>{s.胜率.toFixed(2)}</b></span><span>赔率 <b>{s.赔率.toFixed(2)}</b></span></div>
        <div className="pb-cp-tip-grid">{DIMS.map(dim => <span key={dim}>{dim} <b>{((s[dim] as number) ?? 0).toFixed(2)}</b></span>)}</div>
        <p className="pb-cp-tip-note">数据截至 {snapshot.date}。胜率为 0.8 倍动量加 0.1 倍基本面加 0.1 倍流动性；赔率为 0.9 倍反转加 0.1 倍便宜。</p>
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
  return <table className="pb-cp-table">
    <thead><tr><th>资产</th><th>分组</th><th className="num">胜率</th><th className="num">赔率</th>{DIMS.map(dim => <th key={dim} className="num">{dim}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.name}>
      <td><span className="pb-cp-dot" style={{ background: FAMILY_COLOR[row.family] }} />{displayName(row.name)}</td>
      <td><span className={`pb-cp-qtag q-${row.score.quad || 'x'}`}>{row.score.quad ? QUAD_NAME[row.score.quad] : '—'} {row.score.quad ? QUAD_ACTION[row.score.quad] : ''}</span></td>
      <td className="num strong">{fmt2(row.score.胜率)}</td>
      <td className="num strong">{fmt2(row.score.赔率)}</td>
      {DIMS.map(dim => <td key={dim} className="num">{fmt2(row.score[dim] as number)}</td>)}
    </tr>)}</tbody>
  </table>
}

export function AssetCompass() {
  const { params, update } = useSelection()
  const snapshots = DATA.snapshots
  const datesDesc = [...snapshots].reverse().map(s => s.date)
  const requested = params.get('snap')
  const date = requested && snapshots.some(s => s.date === requested) ? requested : snapshots[snapshots.length - 1].date
  const index = snapshots.findIndex(s => s.date === date)
  const snapshot = snapshots[index]
  const previous = index > 0 ? snapshots[index - 1] : undefined
  const latest = snapshots[snapshots.length - 1]
  const byQuad = useMemo(() => {
    const out: Record<string, string[]> = { M1: [], M2: [], M3: [], M4: [] }
    for (const asset of DATA.assets) {
      const q = snapshot.scores[asset.name]?.quad
      if (q && out[q]) out[q].push(asset.name)
    }
    return out
  }, [snapshot])
  const aShare = ['沪深300', '中证500', '中证1000', '中证红利']
  const [gap, setGap] = useState('1')
  const transition = DATA.backtest.transition[gap] || {}
  const temperature = DATA.temperature || []
  const qs = ['M1', 'M2', 'M3', 'M4']
  const strategy = DATA.backtest.strategy_monthly
  const strategyLabels: Record<string, string> = { low_60d: '低风险组合，60 天调仓', low_120d: '低风险组合，120 天调仓', mid_60d: '中低风险组合，60 天调仓', mid_120d: '中低风险组合，120 天调仓' }
  return <section aria-label="资产罗盘" className="pb-cp">
    <header className="pb-cp-head">
      <div>
        <span className="pb-cp-eyebrow">资产罗盘：胜率与赔率</span>
        <h2>胜率与赔率资产罗盘</h2>
        <p className="pb-cp-sub">覆盖 11 个资产、5 个维度：动量、基本面（CLI 环比）、流动性、长期收益-风险反转与估值便宜；行情按人民币汇率换算，口径与招商银行私人银行部报告保持一致。</p>
      </div>
      <div className="pb-cp-ctrl">
        <span className="pb-cp-badge">完整版：五维实数据</span>
        <label>快照日期
          <select aria-label="快照日期" className="pb-cp-select" value={date} onChange={event => update({ snap: event.target.value })}>
            {datesDesc.map(d => <option key={d} value={d}>{d}{d === latest.date ? '（最新）' : ''}</option>)}
          </select>
        </label>
      </div>
    </header>

    <div className="pb-cp-grid">
      <div className="pb-cp-panel">
        <Scatter snapshot={snapshot} />
        <div className="pb-cp-legend">
          {Object.entries(FAMILY_NAME).map(([k, label]) => <span key={k}><i style={{ background: FAMILY_COLOR[k] }} />{label}</span>)}
          <span>虚线为截面分界：胜率前 60% 与赔率前 40%</span>
        </div>
      </div>
      <aside className="pb-cp-panel pb-cp-side">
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

    <div className="pb-cp-panel">
      <div className="pb-cp-ph"><h3>五维得分明细（{date}）</h3><span>胜率 = 0.8 倍动量 + 0.1 倍基本面 + 0.1 倍流动性；赔率 = 0.9 倍反转 + 0.1 倍便宜</span></div>
      <ScoreTable snapshot={snapshot} />
    </div>

    <section className="pb-cp-panel pb-cp-hist" aria-label="历史与回测">
      <div className="pb-cp-ph">
        <h3>历史与回测</h3>
        <span>样本 {DATA.backtest.sample}，共 {snapshots.length} 期；最新一期 {latest.date}</span>
      </div>
      <div className="pb-cp-hgrid">
        <div className="pb-cp-hcard">
          <h4>策略调仓回测</h4>
          <table className="pb-cp-table pb-cp-mini">
            <thead><tr><th>组合与调仓周期</th><th className="num">基准年化</th><th className="num">统一加减 3% 后年化</th><th className="num">超额</th><th className="num">分组加减（4% 与 2%）后年化</th><th className="num">超额</th></tr></thead>
            <tbody>{Object.entries(strategy).map(([key, row]) => <tr key={key}>
              <td>{strategyLabels[key] || key}</td>
              <td className="num">{row.base_ann.toFixed(2)}%</td>
              <td className="num">{row.simple_ann.toFixed(2)}%</td>
              <td className={`num ${row.excess_simple >= 0 ? 'up' : 'down'}`}>{row.excess_simple >= 0 ? '+' : ''}{row.excess_simple.toFixed(2)}%</td>
              <td className="num">{row.group_ann.toFixed(2)}%</td>
              <td className={`num ${row.excess_group >= 0 ? 'up' : 'down'}`}>{row.excess_group >= 0 ? '+' : ''}{row.excess_group.toFixed(2)}%</td>
            </tr>)}</tbody>
          </table>
          <p className="pb-cp-note">{DATA.backtest.note} 数据来源：PBCIO 本地行情库与 SAFE 汇率。</p>
        </div>
        <div className="pb-cp-hcard">
          <h4>分组收益梯度</h4>
          <table className="pb-cp-table pb-cp-mini pb-cp-grad">
            <thead><tr><th>分组</th>{['60', '120', '240'].map(h => <th key={h} className="num">{h} 日</th>)}</tr></thead>
            <tbody>{qs.map(q => <tr key={q}>
              <td>{QUAD_NAME[q]}</td>
              {['60', '120', '240'].map(h => {
                const row = DATA.backtest.quadrant_returns[h]?.[q]
                const maxMean = Math.max(...qs.map(qq => DATA.backtest.quadrant_returns[h]?.[qq]?.mean ?? 0), 1)
                return <td key={h} className="num">{row ? <><span>{row.mean.toFixed(1)}%</span><span className="pb-cp-bar"><i className={`q-${q}`} style={{ width: `${Math.max(4, Math.min(100, Math.abs(row.mean) / maxMean * 100))}%` }} /></span><small>中位 {row.median.toFixed(1)}%，样本 {row.n}</small></> : '—'}</td>
              })}
            </tr>)}</tbody>
          </table>
          <p className="pb-cp-note">每月末按当期分组统计未来 60、120、240 个交易日年化收益；样本 {snapshots.length} 期。</p>
        </div>
      </div>
      <div className="pb-cp-hgrid">
        <div className="pb-cp-hcard">
          <h4>分组迁移矩阵</h4>
          <div className="pb-cp-migbtns" role="group" aria-label="迁移窗口">
            {['1', '3', '6', '12'].map(g => <button key={g} type="button" className={gap === g ? 'is-on' : ''} onClick={() => setGap(g)}>{g} 个月</button>)}
          </div>
          <table className="pb-cp-table pb-cp-mini pb-cp-heat">
            <thead><tr><th>期初至期末</th>{qs.map(q => <th key={q} className="num">{QUAD_NAME[q]}</th>)}</tr></thead>
            <tbody>{qs.map(q0 => <tr key={q0}><td>{QUAD_NAME[q0]}</td>
              {qs.map(q1 => {
                const v = transition[q0]?.[q1]
                return <td key={q1} className="num" style={{ background: v == null ? undefined : `rgba(31,60,107,${(0.06 + v * 0.5).toFixed(2)})` }}>{v == null ? '—' : (v * 100).toFixed(1)}</td>
              })}
            </tr>)}</tbody>
          </table>
          <p className="pb-cp-note">按月度快照统计的组别迁移概率，行合计 100%；可切换 1、3、6、12 个月窗口。</p>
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
          <p className="pb-cp-note">每格为一个月末快照，自 {temperature[0]?.date} 至 {temperature[temperature.length - 1]?.date}；颜色对应分组。</p>
        </div>
      </div>
    </section>

    <details className="pb-cp-panel pb-cp-details">
      <summary>框架口径与复刻校验（展开）</summary>
      <div className="pb-cp-detail-body">
        <h4>五维口径与数据来源</h4>
        <ul>
          <li>动量：MA20 与 MA180 的 5 年分位。长期收益-风险：滚动 720 日年化收益与年化波动比的 5 年分位，反转取 1 减分位（黄金同式）。基本面：OECD CLI 环比（中国与美国），环比大于 0 时股票得 1、债券得 0，黄金固定 0.5。流动性按报告第 22 页分资产指标（DR007、R007 减 DR007、两融余额 20 日与 240 日均线比、南向成交额、纳指成交额、CFTC 标普持仓、SOFR 与 SPDR 持仓）；纳指成交额用 Wind 指数成交额，2020 年 2 月前用成交量补齐历史。估值：股票指数 PB_LF 与股息率（7 个指数，Wind 每日数据，2010 年起）、转债 YTM 中位数（2014 年起）、中债与美债 10 年期利率、黄金美债实际利率 20 日与 120 日均线差。</li>
          <li>行情与汇率：PBCIO 本地库与 SAFE 人民币中间价（恒生、核心美债、标普、纳指换算人民币）。数据来源：{' '}{DATA.sources.join('；')}</li>
          <li>历史起点：月度快照自 {snapshots[0].date} 至 {latest.date}，共 {snapshots.length} 期；早期快照的部分分位窗口因数据起点不足 5 年，已按可得窗口计算。</li>
        </ul>
        <h4>报告复刻校验（{DATA.validation.target} 对照报告第 9 页，共 {DATA.validation.n} 格）</h4>
        <p>平均绝对误差 <b>{DATA.validation.mean_abs_err.toFixed(4)}</b>，最大 <b>{DATA.validation.max_abs_err.toFixed(3)}</b>（{DATA.validation.n} 格）。</p>
        <ul>{Object.entries(DATA.validation.residual_notes).map(([k, v]) => <li key={k}><b>{k}</b>：{v}</li>)}</ul>
        <details className="pb-cp-subdetails"><summary>逐格对照表（我方与报告第 9 页）</summary>
          <table className="pb-cp-table pb-cp-valtable">
            <thead><tr><th>资产</th>{DIMS.map(d => <th key={d} className="num">{d}</th>)}</tr></thead>
            <tbody>{DATA.assets.map(asset => <tr key={asset.name}>
              <td>{asset.name}</td>
              {DIMS.map(dim => {
                const cell = DATA.validation.table.find(r => r.asset === asset.name && r.dim === dim)
                return <td key={dim} className="num">{cell?.ours == null ? '—' : cell.ours.toFixed(2)} <small>({cell?.report != null ? cell.report.toFixed(2) : '—'})</small></td>
              })}
            </tr>)}</tbody>
          </table>
        </details>
        <p className="pb-cp-note">策略、梯度与迁移为 {snapshots[0].date} 起月度快照的有限样本复核，仅用于框架自检，不构成投资建议。</p>
      </div>
    </details>
  </section>
}

export default AssetCompass
