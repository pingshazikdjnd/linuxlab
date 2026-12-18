import { encodeDataAttr, decodeDataAttr, escapeHtml } from '../../utils/html'

interface MobileKeyDef {
  label: string
  seq: string
  title: string
  emphasis?: boolean
}

const MOBILE_KEYS: readonly MobileKeyDef[] = [
  { label: 'Esc', seq: '\x1b', title: '退出 vi 插入模式 (Esc)', emphasis: true },
  { label: 'Tab', seq: '\t', title: '命令与路径自动补全 (Tab)', emphasis: true },
  { label: 'Ctrl+C', seq: '\x03', title: '中断当前运行命令 (Ctrl+C)', emphasis: true },
  { label: 'Ctrl+D', seq: '\x04', title: '发送 EOF / 退出子 Shell (Ctrl+D)' },
  { label: '↑', seq: '\x1b[A', title: '上一条历史命令' },
  { label: '↓', seq: '\x1b[B', title: '下一条历史命令' },
  { label: '←', seq: '\x1b[D', title: '光标左移' },
  { label: '→', seq: '\x1b[C', title: '光标右移' },
  { label: '|', seq: '|', title: '管道符 |' },
  { label: '/', seq: '/', title: '路径分隔符 /' },
  { label: '-', seq: '-', title: '参数短横线 -' },
  { label: '~', seq: '~', title: '家目录 ~' },
  { label: '>', seq: '>', title: '输出重定向 >' },
  { label: 'Ctrl+L', seq: '\x0c', title: '重绘终端屏幕 (Ctrl+L)' },
]

/**
 * 窄屏 / 移动端触控终端快捷按键栏：
 * 补齐手机软键盘缺失的 Esc / Tab / Ctrl+C / 方向键与高频 Shell 符号。
 */
export function createMobileKeybar(onKey: (seq: string) => void): HTMLDivElement {
  const bar = document.createElement('div')
  bar.className = 'mobile-keybar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '终端快捷按键')

  bar.innerHTML = MOBILE_KEYS.map(
    (k) =>
      `<button type="button" class="mkey-btn ${k.emphasis ? 'mkey-primary' : ''}" data-seq="${encodeDataAttr(k.seq)}" title="${escapeHtml(k.title)}">${escapeHtml(k.label)}</button>`,
  ).join('')

  // 仅阻止 mousedown 避免点击按钮时夺走 xterm 焦点（不拦截 touchstart 以保留横向平滑滚动）
  bar.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('.mkey-btn')) {
      e.preventDefault()
    }
  })

  bar.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.mkey-btn')
    if (!btn) return
    const seq = decodeDataAttr(btn.dataset.seq)
    if (seq) onKey(seq)
  })

  return bar
}
