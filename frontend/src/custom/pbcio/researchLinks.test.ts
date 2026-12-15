import { expect, it } from 'vitest'
import { researchLink } from './researchLinks'

it('returns to the proper research object for an index or a fund rather than an A-share stock page', () => {
  const index = new URL(researchLink({ symbol: 'HSI.HK', asset_type: 'index', market: 'HK' }), 'http://localhost')
  expect(index.searchParams.get('tab')).toBe('index')
  expect(index.searchParams.get('market')).toBe('HK')
  expect(researchLink({ symbol: '000001.OF', asset_type: 'fund' })).toBe('/research/funds?symbol=000001.OF')
  expect(researchLink({ symbol: 'DXY', asset_type: 'series' })).toBe('/research/fx?symbol=DXY')
  // 个股研究标签已删除（2026-12-16）：stock 实体不再生成 ?tab=stock，落市场概览。
  const stock = new URL(researchLink({ symbol: '600519.SH', asset_type: 'stock', market: 'CN' }), 'http://localhost')
  expect(stock.pathname).toBe('/research/stocks')
  expect(stock.searchParams.get('tab')).toBe('overview')
  expect(stock.searchParams.get('symbol')).toBe('600519.SH')
})
