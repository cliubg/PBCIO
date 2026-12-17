/**
 * 公募基金目录概览带（2026-12-17 第二轮方案）：
 * 首屏先答「目录里有什么」——已登记档案总数 + 分类分布条 + 可点的分类标签。
 * 数据全部来自目录接口计数（Funds.tsx 传 total 与各类计数）；未分类 = 总数 − 各类之和，
 * 只读推导、不可点击（接口没有「未分类」这个筛选值，不造假入口）。
 */

export interface FundCategoryCount { category: string; count: number }

/** 分类 → 色条颜色。与红涨绿跌无关，仅作分类区分；深色族色与四象限同源。 */
export const FUND_CATEGORY_COLORS: Record<string, string> = {
  混合型: '#b8862d',
  债券型: '#1e3a8a',
  股票型: '#991b1b',
  货币型: '#166534',
  REITs: '#6d4fc4',
  其他: '#8a94a3',
}
const UNCLASSIFIED_COLOR = '#c9c3b6'
const FALLBACK_COLOR = '#8a94a3'

export function FundCatalogOverview({ total, categories, activeCategory, filteredTotal, loading = false, onSelect }: {
  total: number
  categories: FundCategoryCount[]
  activeCategory: string
  /** 筛选后的结果数（与列表同源）；未筛选/未加载传 null。 */
  filteredTotal?: number | null
  loading?: boolean
  /** 传分类名=筛选该分类；传空串=取消分类（由父组件写回 URL 参数）。 */
  onSelect: (category: string) => void
}) {
  if (loading) {
    return (
      <section aria-label="公募基金目录概览" className="pb-fund-ov pb-fund-ov-loading" aria-busy="true">
        <div className="pb-fund-ov-skel-num" />
        <div className="pb-fund-ov-chart"><div className="pb-fund-ov-skel-bar" /></div>
      </section>
    )
  }
  const known = categories.filter(item => item.count > 0)
  if (!total || known.length === 0) return null
  const classified = known.reduce((sum, item) => sum + item.count, 0)
  const unclassified = Math.max(0, total - classified)
  const pct = (count: number) => (total ? (count / total) * 100 : 0)
  const fmt = (value: number) => value.toLocaleString('zh-CN')
  const pick = (category: string) => onSelect(activeCategory === category ? '' : category)
  return (
    <section aria-label="公募基金目录概览" className="pb-fund-ov">
      <div className="pb-fund-ov-big">
        <div className="pb-fund-ov-num">{fmt(total)}</div>
        <div className="pb-fund-ov-sub">项已登记基金档案</div>
        {typeof filteredTotal === 'number' && filteredTotal !== total && (
          <div className="pb-fund-ov-sub">当前筛选 {fmt(filteredTotal)} 项</div>
        )}
      </div>
      <div className="pb-fund-ov-chart">
        <div className="pb-fund-ov-title">基金分类分布（按已登记档案数，点击色块或标签按分类筛选）</div>
        <div className="pb-fund-ov-bar" aria-hidden="true">
          {known.map(item => (
            <span
              key={item.category}
              className="pb-fund-ov-seg"
              style={{ width: pct(item.count) + '%', background: FUND_CATEGORY_COLORS[item.category] || FALLBACK_COLOR }}
              title={`${item.category} ${fmt(item.count)} 项，占 ${pct(item.count).toFixed(1)}%`}
              onClick={() => pick(item.category)}
            />
          ))}
          {unclassified > 0 && (
            <span
              className="pb-fund-ov-seg pb-fund-ov-seg-static"
              style={{ width: pct(unclassified) + '%', background: UNCLASSIFIED_COLOR }}
              title={`未分类 ${fmt(unclassified)} 项，占 ${pct(unclassified).toFixed(1)}%`}
            />
          )}
        </div>
        <div className="pb-fund-ov-chips">
          {known.map(item => (
            <button
              key={item.category}
              type="button"
              className="pb-fund-ov-chip"
              aria-pressed={activeCategory === item.category}
              title={`按${item.category}筛选，共 ${fmt(item.count)} 项`}
              onClick={() => pick(item.category)}
            >
              <span className="pb-fund-ov-dot" style={{ background: FUND_CATEGORY_COLORS[item.category] || FALLBACK_COLOR }} aria-hidden="true" />
              {item.category} <span className="pb-fund-ov-num-text">{fmt(item.count)}</span>
            </button>
          ))}
          {unclassified > 0 && (
            <span className="pb-fund-ov-chip pb-fund-ov-chip-static" title="目录里没有分类标签的档案，接口不提供「未分类」筛选">
              <span className="pb-fund-ov-dot" style={{ background: UNCLASSIFIED_COLOR }} aria-hidden="true" />
              未分类 <span className="pb-fund-ov-num-text">{fmt(unclassified)}</span>
            </span>
          )}
        </div>
      </div>
    </section>
  )
}
