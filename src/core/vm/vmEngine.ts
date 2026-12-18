import * as fzstd from 'fzstd'
import {
  resolveAssetUrl,
  resolveBootOptions,
  type VmBootOptions,
  type VmProfile,
} from '../../config/vmProfiles'
import type { V86Config, V86Instance, VmStatusEvent } from './types'

type StatusListener = (status: VmStatusEvent) => void
type ByteListener = (byte: number) => void

const SNAPSHOT_IDLE_TIMEOUT_MS = 30_000
const SNAPSHOT_MAX_TIMEOUT_MS = 180_000
const RESTORE_IDLE_TIMEOUT_MS = 45_000
const RESTORE_MAX_TIMEOUT_MS = 180_000
const COLD_BOOT_IDLE_TIMEOUT_MS = 90_000
const COLD_BOOT_MAX_TIMEOUT_MS = 240_000

function formatMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

function toExactArrayBuffer(view: Uint8Array): ArrayBuffer {
  if (
    view.buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer
  }
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return copy.buffer
}

export class VmEngine {
  private emulator: V86Instance | null = null
  private bootPromise: Promise<void> | null = null
  private cleanStateBuffer: ArrayBuffer | null = null
  private status: VmStatusEvent = { kind: 'idle', message: '未启动' }
  private bootOptions: VmBootOptions
  private statusListeners = new Set<StatusListener>()
  private outputListener: ByteListener | null = null
  private captureListener: ByteListener | null = null
  private textEncoder = new TextEncoder()
  private libLoadPromise: Promise<void> | null = null
  private opChain: Promise<unknown> = Promise.resolve()
  private exclusiveCount = 0
  private paused = false
  private wantPaused = false
  private pauseSeq = 0
  private activeContextId: string | null = null

  constructor(options?: VmBootOptions) {
    this.bootOptions = options ?? resolveBootOptions()
  }

  getActiveContextId(): string | null {
    return this.activeContextId
  }

  setActiveContextId(contextId: string | null): void {
    this.activeContextId = contextId
  }

  getProfile(): VmProfile {
    return this.bootOptions.profile
  }

  getStatus(): VmStatusEvent {
    return this.status
  }

  isReady(): boolean {
    return this.status.kind === 'ready' && this.emulator !== null && !this.paused
  }

  isPaused(): boolean {
    return this.paused && this.emulator !== null
  }

  /**
   * 当正在执行串口捕获（setup/stty/verify）或处于串行队列操作中时返回 true。
   * 用于区分“正忙于操作”与“error / idle / paused 非就绪态”。
   */
  isOperationInProgress(): boolean {
    return this.captureListener !== null || this.exclusiveCount > 0
  }

  /**
   * 当 VM 尚未就绪或正处于静默串口探针（setup/stty/verify）占用期时返回 true，
   * 用于屏蔽交互键盘输入，避免撕裂分片串口脚本或残留 stty -echo。
   */
  isBusy(): boolean {
    return !this.isReady() || this.isOperationInProgress()
  }

  hasEmulator(): boolean {
    return this.emulator !== null && this.status.kind !== 'error'
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    listener(this.status)
    return () => this.statusListeners.delete(listener)
  }

  setOutputListener(listener: ByteListener | null): void {
    this.outputListener = listener
  }

  setCaptureListener(listener: ByteListener | null): void {
    this.captureListener = listener
  }

