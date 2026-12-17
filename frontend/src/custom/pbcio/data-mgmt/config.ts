// PBCIO 数据管理页共享配置与时间工具（实现规格 ux-dm-impl-spec.md §3.3/§5）。
// 组件只读 DM，禁止在组件内写回；键名与阈值即验收断言，改动须同步规格与测试。

export const DM = {
  /** 数据源页 / 更新任务页轮询间隔（秒）：GET /sources、/coverage、/jobs 共用。 */
  refresh_interval_sec: 30,
  /** 水位超期阈值（日历日）：today - last_date > stale_warn_days 时标「落后 N 天」。 */
  stale_warn_days: 3,
  /** 当日 API 额度占用预警百分比（提案 6.2-1 字段接入后生效）。 */
  quota_warn_pct: 80,
  /** 作业流汇总窗口（小时），客户端按 created_at 过滤，过滤后 0 行隐藏区块。 */
  jobs_summary_window_h: 24
} as const

/** 计划水位的过期阈值（日历日）：按来源/计划标签声明的周期放宽，避免周度/月末/季末快照被按 3 天误报。
 * siblis 免费层是季度/半年快照（实测最近两次间隔 181 天，最新 2026-09-30）→ 200 天；
 * 标签含「月末」→ 45 天；含「周度」→ 10 天；其余（日度或未写周期）沿用 DM.stale_warn_days。 */
export function planStaleWarnDays(label?: string | null, source?: string | null): number {
  if (source === 'siblis') return 200
  const text = label || ''
  if (text.includes('月末')) return 45
  if (text.includes('周度')) return 10
  return DM.stale_warn_days
}

/** UTC ISO 时间 → +08 展示：2026-12-12T15:59:04Z → 12-12 23:59 (+08)。 */
export function fmtPbcioTime(iso?: string | null): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const local = new Date(at.getTime() + 8 * 3600_000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} (+08)`
}

/** 水位落后天数（日历日差，按本地日历分量计算）；无日期或格式非法返回 null。 */
export function daysBehind(lastDate?: string | null, today: Date = new Date()): number | null {
  if (!lastDate) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(lastDate)
  if (!match) return null
  const last = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  const reference = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const days = Math.round((reference - last) / 86_400_000)
  return Number.isFinite(days) ? days : null
}
