import type { VmEngine } from './vmEngine'

export interface ShellProbeResult {
  status: 'pass' | 'fail' | 'timeout' | 'not-ready'
  detail?: string
}

/**
 * 解析终端原始输入流为命令行历史（处理退格、Ctrl+U、Ctrl+C、CSI 与 SS3 转义）。
 * 纯逻辑类，便于直接单元测试。
 */
export class CommandInputTracker {
  private currentLine = ''
  private history: string[] = []
  private escapeState: 'none' | 'esc' | 'csi' | 'ss3' = 'none'

  feed(data: string): void {
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]
      const code = ch.charCodeAt(0)

      if (this.escapeState === 'esc') {
        if (ch === '[') {
          this.escapeState = 'csi'
        } else if (ch === 'O') {
          this.escapeState = 'ss3'
        } else {
          this.escapeState = 'none'
        }
        continue
      }

      if (this.escapeState === 'ss3') {
        // SS3 (ESC O <char>) 如 Home/End/F1-F4 消耗 1 个尾字节后结束
        this.escapeState = 'none'
        continue
      }

      if (this.escapeState === 'csi') {
        // CSI 序列以 0x40..0x7E 结束
        if (code >= 0x40 && code <= 0x7e) {
          this.escapeState = 'none'
        }
        continue
      }

      if (code === 0x1b) {
        this.escapeState = 'esc'
        continue
      }

      if (ch === '\r' || ch === '\n') {
        const trimmed = this.currentLine.trim()
        if (trimmed) {
          this.history.push(trimmed)
          if (this.history.length > 200) {
            this.history.shift()
          }
        }
        this.currentLine = ''
        continue
      }

      if (code === 0x7f || code === 0x08) {
        this.currentLine = this.currentLine.slice(0, -1)
        continue
      }

      if (code === 0x03 || code === 0x15) {
        this.currentLine = ''
        continue
      }

      if (code >= 0x20) {
        this.currentLine += ch
      }
    }
  }

  recordDirectCommand(command: string): void {
    const lines = command
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
    for (const line of lines) {
      this.history.push(line)
      if (this.history.length > 200) {
        this.history.shift()
      }
    }
  }

  getHistory(): readonly string[] {
    return this.history
  }

  hasMatchingCommand(pattern: RegExp): boolean {
    return this.history.some((cmd) => pattern.test(cmd))
  }

  clearCurrentLine(): void {
    this.currentLine = ''
    this.escapeState = 'none'
  }

  clear(): void {
    this.currentLine = ''
    this.history = []
    this.escapeState = 'none'
  }
}

export interface SetupPhases {
  muteCmd: string
  bodyCmd: string
  unmuteCmd: string
  sentinelCmd: string
}

export function buildSetupPhases(script: string, token: string): SetupPhases {
  const normalized = script.replace(/\r\n/g, '\n').trim()
  return {
    muteCmd: '\x15stty -echo 2>/dev/null\n',
    bodyCmd: `${normalized}\ncd /root\n`,
    unmuteCmd: 'stty echo 2>/dev/null\n',
    sentinelCmd: `printf '\\n__LLB_SETUP_%s__\\n' '${token}'\n`,
  }
}

export function buildSetupPayload(script: string, token: string): string {
  // 拆行先让 stty -echo 立即生效，顶层直接执行 heredoc，再用拆分 printf 输出防回显误匹配的哨兵
  const p = buildSetupPhases(script, token)
  return `${p.muteCmd}${p.bodyCmd}${p.unmuteCmd}${p.sentinelCmd}`
}

export function buildSttyPayload(rows: number, cols: number, token: string): string {
  // 不改变当前工作目录，仅同步 TTY 行列尺寸
  const safeRows = Math.max(12, Math.min(200, Math.floor(rows)))
  const safeCols = Math.max(40, Math.min(300, Math.floor(cols)))
  return `\x15stty rows ${safeRows} cols ${safeCols} 2>/dev/null; printf '\\n__LLB_STTY_%s__\\n' '${token}'\n`
}

