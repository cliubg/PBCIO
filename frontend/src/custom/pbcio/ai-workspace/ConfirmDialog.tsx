import { useEffect } from 'react'

export function ConfirmDialog({
  open,
  title,
  description,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: string
  busy?: boolean
  error?: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, busy, onCancel])
  if (!open) return null
  return (
    <div className="pb-aw-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}>
      <div className="pb-aw-modal pb-aw-confirm" role="dialog" aria-modal="true" aria-label="保存确认">
        <h2>{title}</h2>
        <p>{description}</p>
        {error && <p className="pb-aw-form-error" role="alert">{error}</p>}
        <div className="pb-aw-btn-row">
          <button type="button" className="pb-aw-btn" onClick={onCancel} disabled={busy}>取消</button>
          <button type="button" className="pb-aw-btn primary" onClick={onConfirm} disabled={busy}>{busy ? '正在保存…' : '确认保存'}</button>
        </div>
      </div>
    </div>
  )
}
