// 决议② 页面↔数据集映射：数据源卡「页面」行的数据驱动来源（实现规格 §3.3）。
// 禁止在组件里硬编码标的清单或页面清单；新增页面在此登记，不改组件。

export interface PageDataset {
  page: string
  dataset: string
  /** 可选：显式绑定数据源（不绑则按源数据集反查）。 */
  source?: string
}

/** 首批映射按研究页实际请求的数据集反查（Stocks/Funds/Assets/index-analysis 的 pbcioObservations 调用）。 */
export const PAGE_DATASETS: PageDataset[] = [
  { page: '个股行情', dataset: 'daily' },
  { page: '个股财报', dataset: 'financials' },
  { page: '个股披露', dataset: 'filings' },
  { page: '个股成员', dataset: 'index_constituents' },
  { page: '期货持仓', dataset: 'futures_daily' },
  { page: '指数分析', dataset: 'index_valuation' },
  { page: '指数分析', dataset: 'daily' },
  { page: '公募基金', dataset: 'fund_nav' },
  { page: '公募基金', dataset: 'fund_profiles' },
  { page: '公募基金', dataset: 'fund_managers' },
  { page: '公募基金', dataset: 'fund_dividends' },
  { page: '公募基金', dataset: 'fund_money_yield' },
  { page: '债券曲线', dataset: 'yield_curve' },
  { page: '债券估值', dataset: 'bond_valuation' },
  { page: '债券档案', dataset: 'bond_profiles' }
]

/** 源卡「页面」行：显式绑定 source 的条目优先；未绑定条目按源数据集反查。
 * datasets 未传时只认显式绑定；查不到 → 空数组（该行按规格隐藏）。 */
export function pagesForSource(sourceName: string, datasets: string[] = []): string[] {
  const pages: string[] = []
  for (const entry of PAGE_DATASETS) {
    const matched = entry.source ? entry.source === sourceName : datasets.includes(entry.dataset)
    if (matched && !pages.includes(entry.page)) pages.push(entry.page)
  }
  return pages
}
