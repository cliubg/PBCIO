// task-69 验收（规格 ux-dm-v3v4-spec.md §5 用例 8）：
// 注册 /research/status 路由、运行状态导航（Gauge 图标）、数据管理组 5 项。
import { Gauge } from 'lucide-react'
import { expect, it } from 'vitest'
import extension from './extension'

it('用例8 extension 注册 status 路由与运行状态导航', () => {
  const routes = extension.routes ?? []
  const navigation = extension.navigation ?? []
  const route = routes.find(item => item.id === 'status')
  expect(route?.path).toBe('/research/status')
  expect(route?.component).toBeTruthy()

  const nav = navigation.find(item => item.id === 'status')
  expect(nav?.routeId).toBe('status')
  expect(nav?.label).toBe('运行状态')
  expect(nav?.icon).toBe(Gauge)

  const dmIds = ['sources', 'coverage', 'tasks', 'status', 'samples']
  expect(dmIds.every(id => navigation.some(item => item.id === id))).toBe(true)
  expect(navigation.filter(item => dmIds.includes(item.id))).toHaveLength(5)
})