export function buildVerifyPayload(shellCommand: string, token: string): string {
  // 拆分的 printf 保证回显文本中绝对不包含 __LLB_V_${token}:PASS:${token}__ 或 :FAIL:
  // 使用换行包裹子 shell，防止校验脚本末行含 # 注释吞掉闭合 ) 导致 ash 卡在续行提示符
  // 将子 shell 从 && 左侧移出，避免 POSIX / BusyBox ash 强制禁用脚本内 set -e
  const normalized = shellCommand.replace(/\r\n/g, '\n').trim()
  return `\x15printf '\\n__LLB_V_%s:' '${token}'; (\n${normalized}\n) >/dev/null 2>&1; [ $? -eq 0 ] && printf 'PASS' || printf 'FAIL'; printf ':%s__\\n' '${token}'\n`
}

export function parseVerifyOutput(output: string, token: string): 'pass' | 'fail' | null {
  if (output.includes(`__LLB_V_${token}:PASS:${token}__`)) return 'pass'
  if (output.includes(`__LLB_V_${token}:FAIL:${token}__`)) return 'fail'
  return null
}

/**
 * 串口静默桥：在不污染用户终端显示的前提下，于真实 VM 中执行场景初始化、窗口尺寸同步和步骤验收。
 */
export class VmBridge {
  private seq = 0
  private readonly vm: VmEngine
  private readonly textEncoder = new TextEncoder()
  readonly tracker = new CommandInputTracker()

  constructor(vm: VmEngine) {
    this.vm = vm
  }

