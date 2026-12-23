import { describe, expect, it } from 'vitest'
import { PBCIO_GROUPS, PBCIO_NAV_VERSION, pbcioNavigationEntries, pbcioNavLayout, pbcioNavPath } from './pbcioNavigation'
import { navPageIds } from './navLayout'

describe('PBCIO research navigation', () => {
  it('keeps the original pages independently selected instead of collapsing them into the new workbench', () => {
    expect(pbcioNavPath('/financials')).toBe('/financials')
    expect(pbcioNavPath('/indices')).toBe('/research/indices')
    expect(pbcioNavPath('/settings', '?tab=data-sources')).toBe('/research/sources')
    expect(pbcioNavPath('/paper')).toBe('/paper')
  })

  it('presents four primary domains and retains an installed user page', () => {
    const available = ['/', ...PBCIO_GROUPS.flatMap(group => [...group.pages]), '/analysis/user']
    const result = pbcioNavLayout({ v: 1, items: [{ type: 'page', id: '/analysis/user' }] }, available)
    expect(result.items).toHaveLength(4)
    const assets = result.items[1]
    expect(assets.type).toBe('group')
    if (assets.type === 'group') {
      expect(navPageIds(assets)).toContain('/analysis/user')
    }
  })

  it('retains every original registered page exactly once with visible stock and tracking groups', () => {
    const originals = ['/watchlist', '/screener', '/indices', '/data', '/stock-analysis', '/limit-ladder', '/concept-analysis', '/industry-analysis', '/financials', '/regime', '/monitor', '/abnormal', '/lots', '/signals', '/paper', '/review', '/research/engines']
    const ids = ['/', '/market-dashboard', ...PBCIO_GROUPS.flatMap(group => [...group.pages]), ...originals]
    const entries = [...new Set(ids)].map(id => ({ id }))
    expect(pbcioNavigationEntries(entries)).toEqual(entries)
    const tree = pbcioNavLayout({ v: 1, items: entries.map(x => ({ type: 'page' as const, id: x.id })) }, entries.map(x => x.id))
    const pages = tree.items.flatMap(navPageIds)
    for (const id of entries.map(x => x.id)) expect(pages.filter(page => page === id)).toHaveLength(1)
    const stocks = tree.items.flatMap(node => node.type === 'group' ? node.children : []).find(node => node.id === 'group:pbcio-stocks')
    expect(stocks?.type).toBe('group')
    if (stocks) expect(navPageIds(stocks)).toEqual(expect.arrayContaining(['/stock-analysis', '/limit-ladder', '/concept-analysis', '/industry-analysis', '/financials', '/regime']))
  })

  it('task-78 DEV-1: /research/status 归入数据管理组（tasks 与 samples 之间）且 NAV_VERSION 升 4 触发重建', () => {
    expect(PBCIO_NAV_VERSION).toBe('4')
    const data = PBCIO_GROUPS.find(group => group.id === 'group:pbcio-data')
    expect(data).toBeDefined()
    const pages: readonly string[] = data!.pages
    expect(pages.indexOf('/research/status')).toBeGreaterThan(pages.indexOf('/research/tasks'))
    expect(pages.indexOf('/research/status')).toBeLessThan(pages.indexOf('/research/samples'))

    const available = ['/', ...PBCIO_GROUPS.flatMap(group => [...group.pages]), '/analysis/user']
    const tree = pbcioNavLayout({ v: 1, items: [{ type: 'page', id: '/analysis/user' }] }, available)
    const dataGroup = tree.items.find(node => node.id === 'group:pbcio-data')
    expect(dataGroup?.type).toBe('group')
    if (dataGroup?.type === 'group') expect(navPageIds(dataGroup)).toContain('/research/status')
    // 不落自定义研究组：状态页全树只出现一次
    const all = tree.items.flatMap(navPageIds)
    expect(all.filter(id => id === '/research/status')).toHaveLength(1)
  })
})

  it('2026-12-23: AI 工作台作为一级入口排在工作总览之后，且不落入自定义研究组', () => {
    const available = ['/', '/ai-workspace', ...PBCIO_GROUPS.flatMap(group => [...group.pages]), '/analysis/user']
    const tree = pbcioNavLayout({ v: 1, items: [{ type: 'page', id: '/analysis/user' }] }, available)
    expect(tree.items[0]).toEqual({ type: 'page', id: '/' })
    expect(tree.items[1]).toEqual({ type: 'page', id: '/ai-workspace' })
    expect(tree.items.flatMap(navPageIds).filter(id => id === '/ai-workspace')).toHaveLength(1)
  })
