import type { ResearchCandidate } from '@/lib/api'

/**
 * W8 遗留收口（批次 W9W8）：optimize「一键回测」URL 参数直驱回测表单。
 *
 * optimize 两处入口（多资产「回测这组权重」、单资产「回测最优参数」）用 URL 参数
 * 带 `from`/`symbols`/`weights`/`window_start`/`window_end`/`strategy_id` 跳到
 * `/backtest?tab=strategy`，此前回测页只认 router state 的 `loadCandidate`，
 * URL 单独打开（分享链接、刷新、新开标签）不回填。本模块只读 URL 参数构造
 * 既有「载入复测」候选（ResearchCandidate），与 router state 通道并存，
 * 优先级 router state > URL > 默认；不改回测计算。
 */

const OPTIMIZE_FROM = new Set(['optimize', 'optimize-single'])

function candidateBase(id: string, name: string, sourceId: string, config: Record<string, unknown>, metrics: Record<string, number | string | boolean | null>, dataAsOf: string): ResearchCandidate {
  const now = new Date().toISOString()
  return {
    id,
    kind: 'strategy',
    name,
    source_id: sourceId,
    config,
    metrics,
    data_as_of: dataAsOf,
    status: 'pending',
    created_at: now,
    updated_at: now,
  }
}

/**
 * 从回测页 URL 查询参数构造 optimize 直驱候选；参数不属 optimize 直驱或缺必填项时返回 null。
 * 必填：`from`（optimize | optimize-single）、`symbols`、`window_start`、`window_end`。
 */
export function optimizeUrlCandidate(search: string): ResearchCandidate | null {
  // 兼容两种入参: location.search(以 ? 开头) 与带路径的完整查询串('/backtest?…')
  const query = search.includes('?') ? search.slice(search.indexOf('?') + 1) : search
  const params = new URLSearchParams(query)
  const from = params.get('from')
  if (!from || !OPTIMIZE_FROM.has(from)) return null
  const symbols = (params.get('symbols') ?? '').split(',').map(item => item.trim()).filter(Boolean)
  const start = params.get('window_start') ?? ''
  const end = params.get('window_end') ?? ''
  if (symbols.length === 0 || !start || !end) return null

  const strategyId = params.get('strategy_id')
  const config: Record<string, unknown> = { symbols: symbols.join(','), start, end }

  if (from === 'optimize-single') {
    if (strategyId) config.strategy_id = strategyId
    return candidateBase(
      'optimize-champion-url',
      `单资产优化最优参数（${symbols[0]}）`,
      'research.optimize.single',
      config,
      {},
      end,
    )
  }

  // 多资产：weights 与 symbols 同序（入口按权重降序拼接）；长度不齐时不给权重指标，只回填窗口。
  const weights = (params.get('weights') ?? '').split(',').map(item => Number(item.trim()))
  const metrics: Record<string, number | string | boolean | null> = {}
  if (weights.length === symbols.length) {
    symbols.forEach((symbol, index) => {
      if (Number.isFinite(weights[index])) metrics[symbol] = weights[index]
    })
  }
  return candidateBase(
    'optimize-weights-url',
    `组合优化权重（${symbols.length} 只）`,
    'research.optimize',
    config,
    metrics,
    end,
  )
}
