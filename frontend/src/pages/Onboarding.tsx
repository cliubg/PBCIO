import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
import {
  Loader2,
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  LineChart,
  Database,
  Code2,
  Sparkles,
  ExternalLink,
  ChevronDown,
} from 'lucide-react'
import { api, pbcioFirstSuccessUrl, PBCIO_SAMPLE_BUNDLE_ID } from '@/lib/api'
import type { SampleObservation } from '@/lib/pbcioTypes'
import { getNavigationEntries } from '@/lib/navigation'
import { pbcioAvailable } from '@/lib/pbcioNavigation'
import { PBCIO_REPOSITORY_URL } from '@/lib/updateCheck'
import { QK } from '@/lib/queryKeys'
import { Logo } from '@/components/Logo'
import { TiveloLicenseNotice } from '@/components/OssLicenseDialog'
import { PROJECT_LICENSE_NAME, PROJECT_LICENSE_TEXT, PROJECT_REPO_URL } from '@/data/ossLicenses'
import { usePageContext } from '@/lib/researchContext'

// ===== 引导页:三步旅程 =====
// 0. 使用须知 → 1. 选研究任务 → 2. 第一个可核对结果(内置样本) → 完成动作接既有 complete 流程
// 视觉壳沿用现状(左标题+三图标、右圆角卡、紫色按钮、进度条),只换内容;
// 免责与许可文本全部保留在第 1 步卡内(许可全文在折叠区)。

const STEPS = ['使用须知', '选研究任务', '第一个可核对结果'] as const

const BRAND = '#8B5CF6'

type TaskSeries = {
  dataset: string
  assetType: string
  symbol: string
  valueField: string
  /** 收益率曲线按期限取一条线(样本每个交易日含 2Y/10Y/30Y 三行) */
  tenor?: string
  /** 价格口径展示:字段缺省时的兜底文案 */
  basisFallback?: string
}

type OnbTask = {
  id: string
  label: string
  /** 一句要解决的问题(视觉标准 §4.3) */
  question: string
  object: string
  series?: TaskSeries
}

/** 六任务卡(视觉标准 §4.3 顺序与口径),样本对象与内置样本包 pbcio-demo-2026-12-01-v1 一一对应。 */
const TASKS: OnbTask[] = [
  {
    id: 'stock', label: '股票研究', question: '这只股票最近走势如何、基本面概况是什么？',
    object: '600519.SH 示例股票',
    series: { dataset: 'daily', assetType: 'stock', symbol: '600519.SH', valueField: 'close' },
  },
  {
    id: 'bond', label: '债券研究', question: '利率处在什么水平、期限曲线是什么形态？',
    object: '美国国债收益率曲线 UST.US',
    series: { dataset: 'yield_curve', assetType: 'bond', symbol: 'UST.US', valueField: 'raw_value_percent', tenor: '10Y', basisFallback: '年化收益率 %' },
  },
  {
    id: 'index', label: '指数研究', question: '这个指数最近表现和估值位置怎样？',
    object: '000300.SH 沪深300 示例指数',
    series: { dataset: 'daily', assetType: 'index', symbol: '000300.SH', valueField: 'close' },
  },
  {
    id: 'fund', label: '公募基金研究', question: '这只基金由谁管理、业绩与持仓如何？',
    object: '110022.OF 示例基金',
    series: { dataset: 'fund_nav', assetType: 'fund', symbol: '110022.OF', valueField: 'unit_nav', basisFallback: 'CNY/份（单位净值）' },
  },
  {
    id: 'fx_commodity', label: '外汇与商品研究', question: '汇率与商品这段时间怎么走？',
    object: '美元兑人民币 DEXCHUS · WTI 原油',
    series: { dataset: 'series', assetType: 'fx', symbol: 'DEXCHUS', valueField: 'value', basisFallback: 'CNY per USD（美元兑人民币）' },
  },
  {
    id: 'ai', label: 'AI 研究', question: 'AI 能基于当前数据回答哪些问题？',
    object: '当前样本页面',
  },
]

/** AI 任务无样本序列,预览可问的问题(与股票样本页快捷问题同口径)。 */
const AI_QUESTION_PREVIEWS = [
  '这段内置演示日线的区间收益和波动是多少？',
  '请解释样本数据的来源、截止日和价格口径。',
  '样本数据能否用于真实投资判断？',
]

