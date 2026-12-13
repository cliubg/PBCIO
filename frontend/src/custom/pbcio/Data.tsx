import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import { Notice, Records, ResearchHeader, useSelection } from './ui'
import { DATASET_LABELS, SyncForm } from './SourceManagement'
import { DataPlansPage } from './data-mgmt/DataMgmt'
import { DataStatusPage } from './data-mgmt/DataStatus'
export { Sources } from './SourceManagement'

export function Coverage() {
  const query = useQuery({ queryKey: QK.pbcioCoverage, queryFn: api.pbcioCoverage, refetchInterval: 15000 })
  return <>
    <ResearchHeader title="数据覆盖" path="数据管理 / 数据覆盖" context={{ page_id: 'data.coverage', action_ids: [], domain: '数据管理', dataset: 'coverage' }} />
    <div className="pbcio-body space-y-5">
      <Notice error={query.error} loading={query.isLoading} empty={!query.isLoading && !query.data?.datasets.length ? '尚无研究数据发布。原行情数据仍由在用数据页维护。' : undefined} />
      <p className="text-xs text-secondary">日期含义随数据内容变化。比如股指期货有合约上市日和行情交易日。更新时点用于核对本机最近一次发布，单标的历史详见相应研究页。</p>
      <Records rows={query.data?.datasets.map(row => ({
        ...row,
        dataset: DATASET_LABELS[row.dataset] || row.dataset,
        date_range: [...new Set([row.record_first_date ?? row.first_date, row.record_last_date ?? row.last_date].filter(Boolean))].join(' 至 '),
      })) ?? []}
        columns={[['dataset', '数据内容'], ['source', '来源'], ['symbols', '标的数'], ['rows', '已存记录数'], ['date_role', '日期含义'], ['date_range', '日期范围'], ['updated_at', '最近发布']]} />
      <a href="/data" className="text-sm text-accent underline">原 A 股行情、ETF 和指数数据详情</a>
      <details className="rounded-lg border border-border p-4">
        <summary className="cursor-pointer text-sm">高级同步设置</summary>
        <div className="pt-4"><SyncForm /></div>
      </details>
    </div>
  </>
}

export function Tasks() {
  const { params } = useSelection()
  const selectedId = params.get('job') || ''
  const planId = params.get('plan') || ''
  return <>
    <ResearchHeader title="更新任务" path="数据管理 / 更新任务" context={{ page_id: 'data.tasks', action_ids: ['research_retry_job', 'research_schedule_update'], domain: '数据管理', dataset: 'jobs', filters: { job_id: selectedId, plan_id: planId } }} />
    <div className="pbcio-body space-y-5">
      <DataPlansPage />
    </div>
  </>
}

/** 运行状态（task-69 v4，/research/status）。本批不挂 AI 入口：action_ids=[]。 */
export function Status() {
  return <>
    <ResearchHeader title="运行状态" path="数据管理 / 运行状态" context={{ page_id: 'data.status', action_ids: [], domain: '数据管理', dataset: 'jobs' }} />
    <div className="pbcio-body space-y-5">
      <DataStatusPage />
    </div>
  </>
}
