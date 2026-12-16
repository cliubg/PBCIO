// @vitest-environment node
import { expect, it } from 'vitest'
import { WINDOW_POINTS, calendarDayDiff, marketPoints, median, windowStats } from './marketStats'
import type { ResearchRow } from '@/lib/pbcioTypes'

it('窗口口径：121 个日频点（方案第四节固定契约）', () => {
  expect(WINDOW_POINTS).toBe(121)
})

it('marketPoints：日线取 close、序列取 value，按日期排序去重，剔除零值与非法日期', () => {
  const rows: ResearchRow[] = [
    { date: '2026-12-03', close: 102 },
    { date: '2026-12-01', close: 100 },
    { date: '2026-12-02', value: 101 },
    { date: '2026-12-03', close: 103 },
    { date: '2026-12-04', close: 0 },
    { date: '2026-12-05', close: 104.5 },
    { date: 'bad', close: 99 },
  ]
  expect(marketPoints(rows)).toEqual([
    { date: '2026-12-01', value: 100 },
    { date: '2026-12-02', value: 101 },
    { date: '2026-12-03', value: 103 },
    { date: '2026-12-05', value: 104.5 },
  ])
})

it('windowStats：收益=末值/首值-1，波动=日收益样本标准差×√252（分母 n-1）', () => {
  const points = [
    { date: '2026-12-01', value: 100 },
    { date: '2026-12-02', value: 110 },
    { date: '2026-12-03', value: 99 },
  ]
  const stats = windowStats(points, 3)
  expect(stats.available).toBe(true)
  expect(stats.count).toBe(3)
  expect(stats.first).toBe('2026-12-01')
  expect(stats.last).toBe('2026-12-03')
  // 收益 = 99/100 - 1 = -1%
  expect(stats.returnPct).toBeCloseTo(-1, 10)
  // 日收益 [0.10, -0.10]：样本方差 0.02 → 波动 = sqrt(0.02)×√252×100 ≈ 224.499%
  // （若分母用 n 会得到 158.745%，以此锁定 n-1 口径）
  expect(stats.volPct).toBeCloseTo(224.4994, 2)
})

it('windowStats：不足窗口长度不入图（available=false），保留首末日供缺口说明', () => {
  const points = [
    { date: '2026-11-11', value: 2700 },
    { date: '2026-11-12', value: 2710 },
  ]
  const stats = windowStats(points, 121)
  expect(stats.available).toBe(false)
  expect(stats.count).toBe(2)
  expect(stats.first).toBe('2026-11-11')
  expect(stats.last).toBe('2026-11-12')
  expect(stats.returnPct).toBeNull()
  expect(stats.volPct).toBeNull()
})

it('windowStats：只取最近 121 个点计算，更早历史不进入窗口', () => {
  const points = Array.from({ length: 200 }, (_, index) => ({ date: `2026-01-${String(index % 28 + 1).padStart(2, '0')}`, value: 100 + index }))
  const stats = windowStats(points, 121)
  expect(stats.available).toBe(true)
  expect(stats.count).toBe(121)
  // 窗口首点为第 80 个（200-121=79，索引 79 的值 = 179）
  expect(stats.returnPct).toBeCloseTo((299 / 179 - 1) * 100, 6)
})

it('median：偶数项取中间两项均值，空列表返回 null', () => {
  expect(median([1, 2, 3])).toBe(2)
  expect(median([1, 2, 3, 4])).toBe(2.5)
  expect(median([-10.5, -4.12])).toBeCloseTo(-7.31, 10)
  expect(median([])).toBeNull()
})

it('calendarDayDiff：自然日差，非法日期返回 null', () => {
  expect(calendarDayDiff('2026-12-15', '2026-12-07')).toBe(8)
  expect(calendarDayDiff('2026-12-15', '2026-12-15')).toBe(0)
  expect(calendarDayDiff('bad', '2026-12-07')).toBeNull()
})
