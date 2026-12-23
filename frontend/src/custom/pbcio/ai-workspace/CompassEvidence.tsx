import type { CompassCompare, CompassCompareRow } from './api'
import { buildDrivers, buildInsight, chartRows, QUAD_LABELS, type DriverRow, type WorkbenchInsight } from './model'

export function ConclusionCard({ insight }: { insight: WorkbenchInsight }) {
  return (
    <section className="pb-aw-concl" aria-label="任务结论">
      <h2>{insight.title}</h2>
      <p>{insight.summary}</p>
      {insight.highlights.length > 0 && (
        <div className="pb-aw-concl-metrics">
          {insight.highlights.map(item => (
            <div key={item.name}>
              <b>{item.displayName}</b>
              <small>{item.text}</small>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function scoreText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—'
}

function quadLabel(row: CompassCompareRow, period: 'from' | 'to'): string {
  return row[period].quad_name || QUAD_LABELS[row[period].quad]
}

export function CompassChangeTable({ compare }: { compare: CompassCompare }) {
  const changed = compare.assets
    .filter(row => row.quad_changed)
    .sort((a, b) => (Math.abs(b.win_change ?? 0) + Math.abs(b.odds_change ?? 0)) - (Math.abs(a.win_change ?? 0) + Math.abs(a.odds_change ?? 0)))
  const unchanged = compare.assets.filter(row => !row.quad_changed)
  return (
    <section className="pb-aw-panel" aria-label="两期分组变化">
      <div className="pb-aw-panel-head">
        <h3>两期分组变化</h3>
        <span>{changed.length} 类资产发生变化，{unchanged.length} 类维持不变</span>
      </div>
      {changed.length === 0 ? (
        <p className="pb-aw-empty-line">两期资产分组没有变化。</p>
      ) : (
        <div className="pb-aw-table-scroll">
          <table className="pb-aw-table">
            <thead>
              <tr>
                <th>资产</th>
                <th className="num">{compare.from_date} 胜率与赔率</th>
                <th>上期分组</th>
                <th className="num">{compare.to_date} 胜率与赔率</th>
                <th>本期分组</th>
                <th>变化</th>
              </tr>
            </thead>
            <tbody>
              {changed.map(row => (
                <tr key={row.name}>
                  <td className="name">{row.display_name || row.name}</td>
                  <td className="num">胜率 {scoreText(row.from['胜率'])}　赔率 {scoreText(row.from['赔率'])}</td>
                  <td><span className={`pb-aw-qtag q-${row.from.quad}`}>{quadLabel(row, 'from')}</span></td>
                  <td className="num">胜率 {scoreText(row.to['胜率'])}　赔率 {scoreText(row.to['赔率'])}</td>
                  <td><span className={`pb-aw-qtag q-${row.to.quad}`}>{quadLabel(row, 'to')}</span></td>
                  <td className="chg">变化</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="pb-aw-note">
        {unchanged.length > 0 && `${unchanged.map(row => `${row.display_name || row.name}维持${quadLabel(row, 'to')}`).join('，')}。`}来源：资产罗盘快照 {compare.from_date} 与 {compare.to_date}。
      </p>
    </section>
  )
}

export function CompassChart({ compare }: { compare: CompassCompare }) {
  const rows = chartRows(compare)
  if (rows.length === 0) {
    return (
      <section className="pb-aw-panel" aria-label="两期位置变化">
        <div className="pb-aw-panel-head"><h3>两期位置变化</h3><span>横轴 0 至 1</span></div>
        <p className="pb-aw-empty-line">两期资产位置没有变化。</p>
      </section>
    )
  }
  const W = 650
  const rowH = 22
  const top = 60
  const H = top + rows.length * rowH + 30
  const xw: [number, number] = [105, 325]
  const xo: [number, number] = [412, 632]
  const px = (value: number, [lo, hi]: [number, number]) => lo + (hi - lo) * Math.max(0, Math.min(1, value))
  return (
    <section className="pb-aw-panel" aria-label="两期位置变化">
      <div className="pb-aw-panel-head"><h3>两期位置变化</h3><span>横轴 0 至 1</span></div>
      <div className="pb-aw-chart-scroll">
      <svg className="pb-aw-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="两期胜率与赔率位置变化图">
        <circle className="pb-aw-dot-base" cx="110" cy="13" r="4.2" />
        <text className="pb-aw-chart-legend-text" x="119" y="17">{compare.from_date}</text>
        <circle className="pb-aw-dot-to q-M2" cx="212" cy="13" r="4.2" />
        <text className="pb-aw-chart-legend-text" x="221" y="17">{compare.to_date}，颜色为当前分组</text>
        <text className="pb-aw-chart-heading" x="105" y="40">胜率</text>
        <text className="pb-aw-chart-heading" x="412" y="40">赔率</text>
        {[xw, xo].map((cols, idx) => (
          <g key={idx}>
            <line className="pb-aw-chart-axis" x1={cols[0]} y1={H - 24} x2={cols[1]} y2={H - 24} />
            {[0, 0.25, 0.5, 0.75, 1].map(v => {
              const x = px(v, cols)
              return (
                <g key={v}>
                  <line className="pb-aw-chart-grid" x1={x} y1="46" x2={x} y2={H - 24} />
                  <text className="pb-aw-chart-tick" x={x} y={H - 7} textAnchor="middle">{v === 0 ? '0' : v === 1 ? '1' : v.toFixed(2).replace(/0$/, '')}</text>
                </g>
              )
            })}
          </g>
        ))}
        {rows.map((row, index) => {
          const cy = top + index * rowH
          const name = row.display_name || row.name
          return (
            <g key={row.name}>
              <text className="pb-aw-chart-label" x="8" y={cy + 3.5}>{name}</text>
              {([['胜率', xw], ['赔率', xo]] as const).map(([key, cols]) => {
                const x0 = px(Number(row.from[key]), cols)
                const x1 = px(Number(row.to[key]), cols)
                return (
                  <g key={key}>
                    <line className="pb-aw-chart-line" x1={x0} y1={cy} x2={x1} y2={cy} />
                    <circle className="pb-aw-dot-base" cx={x0} cy={cy} r="4.1">
                      <title>{name} {compare.from_date} {key} {Number(row.from[key]).toFixed(2)}</title>
                    </circle>
                    <circle className={`pb-aw-dot-to q-${row.to.quad}`} cx={x1} cy={cy} r="4.2">
                      <title>{name} {compare.to_date} {key} {Number(row.to[key]).toFixed(2)}</title>
                    </circle>
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      </div>
    </section>
  )
}

export function CompassDrivers({ compare, drivers }: { compare: CompassCompare; drivers?: DriverRow[] }) {
  const rows = drivers ?? buildDrivers(compare)
  return (
    <section className="pb-aw-panel" aria-label="主要驱动">
      <div className="pb-aw-panel-head"><h3>主要驱动</h3></div>
      {rows.length === 0 ? <p className="pb-aw-empty-line">两期得分变化不足 0.05。</p> : (
        <div className="pb-aw-table-scroll">
          <table className="pb-aw-table pb-aw-driver-table">
            <tbody>
              {rows.map(row => (
                <tr key={row.name}>
                  <td className="name">{row.displayName}</td>
                  <td>{row.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function CompassEvidence({ compare, insight }: { compare: CompassCompare; insight?: WorkbenchInsight }) {
  const resolved = insight ?? buildInsight(compare)
  return (
    <>
      <ConclusionCard insight={resolved} />
      <CompassChart compare={compare} />
      <CompassChangeTable compare={compare} />
    </>
  )
}
