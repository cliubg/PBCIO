import { useEffect, useState } from 'react'
import { defaultRange } from './model'

export interface NewTaskInput {
  fromDate: string
  toDate: string
  goal: string
}

export function NewTaskDialog({
  open,
  dates,
  initialFrom,
  initialTo,
  initialGoal,
  contextLabel,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean
  dates: string[]
  initialFrom?: string
  initialTo?: string
  initialGoal?: string
  contextLabel?: string
  busy?: boolean
  error?: string | null
  onClose: () => void
  onSubmit: (input: NewTaskInput) => void
}) {
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [goal, setGoal] = useState('')

  useEffect(() => {
    if (!open) return
    const range = defaultRange(dates, initialTo, initialFrom)
    setFromDate(range.from)
    setToDate(range.to)
    setGoal(initialGoal ?? '对比两期分组变化，找出高胜率高赔率资产，并解释主要驱动。')
  }, [open, dates, initialFrom, initialTo, initialGoal])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  if (!open) return null
  const options = [...dates].sort().reverse()
  const sameDate = Boolean(fromDate && toDate && fromDate === toDate)
  const canSubmit = Boolean(fromDate && toDate && !sameDate && !busy)
  return (
    <div className="pb-aw-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
      <div className="pb-aw-modal" role="dialog" aria-modal="true" aria-label="新建研究任务">
        <h2>新建研究任务</h2>
        {contextLabel && <p className="pb-aw-note">已带入 {contextLabel} 的页面上下文。</p>}
        <form className="pb-aw-form" onSubmit={event => { event.preventDefault(); if (canSubmit) onSubmit({ fromDate, toDate, goal: goal.trim() }) }}>
          <div className="pb-aw-field">
            <label htmlFor="pb-aw-method">研究方法</label>
            <select id="pb-aw-method" defaultValue="asset_compass"><option value="asset_compass">资产罗盘 v2</option></select>
          </div>
          <div className="pb-aw-field">
            <label htmlFor="pb-aw-from">对比日期</label>
            <select id="pb-aw-from" aria-label="对比起始日期" value={fromDate} onChange={event => setFromDate(event.target.value)}>
              {options.map(date => <option key={date} value={date}>{date}</option>)}
            </select>
            <span className="pb-aw-field-sep">至</span>
            <select aria-label="对比截止日期" value={toDate} onChange={event => setToDate(event.target.value)}>
              {options.map(date => <option key={date} value={date}>{date}</option>)}
            </select>
          </div>
          <div className="pb-aw-field pb-aw-field-top">
            <label htmlFor="pb-aw-goal">研究目标</label>
            <textarea id="pb-aw-goal" aria-label="研究目标" value={goal} onChange={event => setGoal(event.target.value)} />
          </div>
          {(sameDate || error) && <p className="pb-aw-form-error" role="alert">{sameDate ? '起始日期和截止日期不能相同。' : error}</p>}
          <div className="pb-aw-btn-row">
            <button type="submit" className="pb-aw-btn primary" disabled={!canSubmit}>{busy ? '正在创建…' : '开始分析'}</button>
            <button type="button" className="pb-aw-btn" onClick={onClose} disabled={busy}>取消</button>
          </div>
        </form>
      </div>
    </div>
  )
}
