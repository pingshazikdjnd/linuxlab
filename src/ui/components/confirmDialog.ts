import { escapeHtml } from '../../utils/html'

export interface ConfirmDialogOptions {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  tone?: 'danger' | 'primary'
}

export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const backdrop = document.createElement('div')
    backdrop.className = 'confirm-backdrop'
    backdrop.innerHTML = `
      <div class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-dialog-title" aria-describedby="confirm-dialog-desc">
        <h3 class="confirm-title" id="confirm-dialog-title">${escapeHtml(options.title)}</h3>
        <p class="confirm-desc" id="confirm-dialog-desc">${escapeHtml(options.message)}</p>
        <div class="confirm-actions">
          <button type="button" class="btn-secondary" data-confirm="cancel">${escapeHtml(options.cancelText ?? '取消')}</button>
          <button type="button" class="${options.tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-confirm="ok">${escapeHtml(options.confirmText ?? '确定')}</button>
        </div>
      </div>
    `

    let settled = false
    const close = (result: boolean) => {
      if (settled) return
      settled = true
      window.removeEventListener('keydown', onKeyDown, true)
      backdrop.remove()
      prevActive?.focus()
      resolve(result)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(false)
      }
    }

    backdrop.addEventListener('click', (e) => {
      const target = e.target as HTMLElement
      if (target === backdrop || target.closest('[data-confirm="cancel"]')) {
        close(false)
      } else if (target.closest('[data-confirm="ok"]')) {
        close(true)
      }
    })

    window.addEventListener('keydown', onKeyDown, true)
    document.body.appendChild(backdrop)

    const cancelBtn = backdrop.querySelector<HTMLButtonElement>('[data-confirm="cancel"]')
    window.requestAnimationFrame(() => {
      cancelBtn?.focus()
    })
  })
}
