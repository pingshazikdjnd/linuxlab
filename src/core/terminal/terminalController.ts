import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { VmEngine } from '../vm/vmEngine'
import type { VmBridge } from '../vm/vmBridge'

export interface TerminalDimensions {
  rows: number
  cols: number
}

export class TerminalController {
  private static readonly MAX_PENDING_BYTES = 262144
  private static readonly TRIM_TARGET_BYTES = 196608

  private term: Terminal | null = null
  private fitAddon: FitAddon | null = null
  private hostElement: HTMLDivElement | null = null
  private resizeObserver: ResizeObserver | null = null
  private pendingBytes: number[] = []
  private flushScheduled = false
  private decoder = new TextDecoder('utf-8', { fatal: false })
  private fontSize: number
  private readonly vm: VmEngine
  private readonly bridge: VmBridge

  constructor(vm: VmEngine, bridge: VmBridge, initialFontSize = 14) {
    this.vm = vm
    this.bridge = bridge
    this.fontSize = initialFontSize
    this.vm.setOutputListener((byte) => this.enqueueByte(byte))
  }

  private ensureCreated(): void {
    if (this.term && this.hostElement) return

    this.hostElement = document.createElement('div')
    this.hostElement.className = 'terminal-host'

    this.term = new Terminal({
      theme: {
        background: '#0a0d14',
        foreground: '#e2e8f0',
        cursor: '#4ade80',
        cursorAccent: '#0a0d14',
        selectionBackground: 'rgba(56, 189, 248, 0.28)',
        black: '#181e2c',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e2e8f0',
        brightBlack: '#64748b',
        brightRed: '#fca5a5',
        brightGreen: '#86efac',
        brightYellow: '#fde047',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#f8fafc',
      },
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
      fontSize: this.fontSize,
      lineHeight: 1.38,
      cursorBlink: true,
      scrollback: 3000,
      allowProposedApi: true,
    })

    this.fitAddon = new FitAddon()
    this.term.loadAddon(this.fitAddon)
    // 放行 Ctrl/Cmd+K 给全局命令速查抽屉，防止 xterm 发送 \x0b 截断当前行
    this.term.attachCustomKeyEventHandler((ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        return false
      }
      return true
    })
    this.term.onData((data) => {
      if (this.vm.isBusy()) return
      this.bridge.tracker.feed(data)
      this.vm.sendText(data)
    })
  }

  private enqueueByte(byte: number): void {
    this.pendingBytes.push(byte)
    if (this.pendingBytes.length > TerminalController.MAX_PENDING_BYTES) {
      this.pendingBytes = this.pendingBytes.slice(-TerminalController.TRIM_TARGET_BYTES)
      this.decoder = new TextDecoder('utf-8', { fatal: false })
    }
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || !this.term || this.pendingBytes.length === 0) return
    this.flushScheduled = true
    const flush = () => {
      this.flushScheduled = false
      if (!this.term || this.pendingBytes.length === 0) return
      const chunk = new Uint8Array(this.pendingBytes)
      this.pendingBytes = []
      const decoded = this.decoder.decode(chunk, { stream: true })
      if (decoded) {
        this.term.write(decoded)
      }
    }
    if (typeof document !== 'undefined' && document.hidden) {
      window.setTimeout(flush, 250)
    } else {
      window.requestAnimationFrame(flush)
    }
  }

  mount(container: HTMLElement): void {
    this.ensureCreated()
    if (!this.hostElement || !this.term) return

    if (this.hostElement.parentElement !== container) {
      container.innerHTML = ''
      container.appendChild(this.hostElement)
    }

    if (!this.term.element) {
      this.term.open(this.hostElement)
    }

    this.resizeObserver?.disconnect()
    this.resizeObserver = new ResizeObserver(() => {
      this.fit()
    })
    this.resizeObserver.observe(container)

    this.scheduleFlush()
    window.requestAnimationFrame(() => {
      this.fit()
    })
  }

  unmount(): void {
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    if (this.hostElement?.parentElement) {
      this.hostElement.parentElement.removeChild(this.hostElement)
    }
  }

  fit(): void {
    if (!this.fitAddon || !this.term || !this.hostElement?.isConnected) return
    const rect = this.hostElement.getBoundingClientRect()
    if (rect.width < 80 || rect.height < 60) return
    try {
      this.fitAddon.fit()
    } catch {
      // ignore during hidden transition
    }
  }

  getDimensions(): TerminalDimensions {
    return {
      rows: this.term?.rows ?? 24,
      cols: this.term?.cols ?? 80,
    }
  }

  setFontSize(size: number): void {
    const clamped = Math.max(12, Math.min(20, size))
    this.fontSize = clamped
    if (this.term) {
      this.term.options.fontSize = clamped
      this.fit()
    }
  }

  getFontSize(): number {
    return this.fontSize
  }

  write(text: string): void {
    this.term?.write(text)
  }

  writeln(text: string): void {
    this.term?.writeln(text)
  }

  clearScreen(): void {
    if (!this.term) return
    // 仅清前端显示并发送 Ctrl+L 重绘提示符，避免在 vi/less/top 中误注入 "clear\n" 或在探针期串入串口
    this.term.clear()
    if (!this.vm.isBusy()) {
      this.vm.sendText('\x0c')
    }
  }

  resetDisplay(): void {
    this.pendingBytes = []
    this.decoder = new TextDecoder('utf-8', { fatal: false })
    this.term?.reset()
  }

  focus(): void {
    this.term?.focus()
  }

  /**
   * 移动端快捷键栏输入：发送 Esc / Tab / Ctrl+C / 方向键与常用符号到串口
   */
  sendRawInput(seq: string): void {
    if (!seq || !this.vm.isReady() || this.vm.isBusy()) return
    this.bridge.tracker.feed(seq)
    this.vm.sendText(seq)
  }

  /**
   * 演示模式或沙盒预设：通过 VM 串行队列分片发送，防止多条长命令或校验并发交错写入串口
   */
  sendCommand(command: string): void {
    if (!this.vm.isReady() && !this.vm.isPaused()) return
    const normalized = command.replace(/\r\n/g, '\n').trim()
    if (!normalized) return
    this.bridge.tracker.recordDirectCommand(normalized)
    void this.vm.runExclusive(async () => {
      if (!this.vm.isReady()) return
      await this.bridge.sendChunked(`${normalized}\n`)
    })
    this.focus()
  }
}