  async sendChunked(payload: string, signal?: { cancelled: boolean }): Promise<void> {
    if (signal?.cancelled) return
    const bytes = this.textEncoder.encode(payload)
    if (bytes.byteLength <= 64) {
      this.vm.sendBytes(bytes)
      return
    }
    const CHUNK_SIZE = 48
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
      if (signal?.cancelled) return
      this.vm.sendBytes(bytes.subarray(offset, offset + CHUNK_SIZE))
      await new Promise((r) => window.setTimeout(r, 6))
    }
  }

  private async waitForMarker(
    sendAction: (signal: { cancelled: boolean }) => Promise<void>,
    expectedMarker: string,
    timeoutMs: number,
    restoreEchoOnTimeout: boolean,
  ): Promise<boolean> {
    return this.vm.runExclusive(async () => {
      if (!this.vm.isReady()) return false
      const decoder = new TextDecoder('utf-8', { fatal: false })
      const signal = { cancelled: false }
      let buffer = ''
      let matched = false
      let timedOut = false
      let finished = false
      let settleTimer: number | undefined

      return new Promise<boolean>((resolve) => {
        const settle = (ok: boolean) => {
          if (finished) return
          finished = true
          signal.cancelled = true
          window.clearTimeout(timer)
          if (settleTimer !== undefined) window.clearTimeout(settleTimer)
          this.vm.setCaptureListener(null)
          resolve(ok)
        }

        const timer = window.setTimeout(() => {
          if (finished || matched || timedOut) return
          timedOut = true
          signal.cancelled = true
          if (this.vm.isReady()) {
            this.tracker.clearCurrentLine()
            this.vm.sendText('\x03')
            if (restoreEchoOnTimeout) {
              this.vm.sendText('\nstty echo 2>/dev/null\n')
            }
          }
          settleTimer = window.setTimeout(() => settle(false), 40)
        }, timeoutMs)

        this.vm.setCaptureListener((byte) => {
          if (matched || finished || timedOut) return
          buffer += decoder.decode(new Uint8Array([byte]), { stream: true })
          if (buffer.length > 16384) buffer = buffer.slice(-4096)
          if (buffer.includes(expectedMarker)) {
            matched = true
            window.clearTimeout(timer)
            // 等 40ms 吸收随后的 shell 提示符后再解除静默（受 matched 护栏保护，仅调度一次）
            settleTimer = window.setTimeout(() => settle(true), 40)
          }
        })

        this.tracker.clearCurrentLine()
        void sendAction(signal)
      })
    })
  }

  private async delayCancellable(ms: number, signal: { cancelled: boolean }): Promise<void> {
    if (signal.cancelled) return
    await new Promise((r) => window.setTimeout(r, ms))
  }

  async runSetup(script: string, timeoutMs = 8000): Promise<boolean> {
    if (!script.trim()) return false
    const token = String(++this.seq)
    const expectedMarker = `__LLB_SETUP_${token}__`
    const phases = buildSetupPhases(script, token)

    // 分阶段隔离 stty termios 切换与主体/哨兵写入，消除实测 20% 的串口丢哨兵竞态
    return this.waitForMarker(
      async (signal) => {
        if (signal.cancelled) return
        this.vm.sendText(phases.muteCmd)
        await this.delayCancellable(55, signal)
        await this.sendChunked(phases.bodyCmd, signal)
        await this.delayCancellable(25, signal)
        if (signal.cancelled) return
        this.vm.sendText(phases.unmuteCmd)
        await this.delayCancellable(35, signal)
        if (signal.cancelled) return
        this.vm.sendText(phases.sentinelCmd)
      },
      expectedMarker,
      timeoutMs,
      true,
    )
  }

  async syncTerminalSize(rows: number, cols: number, timeoutMs = 1800): Promise<boolean> {
    const token = String(++this.seq)
    const expectedMarker = `__LLB_STTY_${token}__`
    const payload = buildSttyPayload(rows, cols, token)
    return this.waitForMarker(
      (signal) => this.sendChunked(payload, signal),
      expectedMarker,
      timeoutMs,
      false,
    )
  }

  async runShellCheck(shellCommand: string, timeoutMs = 3200): Promise<ShellProbeResult> {
    const token = String(++this.seq)
    const payload = buildVerifyPayload(shellCommand, token)

    return this.vm.runExclusive(async () => {
      if (!this.vm.isReady()) {
        return { status: 'not-ready', detail: 'Linux 虚拟机尚未就绪，请稍候片刻再验证。' }
      }
      const decoder = new TextDecoder('utf-8', { fatal: false })
      const signal = { cancelled: false }
      let buffer = ''
      let matched = false
      let timedOut = false
      let finished = false
      let settleTimer: number | undefined

      return new Promise<ShellProbeResult>((resolve) => {
        const settle = (res: ShellProbeResult) => {
          if (finished) return
          finished = true
          signal.cancelled = true
          window.clearTimeout(timer)
          if (settleTimer !== undefined) window.clearTimeout(settleTimer)
          this.vm.setCaptureListener(null)
          resolve(res)
        }

        const timer = window.setTimeout(() => {
          if (finished || matched || timedOut) return
          timedOut = true
          signal.cancelled = true
          if (this.vm.isReady()) {
            this.tracker.clearCurrentLine()
            this.vm.sendText('\x03')
          }
          settleTimer = window.setTimeout(
            () =>
              settle({
                status: 'timeout',
                detail:
                  '终端当前正忙（可能停留在 vi / top / less 或未闭合引号中），请先退出到命令行提示符后再点击验证。',
              }),
            40,
          )
        }, timeoutMs)

        this.vm.setCaptureListener((byte) => {
          if (matched || finished || timedOut) return
          buffer += decoder.decode(new Uint8Array([byte]), { stream: true })
          if (buffer.length > 16384) buffer = buffer.slice(-4096)
          const parsed = parseVerifyOutput(buffer, token)
          if (parsed) {
            matched = true
            window.clearTimeout(timer)
            settleTimer = window.setTimeout(() => settle({ status: parsed }), 50)
          }
        })

        this.tracker.clearCurrentLine()
        void this.sendChunked(payload, signal)
      })
    })
  }
}
