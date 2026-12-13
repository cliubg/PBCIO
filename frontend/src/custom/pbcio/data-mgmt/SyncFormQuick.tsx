// task-69 v3-① 手工补数精简表单（规格 ux-dm-v3v4-spec.md M1）。
// 只覆盖日期区间型数据集：数据源 → 数据集 → 起止日期 → 提交（priority 固定 1，
// params 直传 dataset schema 的 start_date/end_date）；其余参数走折叠的 SyncFormV2。

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import type { ResearchSource } from '@/lib/pbcioTypes'
import { Button, initialDates, inputClass } from '../ui'
import { errorMessage } from './shared'

/** 手工补数：精简四字段表单；成功后 invalidate 作业查询并回传新任务 id 供运行历史高亮。 */
export function SyncFormQuick({ sources, onSubmitDone }: {
  sources: ResearchSource[]
  onSubmitDone: (jobIds: string[]) => void
}) {
  const queryClient = useQueryClient()
  const [source, setSource] = useState('')
  const [dataset, setDataset] = useState('')
  const dates = initialDates()
  const [start, setStart] = useState(dates.start)
  const [end, setEnd] = useState(dates.end)
  const selectedSource = sources.find(item => item.name === source)
  const selectedDataset = dataset || selectedSource?.datasets[0] || ''

  const sync = useMutation({
    mutationFn: () => api.pbcioSync(source, selectedDataset, { start_date: start, end_date: end }, 1),
    onSuccess: data => {
      void queryClient.invalidateQueries({ queryKey: QK.pbcioJobs })
      const ids = [data.job?.id, ...(data.jobs ?? []).map(job => job.id)].filter((id): id is string => Boolean(id))
      onSubmitDone(ids)
    }
  })
  return (
    <section aria-label="手工补数" className="space-y-2">
      <h2 className="text-sm font-medium">手工补数</h2>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs text-secondary">数据源
          <select
            className={inputClass}
            value={source}
            onChange={event => { setSource(event.target.value); setDataset('') }}
          >
            <option value="">选择数据源</option>
            {sources.map(item => <option key={item.name} value={item.name}>{item.display_name || item.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-secondary">数据集
          <select className={inputClass} value={selectedDataset} disabled={!selectedSource} onChange={event => setDataset(event.target.value)}>
            {!selectedDataset && <option value="">选择数据集</option>}
            {(selectedSource?.datasets ?? []).map(item => (
              <option key={item} value={item}>{selectedSource?.dataset_labels?.[item] || item}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-secondary">起始日期
          <input type="date" className={inputClass} value={start} onChange={event => setStart(event.target.value)} />
        </label>
        <label className="text-xs text-secondary">截止日期
          <input type="date" className={inputClass} value={end} onChange={event => setEnd(event.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!source || !selectedDataset || !start || !end || sync.isPending} onClick={() => sync.mutate()}>
          提交补数
        </Button>
        <span className="text-xs text-secondary">提交后进入运行历史并高亮「刚提交」；JSON / 分批 / 优先级等完整参数见下方折叠表单。</span>
      </div>
      {sync.isError && <div role="alert" className="text-xs text-danger">{errorMessage(sync.error)}</div>}
      {sync.isSuccess && (
        <div role="status" className="text-xs text-bull">
          已提交 {sync.data?.jobs?.length ?? (sync.data?.job ? 1 : 0)} 个任务
        </div>
      )}
    </section>
  )
}
