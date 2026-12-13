// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { KlineRow } from '@/lib/api'
import { L1MetricBand } from './L1MetricBand'
import {
  KLINE_PROFILE_SOURCE,
  collectionProfileMetrics,
  maxDrawdownAvg,
  momentum60Avg,
  position52wAvg,
} from './CollectionL1Band'

let host: HTMLDivElement
let root: Root | null = null

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  host.remove()
})

function render(node: React.ReactElement): void {
  act(() => {
    root = createRoot(host)
    root.render(node)
  })
}

const row = (date: string, close: number, low = close, high = close): KlineRow => ({
  date,
  open: close,
  high,
  low,
  close,
})

describe('position52wAvg', () => {
  it('窗口 (last−low)/(high−low) 逐标的计算并等权平均', () => {
    const kline: Record<string, KlineRow[]> = {
      // (75−50)/(100−50) = 50%
      A: [row('2026-01-01', 60, 50, 60), row('2026-01-02', 75, 55, 100)],
      // (120−80)/(120−80) = 100%
      B: [row('2026-01-01', 85, 80, 90), row('2026-01-02', 120, 85, 120)],
    }
    expect(position52wAvg(kline)).toBeCloseTo(75, 5)
  })

  it('单点序列与空表 → null（该标的不入样）', () => {
    expect(position52wAvg({ A: [row('2026-01-01', 100)] })).toBeNull()
    expect(position52wAvg({})).toBeNull()
  })
})

describe('maxDrawdownAvg', () => {
  it('峰→谷最深跌幅逐标的计算并等权平均', () => {
    const kline: Record<string, KlineRow[]> = {
      // 100 → 90 = −10%
      A: [row('2026-01-01', 100), row('2026-01-02', 90), row('2026-01-03', 95)],
      // 50 → 40 = −20%
      B: [row('2026-01-01', 50), row('2026-01-02', 40)],
    }
    expect(maxDrawdownAvg(kline)).toBeCloseTo(-15, 5)
  })

  it('无回撤序列贡献 0；空表 → null', () => {
    expect(maxDrawdownAvg({ A: [row('2026-01-01', 10), row('2026-01-02', 10)] })).toBe(0)
    expect(maxDrawdownAvg({})).toBeNull()
  })
})

describe('momentum60Avg', () => {
  it('momentum_60d 比率转百分比等权平均，缺字段样本不入样', () => {
    expect(momentum60Avg([
      { momentum_60d: 0.01 },
      { momentum_60d: 0.03 },
      { momentum_60d: null },
      {},
    ])).toBeCloseTo(2, 5)
  })

  it('全部缺字段 → null', () => {
    expect(momentum60Avg([{ momentum_60d: null }, {}])).toBeNull()
    expect(momentum60Avg([])).toBeNull()
  })
})

describe('collectionProfileMetrics', () => {
  const input = {
    position: 46.4,
    trend: 1.9,
    risk: -8.7,
    asOf: '2026-12-11',
    positionSub: '等权平均 · 全部 42 只',
    trendSub: 'enriched 60D动量字段 · 等权平均',
    riskSub: '近 1 年 · 组内等权平均',
    trendSource: '现有字段 · 零新增请求',
  }

  it('三卡结构：标签/单位/sub/来源/箭头口径', () => {
    const metrics = collectionProfileMetrics(input)
    expect(metrics.map(m => m.element)).toEqual(['position', 'trend', 'risk'])
    const [position, trend, risk] = metrics
    expect(position.value).toBe('46')
    expect(position.unit).toBe('% 52周位置')
    expect(position.note).toBe('等权平均 · 全部 42 只')
    expect(position.source).toBe(KLINE_PROFILE_SOURCE)
    expect(position.arrow).toBeUndefined()
    expect(trend.value).toBe(1.9)
    expect(trend.unit).toBe('% 60日动量')
    expect(trend.arrow).toBe(true)
    expect(trend.source).toBe('现有字段 · 零新增请求')
    expect(risk.value).toBe(-8.7)
    expect(risk.unit).toBe('% 最大回撤')
    expect(risk.arrow).toBe(true)
    expect(risk.source).toBe(KLINE_PROFILE_SOURCE)
    // 估值卡不产出（无个股估值数据集 → 整卡隐藏）
    expect(metrics.some(m => m.element === 'valuation')).toBe(false)
  })

  it('null 指标逐卡隐藏；全 null → 空数组', () => {
    const partial = collectionProfileMetrics({ ...input, position: null })
    expect(partial.map(m => m.element)).toEqual(['trend', 'risk'])
    const none = collectionProfileMetrics({ ...input, position: null, trend: null, risk: null })
    expect(none).toEqual([])
  })
})

describe('画像带渲染', () => {
  const metrics = () => collectionProfileMetrics({
    position: 46,
    trend: 1.9,
    risk: -8.7,
    asOf: null,
    positionSub: '等权平均 · 全部 42 只',
    trendSub: 'enriched 60D动量字段 · 等权平均',
    riskSub: '近 1 年 · 组内等权平均',
    trendSource: '现有字段 · 零新增请求',
  })

  it('3 卡结构与红涨绿跌', () => {
    render(<L1MetricBand metrics={metrics()} ariaLabel="L1 四要素指标带" />)
    const cards = host.querySelectorAll('article')
    expect(cards.length).toBe(3)
    expect([...cards].map(card => card.getAttribute('data-element')))
      .toEqual(['position', 'trend', 'risk'])
    expect(host.textContent).toContain('46% 52周位置')
    expect(host.textContent).toContain('等权平均 · 全部 42 只')
    // 趋势正值：▲ 红（text-bull）
    expect(host.textContent).toContain('▲ 1.90% 60日动量')
    const trend = host.querySelector('article[data-element="trend"] .text-lg')!
    expect(trend.className).toContain('text-bull')
    // 风险负值：▼ 绿（text-bear）
    expect(host.textContent).toContain('▼ -8.70% 最大回撤')
    const risk = host.querySelector('article[data-element="risk"] .text-lg')!
    expect(risk.className).toContain('text-bear')
    // 位置卡中性、无箭头
    const position = host.querySelector('article[data-element="position"] .text-lg')!
    expect(position.className).toContain('text-foreground')
    expect(position.textContent).not.toContain('▲')
    // 估值卡不渲染
    expect(host.querySelector('[data-element="valuation"]')).toBeNull()
  })

  it('全空 → 整卡隐藏（带返回 null）', () => {
    render(<L1MetricBand metrics={[]} ariaLabel="L1 四要素指标带" />)
    expect(host.textContent).toBe('')
  })
})
