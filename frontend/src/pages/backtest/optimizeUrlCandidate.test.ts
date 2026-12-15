// W8 遗留收口: optimize「一键回测」URL 参数直驱回测表单的解析单测。
// 只读参数构造「载入复测」候选, 不改回测计算; 与 router state 通道并存(优先级见 Backtest.tsx)。
import { describe, expect, it } from 'vitest'
import { optimizeUrlCandidate } from './optimizeUrlCandidate'

const MULTI = '/backtest?tab=strategy&from=optimize'
  + '&symbols=513100.SH,510880.SH,510050.SH'
  + '&weights=0.530351,0.304241,0.165407'
  + '&window_start=2023-12-14&window_end=2026-12-13'

const SINGLE = '/backtest?tab=strategy&from=optimize-single'
  + '&symbols=600519.SH&strategy_id=ma_cross'
  + '&window_start=2022-01-01&window_end=2026-12-11'

describe('optimizeUrlCandidate', () => {
  it('多资产: symbols/weights/窗口回填为候选, 权重进 metrics 与入口顺序一致', () => {
    const candidate = optimizeUrlCandidate(MULTI)
    expect(candidate).not.toBeNull()
    expect(candidate!.kind).toBe('strategy')
    expect(candidate!.source_id).toBe('research.optimize')
    expect(candidate!.name).toBe('组合优化权重（3 只）')
    expect(candidate!.config).toEqual({
      symbols: '513100.SH,510880.SH,510050.SH',
      start: '2023-12-14',
      end: '2026-12-13',
    })
    expect(candidate!.metrics).toEqual({
      '513100.SH': 0.530351,
      '510880.SH': 0.304241,
      '510050.SH': 0.165407,
    })
    expect(candidate!.data_as_of).toBe('2026-12-13')
    expect(candidate!.status).toBe('pending')
  })

  it('单资产: strategy_id 进 config, 无 weights 也不缺字段', () => {
    const candidate = optimizeUrlCandidate(SINGLE)
    expect(candidate).not.toBeNull()
    expect(candidate!.source_id).toBe('research.optimize.single')
    expect(candidate!.name).toBe('单资产优化最优参数（600519.SH）')
    expect(candidate!.config).toEqual({
      symbols: '600519.SH',
      start: '2022-01-01',
      end: '2026-12-11',
      strategy_id: 'ma_cross',
    })
    expect(candidate!.metrics).toEqual({})
  })

  it('单资产缺 strategy_id: 仍回填标的与窗口, 不虚构策略', () => {
    const candidate = optimizeUrlCandidate('/backtest?tab=strategy&from=optimize-single&symbols=600519.SH&window_start=2022-01-01&window_end=2026-12-11')
    expect(candidate).not.toBeNull()
    expect(candidate!.config).not.toHaveProperty('strategy_id')
  })

  it('from 缺失或非 optimize 入口: 返回 null, 不误驱动其他回测链接', () => {
    expect(optimizeUrlCandidate('/backtest?tab=strategy&symbols=600519.SH&window_start=2022-01-01&window_end=2026-12-11')).toBeNull()
    expect(optimizeUrlCandidate('/backtest?tab=strategy&from=other&symbols=600519.SH&window_start=2022-01-01&window_end=2026-12-11')).toBeNull()
    expect(optimizeUrlCandidate('/backtest?tab=strategy')).toBeNull()
  })

  it('必填项缺失(symbols 或窗口起止): 返回 null, 走默认表单', () => {
    expect(optimizeUrlCandidate('/backtest?from=optimize&window_start=2023-12-14&window_end=2026-12-13')).toBeNull()
    expect(optimizeUrlCandidate('/backtest?from=optimize&symbols=513100.SH&window_end=2026-12-13')).toBeNull()
    expect(optimizeUrlCandidate('/backtest?from=optimize&symbols=513100.SH&window_start=2023-12-14')).toBeNull()
    expect(optimizeUrlCandidate('/backtest?from=optimize&symbols=,&window_start=2023-12-14&window_end=2026-12-13')).toBeNull()
  })

  it('weights 与 symbols 长度不齐: 不给权重指标, 窗口照常回填', () => {
    const candidate = optimizeUrlCandidate('/backtest?from=optimize&symbols=513100.SH,510880.SH&weights=0.6&window_start=2023-12-14&window_end=2026-12-13')
    expect(candidate).not.toBeNull()
    expect(candidate!.metrics).toEqual({})
    expect(candidate!.config.start).toBe('2023-12-14')
  })

  it('weights 含非数字: 该标的不进 metrics, 不产出 NaN', () => {
    const candidate = optimizeUrlCandidate('/backtest?from=optimize&symbols=513100.SH,510880.SH&weights=0.6,abc&window_start=2023-12-14&window_end=2026-12-13')
    expect(candidate!.metrics).toEqual({ '513100.SH': 0.6 })
  })
})
