// @vitest-environment jsdom
// 第二轮：公募基金目录概览带（分类分布条 + 可点标签 + 未分类推导）
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FundCatalogOverview } from './FundCatalogOverview'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const COUNTS = [
  { category: '股票型', count: 7648 },
  { category: '混合型', count: 11239 },
  { category: '债券型', count: 8384 },
  { category: '货币型', count: 974 },
  { category: 'REITs', count: 113 },
  { category: '其他', count: 103 },
]

async function render(props: Partial<Parameters<typeof FundCatalogOverview>[0]> = {}) {
  const onSelect = vi.fn()
  await act(async () => {
    root.render(
      <FundCatalogOverview
        total={28560}
        categories={COUNTS}
        activeCategory=""
        filteredTotal={null}
        onSelect={onSelect}
        {...props}
      />,
    )
  })
  return onSelect
}

it('展示真实总数、6 类计数与推导出的未分类，并画分类分布条', async () => {
  await render()
  const text = host.textContent ?? ''
  expect(text).toContain('28,560')
  expect(text).toContain('项已登记基金档案')
  for (const item of COUNTS) expect(text).toContain(item.count.toLocaleString('zh-CN'))
  // 28560 - 28461 = 99
  expect(text).toContain('未分类 99')
  const bar = host.querySelector('.pb-fund-ov-bar')!
  expect(bar.getAttribute('aria-hidden')).toBe('true')
  // 6 类可点色块 + 1 个未分类静态段
  expect(bar.querySelectorAll('.pb-fund-ov-seg').length).toBe(7)
  expect(bar.querySelectorAll('.pb-fund-ov-seg-static').length).toBe(1)
  expect(bar.querySelectorAll('button').length).toBe(0)
})

it('点分类标签或色块回传分类名；再点已选中的回传空串（取消筛选）', async () => {
  const onSelect = await render()
  const bondChip = [...host.querySelectorAll<HTMLButtonElement>('.pb-fund-ov-chip')].find(btn => btn.textContent?.includes('债券型'))!
  expect(bondChip.getAttribute('aria-pressed')).toBe('false')
  await act(async () => bondChip.click())
  expect(onSelect).toHaveBeenLastCalledWith('债券型')

  const onSelect2 = await render({ activeCategory: '债券型' })
  const activeChip = [...host.querySelectorAll<HTMLButtonElement>('.pb-fund-ov-chip')].find(btn => btn.textContent?.includes('债券型'))!
  expect(activeChip.getAttribute('aria-pressed')).toBe('true')
  await act(async () => activeChip.click())
  expect(onSelect2).toHaveBeenLastCalledWith('')
})

it('筛选生效时副文案显示当前筛选数；加载中用骨架；无数据自行隐藏', async () => {
  await render({ filteredTotal: 40 })
  expect(host.textContent).toContain('当前筛选 40 项')

  await render({ loading: true, total: 0 })
  expect(host.querySelector('.pb-fund-ov-loading')).not.toBeNull()
  expect(host.textContent).not.toContain('28,560')

  await render({ total: 0 })
  expect(host.innerHTML).toBe('')
})
