import { useMemo, useState } from 'react'
import type { ResearchTask } from './api'
import { statusLabel } from './model'

export function TaskSidebar({
  tasks,
  loading,
  error,
  activeTaskId,
  onSelect,
  onNew,
}: {
  tasks: ResearchTask[]
  loading: boolean
  error: unknown
  activeTaskId: string | null
  onSelect: (taskId: string) => void
  onNew: () => void
}) {
  const [keyword, setKeyword] = useState('')
  const filtered = useMemo(() => {
    const text = keyword.trim().toLowerCase()
    if (!text) return tasks
    return tasks.filter(task => {
      const dates = `${task.params?.from_date ?? ''} ${task.params?.to_date ?? ''}`
      return `${task.title} ${task.goal ?? ''} ${dates}`.toLowerCase().includes(text)
    })
  }, [tasks, keyword])
  return (
    <aside className="pb-aw-tasks" aria-label="研究任务列表">
      <button type="button" className="pb-aw-newbtn" onClick={onNew}>新建研究任务</button>
      <input
        className="pb-aw-search"
        aria-label="搜索任务或方法"
        placeholder="搜索任务或方法"
        value={keyword}
        onChange={event => setKeyword(event.target.value)}
      />
      <div className="pb-aw-section-title">进行中的任务</div>
      {loading && <p className="pb-aw-side-note">正在读取研究任务…</p>}
      {!!error && <p className="pb-aw-side-error" role="alert">{error instanceof Error ? error.message : String(error)}</p>}
      {!loading && !error && filtered.length === 0 && (
        <p className="pb-aw-side-note">{tasks.length ? '没有匹配的研究任务。' : '还没有研究任务，点上方按钮新建。'}</p>
      )}
      {!loading && !error && filtered.map(task => {
        const active = task.id === activeTaskId
        return (
          <button
            key={task.id}
            type="button"
            className={`pb-aw-task-item${active ? ' is-active' : ''}`}
            aria-current={active ? 'true' : undefined}
            onClick={() => onSelect(task.id)}
          >
            <b>{task.title}</b>
            <small>{task.method_version ? '资产罗盘 v2' : '资产罗盘'}；{task.params?.to_date || ''} 与 {task.params?.from_date || ''}</small>
            <small className="pb-aw-task-status">{statusLabel(task.status)}</small>
          </button>
        )
      })}
      <div className="pb-aw-section-title">按方法新建</div>
      <div className="pb-aw-methods">
        <button type="button" className="pb-aw-method is-ready" onClick={onNew}>
          <b>资产罗盘<em>可用</em></b>
          <span>任意两期对比、单资产解释</span>
        </button>
        <div className="pb-aw-method" aria-disabled="true"><b>商品框架<em>待接入</em></b></div>
        <div className="pb-aw-method" aria-disabled="true"><b>基金研究<em>待接入</em></b></div>
        <div className="pb-aw-method" aria-disabled="true"><b>市场研究<em>待接入</em></b></div>
      </div>
      <p className="pb-aw-side-hint">保存后的历史任务会出现在这里，可再次打开或复制为新版本。</p>
    </aside>
  )
}
