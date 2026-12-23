// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BringToWorkspaceButton, workspaceUrlFromContext } from './BringToWorkspaceButton'

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
}))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.navigate.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

function Probe() {
  const location = useLocation()
  return <output>{location.pathname + location.search}</output>
}

it('从资产罗盘页构造带入参数：页面、page_id、快照与目标', () => {
  const url = workspaceUrlFromContext({ page: '总览：资产罗盘', page_id: 'overview.home' }, '/', '?tab=compass&snap=2025-12-31')
  const params = new URL(url, 'http://localhost').searchParams
  expect(params.get('from_page')).toBe('总览：资产罗盘')
  expect(params.get('from_page_id')).toBe('overview.home')
  expect(params.get('snap')).toBe('2025-12-31')
  expect(params.get('goal')).toContain('高胜率高赔率')
})

it('点击按钮把当前页面上下文带入 AI 工作区', async () => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/?tab=compass&snap=2026-12-18']}>
        <BringToWorkspaceButton context={{ page: '总览：资产罗盘', page_id: 'overview.home' }} />
        <Probe />
      </MemoryRouter>,
    )
  })
  const button = host.querySelector('button')!
  expect(button.textContent).toBe('带入 AI 工作区')
  await act(async () => { button.click() })
  expect(mocks.navigate).toHaveBeenCalledTimes(1)
  const url = String(mocks.navigate.mock.calls[0][0])
  expect(url.startsWith('/ai-workspace?')).toBe(true)
  expect(url).toContain('from_page_id=overview.home')
  expect(url).toContain('snap=2026-12-18')
})

it('已在 AI 工作台时不重复渲染带入按钮', async () => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/ai-workspace']}>
        <BringToWorkspaceButton context={{ page: 'AI 工作台', page_id: 'ai.workspace' }} />
      </MemoryRouter>,
    )
  })
  expect(host.querySelector('button')).toBeNull()
})
