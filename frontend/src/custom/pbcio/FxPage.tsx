import { useEffect, useRef, type ReactNode } from 'react'
import './fx.css'

/**
 * PBCIO 私行质感层容器（2026-12-17）。
 * 1) 挂 .pb-fx 作用域，fx.css 的配色/动效只作用于 PBCIO 自建页（个股研究页 Stocks 不包裹）。
 * 2) 首屏之外的卡片在进入视口时渐现（IntersectionObserver；无此 API 的环境直接跳过，内容不受影响）。
 * 动效偏好为 reduced-motion 时不做任何首屏外隐藏。
 */
const CANDIDATES = 'section[aria-label], [data-element="source-card"], .pbcio-metric, .pbcio-records, .pbcio-catalog-list'

export function FxPage({ children }: { children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (typeof IntersectionObserver === 'undefined') return
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const seen = new WeakSet<Element>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('pb-reveal-in')
        observer.unobserve(entry.target)
      }
    }, { rootMargin: '0px 0px -5% 0px', threshold: 0.04 })

    const scan = () => {
      const limit = window.innerHeight * 0.94
      root.querySelectorAll<HTMLElement>(CANDIDATES).forEach(element => {
        if (seen.has(element)) return
        // 折叠的 <details> 内部（如总览「后台管理」里的表格）浏览器不布局，先不挂隐藏类；
        // 展开时由下方 toggle 监听重新扫描，避免展开后表格永远透明。
        if (element.closest('details:not([open])')) return
        seen.add(element)
        if (element.getBoundingClientRect().top > limit) {
          element.classList.add('pb-reveal')
          observer.observe(element)
        }
      })
    }

    scan()
    let queued = 0
    const schedule = () => {
      if (queued) return
      queued = window.requestAnimationFrame(() => {
        queued = 0
        scan()
      })
    }
    const mutation = new MutationObserver(schedule)
    mutation.observe(root, { childList: true, subtree: true })
    root.addEventListener('toggle', schedule, true)
    return () => {
      mutation.disconnect()
      root.removeEventListener('toggle', schedule, true)
      observer.disconnect()
      if (queued) cancelAnimationFrame(queued)
    }
  }, [])

  return <div ref={rootRef} className="pb-fx">{children}</div>
}
