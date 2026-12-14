// @vitest-environment jsdom
// task-91 白屏回归: OnboardingGuard 首错放行后, 重取把状态带回 loading 不得重新拦截
// (修复前: Layout 重挂 → refetchOnLoad 重启 settings → 门重关 → 死循环, 整站永久「加载中…」)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

const { useSettingsMock } = vi.hoisted(() => ({ useSettingsMock: vi.fn() }))

vi.mock('@/lib/useSharedQueries', () => ({ useSettings: useSettingsMock }))
vi.mock('@/extensions/registry', () => ({
  finalizeFrontendExtensions: () => {},
  getFrontendExtensionRoutes: () => [],
  getFrontendExtensionLoadErrors: () => [],
}))

import { OnboardingGuard } from './router'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root | null = null

function mount() {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  return () => {
    act(() => { root?.unmount() })
    host.remove()
    root = null
  }
}

function view() {
  return (
    <MemoryRouter>
      <OnboardingGuard>
        <div data-testid="page">PAGE</div>
      </OnboardingGuard>
    </MemoryRouter>
  )
}

async function paint(node = view()) {
  await act(async () => { root?.render(node) })
}

afterEach(() => {
  root?.unmount()
  host?.remove()
  root = null
  vi.clearAllMocks()
})

describe('OnboardingGuard (task-91 白屏回归)', () => {
  it('首次查询进行中显示占位,不放行子树', async () => {
    useSettingsMock.mockReturnValue({ isLoading: true, isError: false, data: undefined })
    const dispose = mount()
    await paint()
    expect(host.textContent).toContain('加载中…')
    expect(host.querySelector('[data-testid="page"]')).toBeNull()
    dispose()
  })

  it('查询出错时按既有意图放行', async () => {
    useSettingsMock.mockReturnValue({ isLoading: false, isError: true, data: undefined })
    const dispose = mount()
    await paint()
    expect(host.querySelector('[data-testid="page"]')).toBeTruthy()
    expect(host.textContent).not.toContain('加载中…')
    dispose()
  })

  it('出错放行后,重取带回 loading 仍继续放行(不死循环)', async () => {
    useSettingsMock.mockReturnValue({ isLoading: false, isError: true, data: undefined })
    const dispose = mount()
    await paint()
    expect(host.querySelector('[data-testid="page"]')).toBeTruthy()

    // Layout 挂载经 refetchOnMount 重启查询: status 回到 pending+fetching
    useSettingsMock.mockReturnValue({ isLoading: true, isError: false, data: undefined })
    await paint()
    expect(host.querySelector('[data-testid="page"]')).toBeTruthy()
    expect(host.textContent).not.toContain('加载中…')
    dispose()
  })
})
