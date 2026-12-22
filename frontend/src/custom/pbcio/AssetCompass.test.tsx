// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AssetCompass } from './AssetCompass'
import compassData from './compassData.json'

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

async function render(path = '/') {
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[path]}><AssetCompass /></MemoryRouter>)
  })
}

it('渲染完整版资产罗盘：标题、11 资产、四象限与五维表', async () => {
  await render()
  expect(host.querySelector('section[aria-label="资产罗盘"]')).not.toBeNull()
  expect(host.textContent).toContain('资产配置胜率赔率四象限')
  expect(host.textContent).not.toContain('待接入')
  for (const name of ['中债综合', '中证转债', '沪深300', '中证500', '中证1000', '中证红利', '恒生指数', '美债', '标普500', '纳斯达克', '黄金']) {
    expect(host.textContent).toContain(name)
  }
  for (const q of ['高胜率高赔率', '高胜率低赔率', '低胜率高赔率', '低胜率低赔率']) expect(host.textContent).toContain(q)
  expect(host.textContent).not.toMatch(/\bM[1-4]\b/)
  const table = host.querySelector('table.pb-cp-table')!
  expect(table.querySelectorAll('tbody tr').length).toBe(11)
  expect(table.querySelectorAll('thead th').length).toBe(11)
  expect(table.textContent).toContain('胜率')
  expect(table.textContent).toContain('赔率')
  expect(table.textContent).toContain('综合')
  const select = host.querySelector('select[aria-label="快照日期"]') as HTMLSelectElement
  expect(select.value).toBe(compassData.cutoff)
  expect(select.options.length).toBe(compassData.snapshots.length)
  expect(host.querySelector('[aria-label="胜率与赔率分布散点图"]')).not.toBeNull()
})

it('切换快照日期：表格与象限随之更新（2025-12-31）', async () => {
  await render('/?snap=2025-12-31')
  const select = host.querySelector('select[aria-label="快照日期"]') as HTMLSelectElement
  expect(select.value).toBe('2025-12-31')
  expect(host.textContent).toContain('五维得分明细（2025-12-31）')
  // 2025-12-31 四象限分布：黄金在 M2（报告 p9 同日）
  const goldRow = [...host.querySelectorAll('table.pb-cp-table tbody tr')].find(row => row.textContent?.includes('黄金'))!
  expect(goldRow.textContent).toContain('高胜率低赔率')
})

it('历史与回测：规则说明、策略回测与收益梯度可见，页面不展示数据说明折叠', async () => {
  await render()
  const text = host.textContent ?? ''
  expect(text).toContain('历史与回测')
  expect(text).toContain('规则一')
  expect(text).toContain('规则二')
  expect(text).toContain('策略调仓回测')
  expect(text).toContain('分组收益梯度')
  expect(text).toContain('分组迁移矩阵')
  expect(text).toContain('A 股市场温度时间带')
  expect(text).toContain('132 期')
  expect(host.querySelector('details.pb-cp-details')).toBeNull()
})

it('散点悬浮浮窗：显示资产五维得分与口径说明', async () => {
  await render()
  const points = host.querySelectorAll('g.pb-cp-pt')
  expect(points.length).toBe(11)
  await act(async () => {
    points[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  const tip = host.querySelector('[role="tooltip"]')
  expect(tip).not.toBeNull()
  expect(tip!.textContent).toContain('胜率')
  expect(tip!.textContent).toContain('赔率')
  expect(tip!.textContent).toContain('动量')
  expect(tip!.textContent).toContain('数据截至')
  await act(async () => {
    points[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  })
  expect(host.querySelector('[role="tooltip"]')).toBeNull()
})

it('历史与回测：迁移窗口可切换，温度时间带与 132 期一致', async () => {
  await render()
  const rows = host.querySelectorAll('.pb-cp-rrow .pb-cp-ribbon i')
  expect(rows.length).toBe(4 * compassData.temperature.length)
  const btns = [...host.querySelectorAll('.pb-cp-migbtns button')] as HTMLButtonElement[]
  expect(btns.map(b => b.textContent)).toEqual(['1 个月', '3 个月', '6 个月', '12 个月'])
  await act(async () => { btns[3].click() })
  expect(btns[3].className).toContain('is-on')
  const heat = host.querySelector('table.pb-cp-heat')!
  expect(heat.querySelectorAll('tbody tr').length).toBe(4)
  expect(heat.textContent).toMatch(/\d+\.\d/)
})