  private emitStatus(next: VmStatusEvent): void {
    this.status = next.notice
      ? { kind: next.kind, message: next.message, progress: next.progress }
      : next
    for (const listener of this.statusListeners) {
      listener(next)
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const wrapped = async (): Promise<T> => {
      this.exclusiveCount++
      try {
        return await task()
      } finally {
        this.exclusiveCount--
      }
    }
    const run = this.opChain.then(wrapped, wrapped)
    this.opChain = run.catch(() => undefined)
    return run
  }

  private ensureV86Script(): Promise<void> {
    if (typeof window.V86 === 'function') return Promise.resolve()
    if (this.libLoadPromise) return this.libLoadPromise

    const libUrl = resolveAssetUrl(this.bootOptions.profile.libPath)
    this.libLoadPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = libUrl
      script.async = true
      script.onload = () => {
        if (typeof window.V86 === 'function') {
          resolve()
        } else {
          this.libLoadPromise = null
          reject(new Error(`已加载 ${libUrl}，但全局 window.V86 未定义`))
        }
      }
      script.onerror = () => {
        this.libLoadPromise = null
        reject(new Error(`无法加载虚拟化引擎脚本：${libUrl}`))
      }
      document.head.appendChild(script)
    })

    return this.libLoadPromise
  }

  private async fetchAndDecodeSnapshot(
    url: string,
    idleTimeoutMs = SNAPSHOT_IDLE_TIMEOUT_MS,
    maxTimeoutMs = SNAPSHOT_MAX_TIMEOUT_MS,
  ): Promise<ArrayBuffer> {
    this.emitStatus({ kind: 'loading', message: '正在下载系统快照…', progress: 0 })
    const controller = new AbortController()
    let abortReason: string | null = null
    let idleTimer: number | undefined
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    let rejectOnAbort: ((err: Error) => void) | null = null
    const abortPromise = new Promise<never>((_resolve, reject) => {
      rejectOnAbort = reject
    })
    abortPromise.catch(() => {})

    const triggerAbort = (reason: string) => {
      if (abortReason) return
      abortReason = reason
      rejectOnAbort?.(new Error(reason))
      controller.abort(new Error(reason))
      if (reader) {
        void reader.cancel().catch(() => {})
      }
    }

    const resetIdleTimer = () => {
      if (idleTimer !== undefined) window.clearTimeout(idleTimer)
      idleTimer = window.setTimeout(() => {
        triggerAbort('快照下载超时（网络长时间无响应）')
      }, idleTimeoutMs)
    }

    const maxTimer = window.setTimeout(() => {
      triggerAbort('快照下载耗时过长（当前网络过慢）')
    }, maxTimeoutMs)

    resetIdleTimer()

    try {
      const res = await Promise.race([fetch(url, { signal: controller.signal }), abortPromise])
      if (!res.ok) {
        throw new Error(`快照下载失败（HTTP ${res.status}）`)
      }
      resetIdleTimer()

      const totalHeader = res.headers.get('content-length')
      const total = totalHeader ? Number.parseInt(totalHeader, 10) : 0
      let bytes: Uint8Array

      if (res.body && typeof res.body.getReader === 'function') {
        reader = res.body.getReader()
        const chunks: Uint8Array[] = []
        let loaded = 0
        let lastPct = -1
        let lastEmitLoaded = 0

        while (true) {
          const { done, value } = await Promise.race([reader.read(), abortPromise])
          if (done) break
          if (value && value.byteLength > 0) {
            resetIdleTimer()
            chunks.push(value)
            loaded += value.byteLength

            if (total > 0) {
              const pct = Math.min(95, Math.round((loaded / total) * 95))
              if (pct !== lastPct || loaded - lastEmitLoaded >= 256 * 1024) {
                lastPct = pct
                lastEmitLoaded = loaded
                this.emitStatus({
                  kind: 'loading',
                  message: `正在下载系统快照 ${pct}%（${formatMB(loaded)}/${formatMB(total)} MB）`,
                  progress: pct,
                })
              }
            } else if (loaded - lastEmitLoaded >= 256 * 1024) {
              lastEmitLoaded = loaded
              this.emitStatus({
                kind: 'loading',
                message: `正在下载系统快照 ${formatMB(loaded)} MB…`,
                progress: 50,
              })
            }
          }
        }
        reader = null
        bytes = new Uint8Array(loaded)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
      } else {
        bytes = new Uint8Array(await res.arrayBuffer())
      }

      if (idleTimer !== undefined) {
        window.clearTimeout(idleTimer)
        idleTimer = undefined
      }
      if (abortReason) {
        throw new Error(abortReason)
      }

      if (url.endsWith('.zst')) {
        this.emitStatus({ kind: 'loading', message: '正在解压系统内存快照…', progress: 96 })
        // 让出一帧给 UI 渲染进度文案
        await new Promise((r) => setTimeout(r, 16))
        const raw = fzstd.decompress(bytes)
        return toExactArrayBuffer(raw)
      }

      return toExactArrayBuffer(bytes)
    } catch (err) {
      if (reader) {
        void reader.cancel().catch(() => {})
      }
      if (abortReason) {
        throw new Error(abortReason)
      }
      throw err
    } finally {
      if (idleTimer !== undefined) window.clearTimeout(idleTimer)
      window.clearTimeout(maxTimer)
    }
  }

  private async bootInternal(): Promise<void> {
    if (this.isReady()) return
    if (this.paused && this.emulator) {
      await this.resumeInternal()
      return
    }
    const { profile, useSnapshot } = this.bootOptions
    try {
      this.emitStatus({ kind: 'loading', message: '正在初始化虚拟化引擎…', progress: 5 })
      await this.ensureV86Script()

      let snapshotReady = false
      if (useSnapshot) {
        const snapshotUrl = resolveAssetUrl(profile.snapshotPath)
        try {
          if (!this.cleanStateBuffer) {
            this.cleanStateBuffer = await this.fetchAndDecodeSnapshot(snapshotUrl)
          }
          snapshotReady = true
        } catch (snapshotErr) {
          const reason = snapshotErr instanceof Error ? snapshotErr.message : String(snapshotErr)
          console.warn('[VmEngine] 快照加载失败，自动降级为 ISO 冷启动:', snapshotErr)
          this.cleanStateBuffer = null
          snapshotReady = false
          this.emitStatus({
            kind: 'loading',
            message: '快照不可用，正在切换冷启动…',
            progress: 15,
            notice: `快照加载失败（${reason}），正在自动切换为 ISO 冷启动…`,
          })
        }
      }

      if (snapshotReady) {
        try {
          await this.bootEmulator(true)
        } catch (restoreErr) {
          const reason = restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
          console.warn('[VmEngine] 快照恢复失败，自动降级为 ISO 冷启动:', restoreErr)
          this.cleanStateBuffer = null
          this.emitStatus({
            kind: 'loading',
            message: '快照恢复失败，正在切换冷启动…',
            progress: 20,
            notice: `快照恢复失败（${reason}），正在自动切换为 ISO 冷启动…`,
          })
          await this.bootEmulator(false)
        }
      } else {
        await this.bootEmulator(false)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.emitStatus({ kind: 'error', message: `虚拟机启动失败：${msg}` })
      throw err
    }
  }

  async ensureBooted(): Promise<void> {
    this.wantPaused = false
    this.pauseSeq++
    if (this.isReady() && !this.isOperationInProgress()) return
    if (this.bootPromise) return this.bootPromise

    const run = this.enqueue(async () => {
      if (this.isReady()) return
      if (this.paused && this.emulator) {
        await this.resumeInternal()
        return
      }
      await this.bootInternal()
    }).finally(() => {
      if (this.bootPromise === run) {
        this.bootPromise = null
      }
    })

    this.bootPromise = run
    return run
  }

  private async bootEmulator(useSnapshotBuffer: boolean): Promise<void> {
    const { profile } = this.bootOptions
    const V86Ctor = window.V86
    if (!V86Ctor) {
      throw new Error('window.V86 不可用')
    }

    const hiddenScreen = document.createElement('div')
    hiddenScreen.style.display = 'none'

    const baseConfig: V86Config = {
      wasm_path: resolveAssetUrl(profile.wasmPath),
      memory_size: profile.memoryMB * 1024 * 1024,
      vga_memory_size: profile.vgaMemoryMB * 1024 * 1024,
      screen_container: hiddenScreen,
      autostart: true,
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true,
    }

    const config: V86Config =
      useSnapshotBuffer && this.cleanStateBuffer
        ? {
            ...baseConfig,
            initial_state: { buffer: this.cleanStateBuffer.slice(0) },
          }
        : {
            ...baseConfig,
            bios: { url: resolveAssetUrl(profile.biosPath) },
            vga_bios: { url: resolveAssetUrl(profile.vgaBiosPath) },
            cdrom: { url: resolveAssetUrl(profile.cdromPath) },
          }

    this.emitStatus({
      kind: 'booting',
      message: useSnapshotBuffer ? '正在恢复 Linux 内存状态…' : '正在冷启动 Linux 内核（约 5–8 秒）…',
      progress: 98,
    })

    const emulator = new V86Ctor(config)
    this.emulator = emulator

    emulator.add_listener('serial0-output-byte', (byte: number) => {
      if (this.captureListener) {
        this.captureListener(byte)
      } else if (this.outputListener) {
        this.outputListener(byte)
      }
    })

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let activityTimer: number | undefined
      let maxTimer: number | undefined
      const pendingTimers: number[] = []
      let onBootByte: ((byte: number) => void) | null = null
      let onReady: (() => void) | null = null
      let onLoaded: (() => void) | null = null
      let onDownloadError: ((e: { file_name?: string }) => void) | null = null
      let lastDownloadingFile: string | null = null
      let filesLoaded = false
      let hasSerialOutput = false

      const idleLimitMs = useSnapshotBuffer ? RESTORE_IDLE_TIMEOUT_MS : COLD_BOOT_IDLE_TIMEOUT_MS
      const maxLimitMs = useSnapshotBuffer ? RESTORE_MAX_TIMEOUT_MS : COLD_BOOT_MAX_TIMEOUT_MS

      const buildTimeoutError = (): Error => {
        if (lastDownloadingFile) {
          return new Error(`加载 ${lastDownloadingFile} 超时（网络较慢或连接中断）`)
        }
        if (useSnapshotBuffer) {
          return new Error('快照恢复超时')
        }
        if (!filesLoaded && !hasSerialOutput) {
          return new Error('加载虚拟机镜像资源超时（网络较慢或连接中断）')
        }
        return new Error('冷启动等待登录超时')
      }

      const resetActivityTimer = () => {
        if (settled) return
        if (activityTimer !== undefined) window.clearTimeout(activityTimer)
        activityTimer = window.setTimeout(() => {
          finish(buildTimeoutError())
        }, idleLimitMs)
      }

      const schedule = (fn: () => void, ms: number): void => {
        const id = window.setTimeout(() => {
          if (settled) return
          fn()
        }, ms)
        pendingTimers.push(id)
      }

      const cleanupEmulator = () => {
        if (activityTimer !== undefined) window.clearTimeout(activityTimer)
        if (maxTimer !== undefined) window.clearTimeout(maxTimer)
        for (const id of pendingTimers) window.clearTimeout(id)
        pendingTimers.length = 0
        if (onBootByte) emulator.remove_listener('serial0-output-byte', onBootByte)
        if (onReady) emulator.remove_listener('emulator-ready', onReady)
        if (onLoaded) emulator.remove_listener('emulator-loaded', onLoaded)
        if (onDownloadError) emulator.remove_listener('download-error', onDownloadError)
        emulator.remove_listener('download-progress', onDownloadProgress)
      }

      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        cleanupEmulator()
        if (err) {
          if (this.emulator === emulator) {
            this.emulator = null
          }
          try {
            if (typeof emulator.destroy === 'function') {
              void emulator.destroy()
            } else {
              void emulator.stop()
            }
          } catch {
            // ignore cleanup errors
          }
          reject(err)
        } else {
          resolve()
        }
      }

      const onDownloadProgress = (e: {
        file_name?: string
        lengthComputable?: boolean
        loaded?: number
        total?: number
      }) => {
        if (settled || this.emulator !== emulator || this.isReady() || this.paused) return
        const name = (e.file_name || '镜像').split('/').pop() || '镜像'
        lastDownloadingFile = name
        resetActivityTimer()
        if (e.lengthComputable && e.total && e.loaded !== undefined) {
          const pct = Math.min(99, Math.round((e.loaded / e.total) * 100))
          this.emitStatus({ kind: 'loading', message: `正在加载 ${name} ${pct}%`, progress: pct })
        } else {
          this.emitStatus({ kind: 'loading', message: `正在加载 ${name}…` })
        }
      }
      emulator.add_listener('download-progress', onDownloadProgress)

      onLoaded = () => {
        if (settled) return
        filesLoaded = true
        lastDownloadingFile = null
        resetActivityTimer()
      }
      emulator.add_listener('emulator-loaded', onLoaded)

      onDownloadError = (e: { file_name?: string }) => {
        finish(new Error(`加载 ${e.file_name || '镜像'} 失败`))
      }
      emulator.add_listener('download-error', onDownloadError)

      resetActivityTimer()
      maxTimer = window.setTimeout(() => {
        finish(buildTimeoutError())
      }, maxLimitMs)

      if (useSnapshotBuffer) {
        onReady = () => {
          if (activityTimer !== undefined) window.clearTimeout(activityTimer)
          if (maxTimer !== undefined) window.clearTimeout(maxTimer)
          // 留 140ms 让刚恢复的 v86 CPU 与 16550 串口 IRQ 完成首个事件循环再允许写入命令
          schedule(() => {
            this.emitStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
            finish()
          }, 140)
        }
        emulator.add_listener('emulator-ready', onReady)
      } else {
        let bootBuffer = ''
        let loggedIn = false

        onBootByte = (byte: number) => {
          if (loggedIn || settled) return
          if (!hasSerialOutput) {
            hasSerialOutput = true
            filesLoaded = true
            lastDownloadingFile = null
            resetActivityTimer()
          }
          bootBuffer += String.fromCharCode(byte)
          if (bootBuffer.length > 4096) bootBuffer = bootBuffer.slice(-512)
          const clean = bootBuffer.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
          if (/login:\s*$/.test(clean)) {
            loggedIn = true
            bootBuffer = ''
            if (activityTimer !== undefined) window.clearTimeout(activityTimer)
            if (maxTimer !== undefined) window.clearTimeout(maxTimer)
            if (onBootByte) emulator.remove_listener('serial0-output-byte', onBootByte)
            schedule(() => {
              this.sendText(`${profile.defaultUser}\n`)
              schedule(() => {
                this.sendText('clear\n')
                schedule(() => {
                  void (async () => {
                    if (settled) return
                    // 在对外宣告 ready 之前保存真正干净的初始内存快照，避免混入首关 setup 脏状态
                    if (!this.cleanStateBuffer) {
                      try {
                        this.emitStatus({ kind: 'booting', message: '正在缓存干净基线状态…', progress: 99 })
                        this.cleanStateBuffer = await emulator.save_state()
                      } catch (saveErr) {
                        console.warn('[VmEngine] 冷启动基线快照保存失败:', saveErr)
                      }
                    }
                    if (settled) return
                    this.emitStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
                    finish()
                  })()
                }, 1200)
              }, 900)
            }, 120)
          }
        }
        emulator.add_listener('serial0-output-byte', onBootByte)
      }
    })
  }

  async reset(): Promise<boolean> {
    this.wantPaused = false
    this.pauseSeq++
    return this.enqueue(async () => {
      this.activeContextId = null
      this.wantPaused = false
      this.pauseSeq++
      if (!this.emulator) {
        this.paused = false
        try {
          await this.bootInternal()
          return this.isReady()
        } catch {
          return false
        }
      }
      this.emitStatus({ kind: 'resetting', message: '正在重置 Linux 环境…' })
      try {
        if (!this.cleanStateBuffer) {
          const broken = this.emulator
          this.emulator = null
          this.bootPromise = null
          this.paused = false
          try {
            if (typeof broken.destroy === 'function') await broken.destroy()
            else await broken.stop()
          } catch {
            // ignore
          }
          await this.bootEmulator(false)
          return this.isReady()
        }
        await this.emulator.stop()
        await this.emulator.restore_state(this.cleanStateBuffer.slice(0))
        await this.emulator.run()
        this.paused = false
        await new Promise((r) => window.setTimeout(r, 80))
        this.emitStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
        return true
      } catch (err) {
        console.error('[VmEngine] 环境重置失败:', err)
        const broken = this.emulator
        this.emulator = null
        this.bootPromise = null
        this.paused = false
        this.activeContextId = null
        if (broken) {
          try {
            if (typeof broken.destroy === 'function') void broken.destroy()
            else void broken.stop()
          } catch {
            // ignore
          }
        }
        this.emitStatus({ kind: 'error', message: '环境重置失败，可重试或使用 ?fresh=1 冷启动' })
        return false
      }
    })
  }

  sendBytes(bytes: Uint8Array): void {
    if (!this.emulator || bytes.byteLength === 0) return
    if (typeof this.emulator.serial_send_bytes === 'function') {
      this.emulator.serial_send_bytes(0, bytes)
    } else {
      for (let i = 0; i < bytes.byteLength; i++) {
        this.emulator.serial0_send(String.fromCharCode(bytes[i]))
      }
    }
  }

  sendText(text: string): void {
    if (!this.emulator || !text) return
    this.sendBytes(this.textEncoder.encode(text))
  }

  private async resumeInternal(): Promise<void> {
    if (!this.emulator) return
    if (!this.paused) {
      if (this.status.kind !== 'ready') {
        this.emitStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
      }
      return
    }
    try {
      await this.emulator.run()
      this.paused = false
      this.emitStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
    } catch (err) {
      this.paused = false
      const broken = this.emulator
      this.emulator = null
      this.bootPromise = null
      this.activeContextId = null
      if (broken) {
        try {
          if (typeof broken.destroy === 'function') void broken.destroy()
          else void broken.stop()
        } catch {
          // ignore cleanup errors
        }
      }
      const msg = err instanceof Error ? err.message : String(err)
      this.emitStatus({ kind: 'error', message: `虚拟机恢复失败：${msg}` })
      throw err
    }
  }

  async pause(): Promise<void> {
    this.wantPaused = true
    const seq = ++this.pauseSeq
    return this.enqueue(async () => {
      if (!this.wantPaused || seq !== this.pauseSeq) return
      if (!this.emulator || this.paused || this.status.kind !== 'ready') return
      try {
        await this.emulator.stop()
        this.paused = true
        this.emitStatus({ kind: 'idle', message: '虚拟机已挂起（切回终端自动恢复）' })
      } catch (err) {
        console.warn('[VmEngine] 挂起虚拟机失败:', err)
      }
    })
  }

  async resume(): Promise<void> {
    this.wantPaused = false
    this.pauseSeq++
    return this.enqueue(() => this.resumeInternal())
  }

  sendTextQueued(text: string): Promise<void> {
    this.wantPaused = false
    this.pauseSeq++
    return this.enqueue(async () => {
      if (this.paused && this.emulator) {
        await this.resumeInternal()
      }
      if (!this.isReady()) return
      this.sendText(text)
    })
  }

  runExclusive<T>(task: () => Promise<T>): Promise<T> {
    this.wantPaused = false
    this.pauseSeq++
    return this.enqueue(async () => {
      if (this.paused && this.emulator) {
        await this.resumeInternal()
      }
      return task()
    })
  }
}

export const vmEngine = new VmEngine()
