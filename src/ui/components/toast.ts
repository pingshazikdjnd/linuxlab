export type ToastTone = 'info' | 'success' | 'warn' | 'error'

let containerEl: HTMLDivElement | null = null

function ensureContainer(): HTMLDivElement {
  if (containerEl && containerEl.isConnected) return containerEl
  containerEl = document.createElement('div')
  containerEl.className = 'toast-stack'
  containerEl.setAttribute('aria-live', 'polite')
  document.body.appendChild(containerEl)
  return containerEl
}

export function showToast(message: string, tone: ToastTone = 'info', durationMs = 2400): void {
  const stack = ensureContainer()
  const item = document.createElement('div')
  item.className = `toast-item toast-${tone}`
  item.textContent = message
  stack.appendChild(item)

  window.requestAnimationFrame(() => {
    item.classList.add('visible')
  })

  window.setTimeout(() => {
    item.classList.remove('visible')
    window.setTimeout(() => item.remove(), 220)
  }, durationMs)
}

const copiedButtonTimers = new WeakMap<HTMLElement, { timer: number; originalText: string }>()

export function flashCopiedButton(buttonEl: HTMLElement | null | undefined, label = '✓ 已复制'): void {
  if (!buttonEl) return
  const existing = copiedButtonTimers.get(buttonEl)
  const originalText = existing ? existing.originalText : (buttonEl.textContent ?? '复制')
  if (existing) {
    window.clearTimeout(existing.timer)
  }
  buttonEl.textContent = label
  buttonEl.classList.add('is-copied')
  const timer = window.setTimeout(() => {
    buttonEl.textContent = originalText
    buttonEl.classList.remove('is-copied')
    copiedButtonTimers.delete(buttonEl)
  }, 1400)
  copiedButtonTimers.set(buttonEl, { timer, originalText })
}

export async function copyToClipboard(
  text: string,
  buttonEl?: HTMLElement | null,
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    flashCopiedButton(buttonEl)
    showToast('已复制到剪贴板', 'success', 1600)
    return true
  } catch {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const ok = document.execCommand('copy')
      textarea.remove()
      if (ok) {
        flashCopiedButton(buttonEl)
        showToast('已复制到剪贴板', 'success', 1600)
      }
      return ok
    } catch {
      showToast('复制失败，请手动选中复制', 'warn')
      return false
    }
  }
}