export function Onboarding() {
  const navigate = useNavigate()
  // AI P2: 低优先页补 page_id (item 15)
  usePageContext({ page: '新手引导', page_id: 'onboarding.workspace' }, true, 2)
  const qc = useQueryClient()
  const reduceMotion = useReducedMotion()
  const isPBCIO = pbcioAvailable(getNavigationEntries())

  const [step, setStep] = useState(0)
  const [taskId, setTaskId] = useState<string>(TASKS[0].id)
  const task = TASKS.find(item => item.id === taskId) ?? TASKS[0]

  // 完成向导 —— 写后端标记,使守卫放行
  const complete = useMutation({
    mutationFn: async (destination: string) => ({
      destination,
      settings: await api.completeOnboarding(),
    }),
    onSuccess: ({ destination, settings }) => {
      // 用接口返回值同步更新缓存,确保跳转时守卫立即看到 onboarding_completed: true
      // (避免 invalidate 后台重取未返回时, 守卫用旧缓存 false 误重定向回引导页)
      qc.setQueryData(QK.settings, (old: any) =>
        old ? { ...old, onboarding_completed: settings.onboarding_completed } : old,
      )
      qc.invalidateQueries({ queryKey: QK.settings })
      navigate(destination, { replace: true })
    },
    onError: (_error, destination) => {
      // 标记失败不应阻塞用户进入面板,仍放行
      navigate(destination, { replace: true })
    },
  })

  // 事件对象不得当作 destination 传入,一律包一层再调用
  const finish = (destination = '/') => complete.mutate(destination)

  return (
    <div className="relative min-h-full bg-base overflow-hidden flex flex-col">
      {/* 背景光晕 —— 品牌 + 主色渐变 */}
      {step !== 0 && <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -top-40 -left-40 h-[28rem] w-[28rem] rounded-full blur-[120px] opacity-20"
          style={{ background: `radial-gradient(circle, ${BRAND}, transparent 70%)` }}
        />
        <div
          className="absolute -bottom-40 -right-32 h-[26rem] w-[26rem] rounded-full blur-[120px] opacity-15"
          style={{ background: 'radial-gradient(circle, hsl(var(--accent)), transparent 70%)' }}
        />
        {/* 极淡网格底纹 */}
        <div
          className="absolute inset-0 opacity-[0.025]"
          style={{
            backgroundImage:
              'linear-gradient(hsl(var(--fg-primary)) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--fg-primary)) 1px, transparent 1px)',
            backgroundSize: '40px 40px',
          }}
        />
      </div>}

      {/* 顶栏:logo + 进度指示 */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b border-border px-5 py-4 sm:px-8">
        <div className="flex items-center gap-2.5 text-foreground">
          <Logo
            size={24}
            className="shrink-0"
            style={{ color: BRAND }}
          />
          <span className="text-sm font-semibold tracking-tight">{isPBCIO ? 'PBCIO' : 'Tick Stock Panel'}</span>
        </div>
        <ol aria-label="初始设置进度" className="order-last flex w-full items-center gap-2 md:order-none md:w-auto md:gap-3">
          {STEPS.map((label, i) => (
            <li key={label} aria-current={i === step ? 'step' : undefined} className="min-w-0 flex-1 md:w-14 md:flex-none">
              <div aria-hidden="true" className={`h-1 rounded-full ${i <= step ? 'bg-accent' : 'bg-border'}`} />
              <span className={`mt-2 block whitespace-nowrap text-center text-[11px] ${i === step ? 'font-semibold text-foreground' : 'text-secondary'}`}>
                {label}
              </span>
            </li>
          ))}
        </ol>
        <div className="text-right sm:w-[88px]">
          <span className="text-xs text-secondary tabular">
            {Math.min(step + 1, STEPS.length)} / {STEPS.length}
          </span>
        </div>
      </header>

      {/* 步骤内容 */}
      <main className="relative z-10 flex flex-1 items-center justify-center px-5 py-8 sm:px-8 sm:py-12">
        <div className="w-full max-w-5xl">
          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={step === 0 || reduceMotion ? false : { opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: reduceMotion ? 0 : -24 }}
              transition={{ duration: reduceMotion ? 0 : 0.25, ease: [0.16, 1, 0.3, 1] }}
            >
              {step === 0 && <DisclaimerStep isPBCIO={isPBCIO} onNext={() => setStep(1)} />}
              {step === 1 && (
                <TaskSelectStep
                  isPBCIO={isPBCIO}
                  selected={taskId}
                  onSelect={id => setTaskId(id)}
                  onNext={() => setStep(2)}
                  onBack={() => setStep(0)}
                />
              )}
              {step === 2 && (
                <FirstResultStep
                  task={task}
                  onBack={() => setStep(1)}
                  onEnter={() => finish('/')}
                  onSample={() => finish(pbcioFirstSuccessUrl())}
                  onConnectData={() => finish('/settings?tab=data-sources')}
                  pending={complete.isPending}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </div>
  )
}

// ===== 左列(现状视觉,一个像素不改:标题 + 三图标 + 项目链接) =====

function IntroColumn({ isPBCIO }: { isPBCIO: boolean }) {
  return (
    <section aria-labelledby="onboarding-intro-title" className="flex flex-col items-start">
      <h1 id="onboarding-intro-title" className="text-3xl font-semibold leading-snug tracking-tight text-foreground sm:text-4xl sm:leading-snug">
        {isPBCIO ? 'PBCIO' : 'TSP · 智能量化'}<br /><span className="text-violet-700 dark:text-violet-300">{isPBCIO ? '私人银行投研工作台' : '工作台引擎'}</span>
      </h1>
      <p className="mt-5 max-w-md text-sm leading-7 text-secondary">
        {isPBCIO ? '浏览市场、研究各类资产、验证策略，并维护研究所用的数据。' : '接入行情与扩展数据，回测自己的策略，盘后复核结果。'}
      </p>

      <ol aria-label="研究流程" className="mt-6 grid w-full grid-cols-3 gap-3 md:mt-10 md:block md:space-y-6">
        {[
          { icon: Database, title: '接入数据', description: '连接已获授权的数据源，建立研究基础。', tint: 'bg-sky-100 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300' },
          { icon: Code2, title: '定义规则', description: '创建或导入策略，将研究想法转为条件。', tint: 'bg-violet-100 text-violet-700 dark:bg-violet-400/10 dark:text-violet-300' },
          { icon: LineChart, title: '回测验证', description: '检验历史表现，理解结果与局限。', tint: 'bg-teal-100 text-teal-700 dark:bg-teal-400/10 dark:text-teal-300' },
        ].map(({ icon: Icon, title, description, tint }) => (
          <li key={title} className="flex flex-col items-start gap-2 md:flex-row md:gap-3.5">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tint}`}>
              <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <div>
              <h2 className="text-sm font-medium text-foreground">{title}</h2>
              <p className="mt-1 hidden text-sm leading-6 text-secondary md:block">{description}</p>
            </div>
          </li>
        ))}
      </ol>
      <a
        href={isPBCIO ? PBCIO_REPOSITORY_URL : PROJECT_REPO_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-btn text-sm text-violet-700 underline decoration-violet-300 underline-offset-4 transition-colors hover:text-violet-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-4 focus-visible:ring-offset-base dark:text-violet-300 dark:decoration-violet-500/50 dark:hover:text-violet-200 md:mt-8"
      >
        {isPBCIO ? '查看 PBCIO 项目' : '查看引擎源码'}
        <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        <span className="sr-only">（在新标签页打开）</span>
      </a>
    </section>
  )
}

/** 底部操作行:左侧固定风险提示,右侧放本步动作按钮(按钮样式沿用现状紫色主按钮)。 */
function BottomBar({ children }: { children: ReactNode }) {
  return (
    <div className="mt-8 flex flex-col gap-5 border-t border-border pt-6 sm:mt-10 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="max-w-xl text-sm leading-6">
        <p className="font-medium text-amber-800 dark:text-amber-300">独立判断，审慎使用。</p>
        <p className="mt-1 text-secondary">市场有风险，请自行核验数据与结果，并承担决策风险。</p>
      </div>
      {children}
    </div>
  )
}

function NextButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex min-h-12 shrink-0 items-center justify-center gap-3 rounded-xl bg-violet-600 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-violet-700 active:bg-violet-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-4 focus-visible:ring-offset-base disabled:opacity-60"
    >
      {label}
      <ArrowRight aria-hidden="true" className="h-4 w-4" />
    </button>
  )
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-3 h-10 rounded-btn text-sm text-secondary hover:text-foreground transition-colors"
    >
      <ArrowLeft className="h-4 w-4" />
      上一步
    </button>
  )
}

// ===== Step 0: 使用须知 =====
// 免责与许可文本全量保留(许可全文在「查看软件许可」折叠区),只降级排版,不删信息。

function DisclaimerStep({ onNext, isPBCIO }: { onNext: () => void; isPBCIO: boolean }) {
  return (
    <div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-12 lg:gap-16">
        <IntroColumn isPBCIO={isPBCIO} />

        <section aria-labelledby="onboarding-notice-title" className="rounded-2xl border border-violet-200 bg-violet-50/70 p-5 dark:border-violet-400/20 dark:bg-violet-950/30 sm:p-7">
          <h2 id="onboarding-notice-title" className="text-lg font-semibold text-violet-950 dark:text-violet-100">开始前，请了解</h2>
          <dl className="mt-5 divide-y divide-violet-200/70 text-sm dark:divide-violet-400/15 [&_dt]:font-semibold [&_dt]:text-amber-800 dark:[&_dt]:text-amber-300">
            <div className="pb-5">
              <dt>不内置策略</dt>
              <dd className="mt-2 leading-6 text-violet-950/75 dark:text-violet-100/80">
                初次安装的策略库为空，策略由你自行创建或导入。
                第三方策略和 AI 生成内容均需自行审查与验证。
              </dd>
            </div>
            <div className="py-5">
              <dt>不荐股，不预测，不承诺收益</dt>
              <dd className="mt-2 leading-6 text-violet-950/75 dark:text-violet-100/80">
                筛选、评分、监控和 AI 输出仅用于学习与研究，不构成投资建议。
                回测呈现历史表现，不代表未来收益。
              </dd>
            </div>
            <div className="pt-5">
              <dt>软件许可与服务协议</dt>
              <dd className="mt-2 space-y-2 leading-6 text-violet-950/75 dark:text-violet-100/80">
                <p>{isPBCIO ? 'PBCIO' : 'TSP'} 工作台采用 {PROJECT_LICENSE_NAME} 许可。分发副本或实质部分时须保留版权与许可声明。软件按现状提供，不作保证。Tivelo 组件适用各自的许可。</p>
                <p>数据源、插件与模型服务适用各自条款。请取得必要授权，遵守使用范围与访问限制。</p>
              </dd>
            </div>
          </dl>
          <details className="group mt-4">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-btn text-sm font-medium text-violet-700 underline decoration-violet-300 underline-offset-4 transition-colors hover:text-violet-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-4 focus-visible:ring-offset-surface dark:text-violet-300 dark:decoration-violet-500/50 dark:hover:text-violet-200 [&::-webkit-details-marker]:hidden">
              查看软件许可
              <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <div className="mt-3 space-y-4 border-t border-violet-200 pt-4 dark:border-violet-400/15">
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 text-violet-950/75 dark:text-violet-100/80" lang="en">{PROJECT_LICENSE_TEXT}</pre>
              <TiveloLicenseNotice />
            </div>
          </details>
        </section>
      </div>

      <BottomBar>
        <NextButton label="我已了解，继续" onClick={onNext} />
      </BottomBar>
    </div>
  )
}

// ===== Step 1: 选研究任务 =====
// 六任务卡(视觉标准 §4.3):每卡=标题 + 30–60 秒 + 一句要解决的问题 +「使用样本开始」。

function TaskSelectStep({ isPBCIO, selected, onSelect, onNext, onBack }: {
  isPBCIO: boolean
  selected: string
  onSelect: (id: string) => void
  onNext: () => void
  onBack: () => void
}) {
  return (
    <div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-12 lg:gap-16">
        <IntroColumn isPBCIO={isPBCIO} />

        <section aria-labelledby="onboarding-tasks-title" className="rounded-2xl border border-violet-200 bg-violet-50/70 p-5 dark:border-violet-400/20 dark:bg-violet-950/30 sm:p-7">
          <h2 id="onboarding-tasks-title" className="text-lg font-semibold text-violet-950 dark:text-violet-100">先做哪项研究？</h2>
          <p className="mt-2 text-sm leading-6 text-violet-950/75 dark:text-violet-100/80">
            每张卡用内置样本直接出结果，30–60 秒可核对；不需要密钥、不需要联网。
          </p>
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            {TASKS.map(taskItem => {
              const picked = taskItem.id === selected
              return (
                <div
                  key={taskItem.id}
                  className={
                    'flex flex-col items-start gap-1.5 rounded-xl border p-3 transition-colors ' +
                    (picked
                      ? 'border-violet-500 bg-white/80 dark:bg-violet-950/40'
                      : 'border-violet-200/80 bg-white/50 dark:border-violet-400/15 dark:bg-violet-950/20')
                  }
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-violet-950 dark:text-violet-100">{taskItem.label}</span>
                    <span className="shrink-0 rounded-full bg-violet-600/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">约 30–60 秒</span>
                  </div>
                  <p className="text-xs leading-5 text-violet-950/70 dark:text-violet-100/70">{taskItem.question}</p>
                  <button
                    type="button"
                    onClick={() => { onSelect(taskItem.id); onNext() }}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-violet-700 underline decoration-violet-300 underline-offset-2 hover:text-violet-900 dark:text-violet-300 dark:hover:text-violet-200"
                  >
                    使用样本开始
                    <ArrowRight aria-hidden="true" className="h-3 w-3" />
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      </div>

      <BottomBar>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <BackButton onClick={onBack} />
          <NextButton label="继续：看第一个可核对结果" onClick={onNext} />
        </div>
      </BottomBar>
    </div>
  )
}

// ===== Step 2: 第一个可核对结果 =====
// 内置样本直达:四瓷贴(区间/截止日/样本行数/价格口径) + 走势图 +「内置演示数据」徽标常驻。
// 私人密钥与来源配置不进首次门槛:「连接我的数据」只在首成功之后出现。

function SampleSpark({ values }: { values: number[] }) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const points = values
    .map((value, index) => ((index / (values.length - 1)) * 100).toFixed(1) + ',' + (100 - ((value - min) / span) * 100).toFixed(1))
    .join(' ')
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="mt-3 h-24 w-full text-violet-600 dark:text-violet-400" role="img" aria-label="内置样本走势">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function seriesRows(observation: SampleObservation | undefined, series: TaskSeries) {
  const rows = observation?.rows ?? []
  return series.tenor ? rows.filter(row => String((row as Record<string, unknown>).tenor ?? '') === series.tenor) : rows
}

function seriesValues(rows: Record<string, unknown>[], valueField: string): number[] {
  return rows
    .map(row => Number(row[valueField]))
    .filter(value => Number.isFinite(value))
}

function basisText(row: Record<string, unknown> | undefined, series: TaskSeries): string {
  const raw = row?.price_basis
  if (typeof raw === 'string' && raw) return raw === 'synthetic' ? '合成演示价（synthetic）' : raw
  return series.basisFallback ?? '—'
}

function FirstResultStep({ task, onBack, onEnter, onSample, onConnectData, pending }: {
  task: OnbTask
  onBack: () => void
  onEnter: () => void
  onSample: () => void
  onConnectData: () => void
  pending: boolean
}) {
  const series = task.series
  const history = useQuery<SampleObservation>({
    queryKey: QK.pbcioSampleObservations(series?.dataset ?? 'daily', series ? {
      asset_type: series.assetType,
      symbol: series.symbol,
      bundle_id: PBCIO_SAMPLE_BUNDLE_ID,
    } : {}),
    queryFn: () => api.pbcioSampleObservations(series!.dataset, {
      asset_type: series!.assetType,
      symbol: series!.symbol,
      bundle_id: PBCIO_SAMPLE_BUNDLE_ID,
    }),
    enabled: Boolean(series),
    staleTime: 300_000,
    retry: false,
  })

  const rows = series ? seriesRows(history.data, series) : []
  const values = series ? seriesValues(rows as Record<string, unknown>[], series.valueField) : []
  const coverage = history.data?.coverage
  const lastRow = rows.at(-1) as Record<string, unknown> | undefined

  return (
    <div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-12 lg:gap-16">
        <IntroColumn isPBCIO />

        <section aria-labelledby="onboarding-result-title" className="rounded-2xl border border-violet-200 bg-violet-50/70 p-5 dark:border-violet-400/20 dark:bg-violet-950/30 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="onboarding-result-title" className="text-lg font-semibold text-violet-950 dark:text-violet-100">
              第一个可核对结果 · {task.label}
            </h2>
            <span className="rounded-full bg-violet-600/10 px-2 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">内置演示数据</span>
          </div>
          <p className="mt-2 text-xs leading-5 text-violet-950/70 dark:text-violet-100/70">
            {task.object} · 内置样本不是真实行情；无需密钥、无需联网。
          </p>

          {series && (
            <>
              {history.isLoading && (
                <div className="mt-4 flex items-center gap-2 text-xs text-violet-950/70 dark:text-violet-100/70">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在读取内置样本…
                </div>
              )}
              {history.error && (
                <div className="mt-4 flex items-start gap-1.5 rounded-xl border border-violet-300/60 bg-white/60 px-3 py-2 text-xs text-violet-950/80 dark:bg-violet-950/30">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    样本读取失败：{(history.error as Error).message}
                    <button type="button" onClick={() => void history.refetch()} className="ml-2 underline">重试</button>
                  </span>
                </div>
              )}
              {rows.length > 0 && (
                <>
                  <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl border border-violet-200/80 p-2.5">
                      <dt className="text-[10px] text-violet-950/60 dark:text-violet-100/60">样本区间</dt>
                      <dd className="mt-1 text-xs font-semibold tabular-nums text-violet-950 dark:text-violet-100">
                        {String(coverage?.first_date ?? rows[0]?.date ?? '—')} → {String(coverage?.last_date ?? rows.at(-1)?.date ?? '—')}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-violet-200/80 p-2.5">
                      <dt className="text-[10px] text-violet-950/60 dark:text-violet-100/60">数据截止</dt>
                      <dd className="mt-1 text-xs font-semibold tabular-nums text-violet-950 dark:text-violet-100">
                        {String(coverage?.last_date ?? rows.at(-1)?.date ?? '—')}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-violet-200/80 p-2.5">
                      <dt className="text-[10px] text-violet-950/60 dark:text-violet-100/60">样本行数</dt>
                      <dd className="mt-1 text-xs font-semibold tabular-nums text-violet-950 dark:text-violet-100">
                        {coverage?.rows ?? rows.length} 行{series.tenor ? `（${series.tenor}）` : ''}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-violet-200/80 p-2.5">
                      <dt className="text-[10px] text-violet-950/60 dark:text-violet-100/60">价格口径</dt>
                      <dd className="mt-1 text-xs font-semibold text-violet-950 dark:text-violet-100">
                        {basisText(lastRow, series)}
                      </dd>
                    </div>
                  </dl>
                  <SampleSpark values={values} />
                </>
              )}
            </>
          )}

          {!series && (
            <div className="mt-4 space-y-2">
              <p className="text-xs leading-5 text-violet-950/70 dark:text-violet-100/70">
                AI 研究随当前页面出题；首次使用不需要密钥或模型，配置模型后可直接发送。
              </p>
              <ul className="space-y-1.5">
                {AI_QUESTION_PREVIEWS.map(question => (
                  <li key={question} className="rounded-xl border border-violet-200/80 bg-white/50 px-3 py-2 text-xs text-violet-950/80 dark:border-violet-400/15 dark:bg-violet-950/20">
                    {question}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      <BottomBar>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <BackButton onClick={onBack} />
          <button
            type="button"
            onClick={onConnectData}
            disabled={pending}
            className="inline-flex h-10 items-center px-3 rounded-btn text-sm text-secondary hover:text-foreground transition-colors disabled:opacity-60"
          >
            连接我的数据
          </button>
          <button
            type="button"
            onClick={onSample}
            disabled={pending}
            className="inline-flex items-center gap-2 px-4 h-10 rounded-xl border border-accent/40 bg-accent/10 text-sm font-medium text-accent hover:bg-accent/15 disabled:opacity-60 transition-all"
          >
            先看离线样本研究
          </button>
          <button
            type="button"
            onClick={onEnter}
            disabled={pending}
            className="inline-flex items-center gap-2 px-6 h-10 rounded-xl bg-violet-600 text-white text-sm font-semibold shadow-lg shadow-violet-600/20 hover:bg-violet-700 disabled:opacity-60 transition-all"
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {pending ? '正在进入…' : '进入面板'}
          </button>
        </div>
      </BottomBar>
    </div>
  )
}
