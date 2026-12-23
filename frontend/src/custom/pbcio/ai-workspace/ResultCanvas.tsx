import { Link } from 'react-router-dom'
import type { CompassCompare, CompassSnapshots, ResearchTask } from './api'
import { CompassDrivers, CompassEvidence } from './CompassEvidence'
import { buildDrivers, buildInsight, statusLabel } from './model'

function methodLabel(task: ResearchTask, snapshots?: CompassSnapshots): string {
  const version = task.method_version || snapshots?.method_version || ''
  if (version.includes('v2')) return '资产罗盘 v2'
  if (version) return `资产罗盘 ${version}`
  return '资产罗盘'
}

export function ResultCanvas({
  task,
  snapshots,
  compare,
  range,
  loading,
  error,
  actionError,
  rangeBusy,
  receipt,
  onRangeChange,
  onRetry,
  onAction,
  onFollowUp,
  onNew,
}: {
  task: ResearchTask | null
  snapshots?: CompassSnapshots
  compare?: CompassCompare
  range: { from: string; to: string }
  loading: boolean
  error: unknown
  actionError?: string | null
  rangeBusy?: boolean
  receipt?: string | null
  onRangeChange: (from: string, to: string) => void
  onRetry: () => void
  onAction: (kind: 'save' | 'decision') => void
  onFollowUp: () => void
  onNew: () => void
}) {
  if (!task) {
    return (
      <main className="pb-aw-canvas" aria-label="任务结果画布">
        {loading ? (
          <div className="pb-aw-panel pb-aw-status" role="status">正在读取研究任务…</div>
        ) : error ? (
          <div className="pb-aw-panel pb-aw-error" role="alert">
            <b>研究任务读取失败</b>
            <p>{error instanceof Error ? error.message : String(error)}</p>
            <button type="button" className="pb-aw-btn" onClick={onRetry}>重试</button>
          </div>
        ) : (
          <section className="pb-aw-panel pb-aw-empty-panel">
            <h3>还没有进行中的研究任务</h3>
            <p>从左侧选择已有任务，或点下方按钮新建一个资产罗盘对比任务。</p>
            <button type="button" className="pb-aw-btn primary" onClick={onNew}>新建研究任务</button>
          </section>
        )}
      </main>
    )
  }
  const options = snapshots?.dates?.length ? [...snapshots.dates].sort().reverse() : [range.from, range.to].filter(Boolean)
  const insight = compare ? buildInsight(compare) : null
  const drivers = compare ? buildDrivers(compare) : []
  const version = Math.max(1, task.decisions?.length ?? 1)
  const cutoff = compare?.data_cutoff || task.data_cutoff || snapshots?.data_cutoff || range.to
  return (
    <main className="pb-aw-canvas" aria-label="任务结果画布">
      <header className="pb-aw-canvas-head">
        <div>
          <h2>{task.title}</h2>
          <div className="pb-aw-pills">
            <select aria-label="对比起始日期" value={range.from} disabled={rangeBusy} onChange={event => onRangeChange(event.target.value, range.to)}>
              {options.map(date => <option key={date} value={date}>{date}</option>)}
            </select>
            <span className="pb-aw-sep">至</span>
            <select aria-label="对比截止日期" value={range.to} disabled={rangeBusy} onChange={event => onRangeChange(range.from, event.target.value)}>
              {options.map(date => <option key={date} value={date}>{date}</option>)}
            </select>
            <span className="pb-aw-pill">方法：{methodLabel(task, snapshots)}</span>
            <span className="pb-aw-pill">数据截至 {cutoff}</span>
            <span className="pb-aw-pill">第 {version} 版</span>
            <span className="pb-aw-pill">{statusLabel(task.status)}</span>
          </div>
        </div>
        <div className="pb-aw-btn-row">
          <Link className="pb-aw-btn" to={`/?tab=compass&snap=${encodeURIComponent(range.to)}`}>打开资产罗盘页</Link>
        </div>
      </header>
      {actionError && <div className="pb-aw-panel pb-aw-error" role="alert"><b>参数更新失败</b><p>{actionError}</p></div>}

      {loading && <div className="pb-aw-panel pb-aw-status" role="status">正在读取资产罗盘快照并计算两期变化…</div>}
      {!!error && !loading && (
        <div className="pb-aw-panel pb-aw-error" role="alert">
          <b>资产罗盘数据读取失败</b>
          <p>{error instanceof Error ? error.message : String(error)}</p>
          <p className="pb-aw-note">请检查日期范围或数据服务，修好后重新读取。</p>
          <button type="button" className="pb-aw-btn" onClick={onRetry}>重试</button>
        </div>
      )}
      {!!compare && !loading && !error && (
        <>
          <CompassEvidence compare={compare} insight={insight ?? undefined} />
          <CompassDrivers compare={compare} drivers={drivers} />
          <div className="pb-aw-actions">
            <button type="button" className="pb-aw-btn primary" onClick={() => onAction('save')}>保存为研究任务</button>
            <button type="button" className="pb-aw-btn" onClick={() => onAction('decision')}>记入决策日志</button>
            <button type="button" className="pb-aw-btn" onClick={onFollowUp}>继续追问</button>
          </div>
          {receipt && <p className="pb-aw-receipt" role="status">{receipt}</p>}
        </>
      )}
    </main>
  )
}
