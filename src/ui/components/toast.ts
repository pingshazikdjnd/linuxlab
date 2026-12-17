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

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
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
      if (ok) showToast('已复制到剪贴板', 'success', 1600)
      return ok
    } catch {
      showToast('复制失败，请手动选中复制', 'warn')
      return false
    }
  }
}
