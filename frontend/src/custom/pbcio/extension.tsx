import { lazy, type ComponentType } from 'react'
import { FxPage } from './FxPage'
import { BarChart3, Landmark, Coins, ArrowLeftRight, Layers, Workflow, Activity, Database, History, Cable, FlaskConical, Target, Gauge, Sparkles } from 'lucide-react'
import type { FrontendExtension } from '@/extensions/types'

const Stocks = lazy(() => import('./Stocks').then(module => ({ default: module.Stocks })))
const IndexResearch = lazy(() => import('./Stocks').then(module => ({ default: module.IndexResearch })))
const Assets = lazy(() => import('./Assets').then(module => ({ default: module.Assets })))
const Funds = lazy(() => import('./Funds').then(module => ({ default: module.Funds })))
const Strategies = lazy(() => import('./Strategies').then(module => ({ default: module.Strategies })))
const Tracking = lazy(() => import('./Strategies').then(module => ({ default: module.Tracking })))
const Sources = lazy(() => import('./Data').then(module => ({ default: module.Sources })))
const Coverage = lazy(() => import('./Data').then(module => ({ default: module.Coverage })))
const Tasks = lazy(() => import('./Data').then(module => ({ default: module.Tasks })))
const Status = lazy(() => import('./Data').then(module => ({ default: module.Status })))
const SampleData = lazy(() => import('./SampleData').then(module => ({ default: module.SampleData })))
const SourceDetail = lazy(() => import('./SourceDetail').then(module => ({ default: module.SourceDetail })))
const NativeResearchSourceDetail = lazy(() => import('./SourceDetail').then(module => ({ default: module.NativeResearchSourceDetail })))
const Optimize = lazy(() => import('./Optimize').then(module => ({ default: module.Optimize })))
const AiWorkspace = lazy(() => import('./AiWorkspace').then(module => ({ default: module.AiWorkspace })))

// 私行质感层（2026-12-17）：PBCIO 自建页统一包一层动效/配色作用域。
// 个股研究页（stocks）与指数研究页（indices，同属 Stocks.tsx 红线）不包裹、不动。
function withFx(Page: ComponentType) {
  return function FxRoute() {
    return <FxPage><Page /></FxPage>
  }
}

const extension: FrontendExtension = {
  id: 'pbcio.research',
  apiVersion: 1,
  routes: [
    { id: 'stocks', path: '/research/stocks', component: Stocks },
    { id: 'indices', path: '/research/indices', component: IndexResearch },
    { id: 'bonds', path: '/research/bonds', component: withFx(Assets) },
    { id: 'fx', path: '/research/fx', component: withFx(Assets) },
    { id: 'commodities', path: '/research/commodities', component: withFx(Assets) },
    { id: 'funds', path: '/research/funds', component: withFx(Funds) },
    { id: 'ai-workspace', path: '/ai-workspace', component: withFx(AiWorkspace) },
    { id: 'strategies', path: '/research/strategies', component: withFx(Strategies) },
    { id: 'optimize', path: '/research/optimize', component: withFx(Optimize) },
    { id: 'tracking', path: '/research/tracking', component: withFx(Tracking) },
    { id: 'sources', path: '/research/sources', component: withFx(Sources) },
    { id: 'coverage', path: '/research/coverage', component: withFx(Coverage) },
    { id: 'tasks', path: '/research/tasks', component: withFx(Tasks) },
    { id: 'status', path: '/research/status', component: withFx(Status) },
    { id: 'samples', path: '/research/samples', component: withFx(SampleData) },
  ],
  navigation: [
    { id: 'ai-workspace', routeId: 'ai-workspace', label: 'AI 工作台', icon: Sparkles, order: 0 },
    { id: 'stocks', routeId: 'stocks', label: '股票', icon: BarChart3 },
    { id: 'bonds', routeId: 'bonds', label: '债券', icon: Landmark },
    { id: 'fx', routeId: 'fx', label: '外汇', icon: ArrowLeftRight },
    { id: 'commodities', routeId: 'commodities', label: '商品', icon: Coins },
    { id: 'funds', routeId: 'funds', label: '公募基金', icon: Layers },
    { id: 'strategies', routeId: 'strategies', label: '策略库', icon: Workflow },
    { id: 'optimize', routeId: 'optimize', label: '组合优化', icon: Target },
    { id: 'tracking', routeId: 'tracking', label: '跟踪监控', icon: Activity },
    { id: 'sources', routeId: 'sources', label: '数据源', icon: Cable },
    { id: 'coverage', routeId: 'coverage', label: '数据覆盖', icon: Database },
    { id: 'tasks', routeId: 'tasks', label: '更新任务', icon: History },
    { id: 'status', routeId: 'status', label: '运行状态', icon: Gauge },
    { id: 'samples', routeId: 'samples', label: '样例数据', icon: FlaskConical },
  ],
  slots: [{
    name: 'settings.data-sources.detail', id: 'research-source-details', order: 30,
    component: SourceDetail,
  }, {
    name: 'settings.data-sources.detail-actions', id: 'native-research-source-details', order: 30,
    component: NativeResearchSourceDetail,
  }],
}

export default extension
