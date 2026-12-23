import { describe, expect, it } from 'vitest'
import type { CompassCompare, CompassCompareRow, CompassScore } from './api'
import { buildDrivers, buildInsight, buildSuggestions, chartRows, defaultRange } from './model'

function score(name: string, quad: CompassScore['quad'], win: number, odds: number, dims: Partial<CompassScore> = {}): CompassScore {
  return {
    name, display_name: name === '核心美债' ? '美债' : name, 胜率: win, 赔率: odds, quad,
    quad_name: ({ M1: '高胜率高赔率', M2: '高胜率低赔率', M3: '低胜率高赔率', M4: '低胜率低赔率' } as const)[quad],
    quad_action: '', 动量: 0.5, 基本面: 0, 流动性: 0.5, 反转: 0.5, 便宜: 0.5, ...dims,
  }
}

function row(name: string, from: CompassScore, to: CompassScore): CompassCompareRow {
  return {
    name, display_name: from.display_name, from, to,
    win_change: to.胜率 - from.胜率, odds_change: to.赔率 - from.赔率, quad_changed: from.quad !== to.quad,
  }
}

const COMPARE: CompassCompare = {
  from_date: '2025-12-31', to_date: '2026-12-18', method_id: 'asset_compass', method_version: 'asset_compass_v2_median',
  changed_groups: [], assets: [
    row('中债综合', score('中债综合', 'M3', 0.20, 0.82, { 动量: 0.02, 流动性: 0.86, 反转: 0.89, 便宜: 0.18 }), score('中债综合', 'M1', 0.40, 0.77, { 动量: 0.37, 流动性: 0.05, 反转: 0.85, 便宜: 0.00 })),
    row('核心美债', score('核心美债', 'M4', 0.37, 0.15, { 动量: 0.46, 流动性: 0.02, 反转: 0.09, 便宜: 0.68 }), score('核心美债', 'M1', 0.24, 0.73, { 动量: 0.26, 流动性: 0.39, 反转: 0.71, 便宜: 0.97 })),
    row('沪深300', score('沪深300', 'M1', 0.73, 0.30, { 动量: 0.85, 流动性: 0.45, 反转: 0.29, 便宜: 0.39 }), score('沪深300', 'M4', 0.11, 0.21, { 动量: 0.06, 流动性: 0.60, 反转: 0.17, 便宜: 0.54 })),
    row('恒生指数', score('恒生指数', 'M4', 0.45, 0.15), score('恒生指数', 'M4', 0.09, 0.18)),
  ],
}

describe('AI 工作台 model', () => {
  it('生成两期结论、变化数量和未变资产', () => {
    const insight = buildInsight(COMPARE)
    expect(insight.title).toBe('高胜率高赔率组从 沪深300 切换到 中债综合、美债')
    expect(insight.summary).toContain('3 类资产分组发生变化')
    expect(insight.summary).toContain('恒生指数维持不变')
    expect(insight.changedCount).toBe(3)
    expect(insight.unchangedNames).toEqual(['恒生指数'])
    expect(insight.highlights.map(item => item.displayName)).toEqual(['中债综合', '美债', '沪深300'])
    expect(insight.highlights[0].text).toBe('低胜率高赔率变为高胜率高赔率')
  })

  it('主要驱动按两期五维变化生成并保留自然维度顺序', () => {
    const drivers = buildDrivers(COMPARE)
    expect(drivers.map(item => item.displayName)).toEqual(['中债综合', '美债', '沪深300'])
    expect(drivers[0].text).toContain('动量 0.02 升至 0.37')
    expect(drivers[0].text).toContain('流动性 0.86 降至 0.05')
    expect(drivers[0].text).toContain('便宜 0.18 降至 0.00')
    expect(drivers[1].text).toContain('反转 0.09 升至 0.71')
  })

  it('图表只列出变化资产，推荐问题用真实资产与维度生成', () => {
    expect(chartRows(COMPARE).map(row => row.name)).toEqual(['中债综合', '核心美债', '沪深300'])
    const suggestions = buildSuggestions(COMPARE)
    expect(suggestions.map(item => item.label)).toEqual([
      '中债综合为什么升级，市场发生了什么',
      '这轮资产切换对配置意味着什么',
      '哪些资产没变，怎么看',
    ])
    expect(suggestions[0].prompt).toContain('市场环境')
    expect(suggestions[0].prompt).toContain('不要编造事件')
  })

  it('默认区间取上一年的最后一个快照', () => {
    expect(defaultRange(['2025-12-31', '2026-06-30', '2026-12-18'])).toEqual({ from: '2025-12-31', to: '2026-12-18' })
    expect(defaultRange(['2025-12-31', '2026-06-30', '2026-12-18'], '2026-06-30')).toEqual({ from: '2025-12-31', to: '2026-06-30' })
    expect(defaultRange([])).toEqual({ from: '', to: '' })
  })
})
