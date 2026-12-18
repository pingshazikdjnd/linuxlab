import { afterEach, describe, expect, it, vi } from 'vitest'
import type { V86Config, V86Instance } from '../src/core/vm/types'
import { VmEngine } from '../src/core/vm/vmEngine'

function createTestEngine(): VmEngine {
  return new VmEngine({
    useSnapshot: true,
    profile: {
      id: 'test-vm',
      name: 'Test VM',
      description: 'Test VM profile',
      memoryMB: 32,
      vgaMemoryMB: 2,
      libPath: 'v86/libv86.js',
      wasmPath: 'v86/v86.wasm',
      biosPath: 'v86/seabios.bin',
      vgaBiosPath: 'v86/vgabios.bin',
      cdromPath: 'v86/linux.iso',
      snapshotPath: 'v86/vm.state-v1.bin',
      shell: 'ash',
      defaultUser: 'root',
      capabilities: ['busybox', 'ash'],
    },
  })
}

describe('VmEngine lifecycle & concurrency', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete window.V86
  })

  it('clears activeContextId after reset() and tracks isBusy() during runExclusive()', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([1, 2, 3, 4]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    const restoreSpy = vi.fn().mockResolvedValue(undefined)
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    const runSpy = vi.fn().mockResolvedValue(undefined)

    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        setTimeout(() => {
          this.emit('emulator-ready')
        }, 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = stopSpy
      run = runSpy
      restore_state = restoreSpy
      save_state = vi.fn().mockResolvedValue(snapshotBytes)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()

    const bootP = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(200)
    await bootP

    expect(engine.isReady()).toBe(true)
    expect(engine.isBusy()).toBe(false)

    let busyInside = false
    await engine.runExclusive(async () => {
      busyInside = engine.isBusy()
    })
    expect(busyInside).toBe(true)
    expect(engine.isBusy()).toBe(false)

    engine.setActiveContextId('scenario-a')
    const resetP = engine.reset()
    await vi.advanceTimersByTimeAsync(150)
    const ok = await resetP

    expect(ok).toBe(true)
    expect(engine.getActiveContextId()).toBeNull()
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(restoreSpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
  })

  it('clears cleanStateBuffer and falls back to cold boot when snapshot restore fails', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([10, 20, 30]).buffer
    const coldBaselineBytes = new Uint8Array([99, 88]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    const configs: V86Config[] = []
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(config: V86Config) {
        configs.push(config)
        setTimeout(() => {
          if (config.initial_state) {
            this.emit('download-error', { file_name: 'snapshot' })
          } else {
            for (const ch of 'login: ') {
              this.emit('serial0-output-byte', ch.charCodeAt(0))
            }
          }
        }, 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockResolvedValue(undefined)
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(coldBaselineBytes)
      destroy = vi.fn().mockResolvedValue(undefined)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const bootP = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(2500)
    await bootP

    expect(warnSpy).toHaveBeenCalled()
    expect(configs).toHaveLength(2)
    expect(configs[0].initial_state?.buffer).toBeDefined()
    expect(configs[1].cdrom?.url).toContain('linux.iso')
    expect(engine.isReady()).toBe(true)
    expect((engine as unknown as { cleanStateBuffer: ArrayBuffer | null }).cleanStateBuffer).toBe(
      coldBaselineBytes,
    )
  })

  it('supports pause() and auto-resumes on ensureBooted() or runExclusive()', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([1, 2, 3]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    const stopSpy = vi.fn().mockResolvedValue(undefined)
    const runSpy = vi.fn().mockResolvedValue(undefined)
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        setTimeout(() => this.emit('emulator-ready'), 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = stopSpy
      run = runSpy
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(snapshotBytes)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()

    const bootP = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(200)
    await bootP
    expect(engine.isReady()).toBe(true)

    await engine.pause()
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(engine.isPaused()).toBe(true)
    expect(engine.isReady()).toBe(false)

    await engine.ensureBooted()
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(engine.isPaused()).toBe(false)
    expect(engine.isReady()).toBe(true)

    await engine.pause()
    expect(engine.isPaused()).toBe(true)

    let readyInside = false
    await engine.runExclusive(async () => {
      readyInside = engine.isReady()
    })
    expect(readyInside).toBe(true)
    expect(engine.isPaused()).toBe(false)
  })

  it('cancels queued pause() when ensureBooted() is called, and auto-resumes if pause() is already stopping', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([1, 2, 3]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    let resolveStop!: () => void
    const stopSpy = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve
        }),
    )
    const runSpy = vi.fn().mockResolvedValue(undefined)
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        setTimeout(() => this.emit('emulator-ready'), 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = stopSpy
      run = runSpy
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(snapshotBytes)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()

    const bootP = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(200)
    await bootP

    // Case 1: pause() queued behind runExclusive(), then cancelled by ensureBooted()
    let releaseExclusive!: () => void
    const exclP = engine.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          releaseExclusive = resolve
        }),
    )
    const pauseCancelledP = engine.pause()
    const ensureCancelP = engine.ensureBooted()
    await Promise.resolve()
    await Promise.resolve()
    releaseExclusive()
    await Promise.all([exclP, pauseCancelledP, ensureCancelP])

    expect(stopSpy).toHaveBeenCalledTimes(0)
    expect(engine.isPaused()).toBe(false)
    expect(engine.isReady()).toBe(true)

    // Case 2: pause() is already inside await emulator.stop(), ensureBooted() waits & resumes
    const pauseRunningP = engine.pause()
    await Promise.resolve()
    await Promise.resolve()
    expect(engine.isOperationInProgress()).toBe(true)

    const ensureDuringStopP = engine.ensureBooted()
    resolveStop()
    await Promise.all([pauseRunningP, ensureDuringStopP])

    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(engine.isPaused()).toBe(false)
    expect(engine.isReady()).toBe(true)
  })

  it('recovers cleanly on ensureBooted() after resume() fails and reports isOperationInProgress()=false in error state', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([1, 2, 3]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    let bootCount = 0
    const destroySpy = vi.fn().mockResolvedValue(undefined)
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      private idx: number
      constructor(_config: V86Config) {
        this.idx = ++bootCount
        setTimeout(() => this.emit('emulator-ready'), 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockImplementation(async () => {
        if (this.idx === 1) throw new Error('resume crash')
      })
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(snapshotBytes)
      destroy = destroySpy
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()

    const boot1 = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(200)
    await boot1

    let opDuringExclusive = false
    await engine.runExclusive(async () => {
      opDuringExclusive = engine.isOperationInProgress()
    })
    expect(opDuringExclusive).toBe(true)
    expect(engine.isOperationInProgress()).toBe(false)

    await engine.pause()
    await expect(engine.resume()).rejects.toThrow('resume crash')

    expect(engine.getStatus().kind).toBe('error')
    expect(engine.isReady()).toBe(false)
    expect(engine.isOperationInProgress()).toBe(false)
    expect(destroySpy).toHaveBeenCalledTimes(1)

    const boot2 = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(200)
    await boot2

    expect(bootCount).toBe(2)
    expect(engine.isReady()).toBe(true)
  })

  it('converges cold and concurrent reset() calls via opChain and clears activeContextId', async () => {
    vi.useFakeTimers()
    const snapshotBytes = new Uint8Array([1, 2, 3]).buffer
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(snapshotBytes, { status: 200 }),
    )

    let bootCount = 0
    const restoreSpy = vi.fn().mockResolvedValue(undefined)
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        bootCount++
        setTimeout(() => this.emit('emulator-ready'), 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockResolvedValue(undefined)
      restore_state = restoreSpy
      save_state = vi.fn().mockResolvedValue(snapshotBytes)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = createTestEngine()
    engine.setActiveContextId('stale-context')

    const r1 = engine.reset()
    const r2 = engine.reset()
    await vi.advanceTimersByTimeAsync(400)
    const [ok1, ok2] = await Promise.all([r1, r2])

    expect(ok1).toBe(true)
    expect(ok2).toBe(true)
    expect(bootCount).toBe(1)
    expect(restoreSpy).toHaveBeenCalledTimes(1)
    expect(engine.getActiveContextId()).toBeNull()
    expect(engine.isReady()).toBe(true)
  })

  it('removes download-progress listener on finish/error and ignores stale or paused progress events', async () => {
    vi.useFakeTimers()
    const coldBaselineBytes = new Uint8Array([99, 88]).buffer
    const createdInstances: Array<{
      emit: (event: string, ...args: any[]) => void
      remove_listener: ReturnType<typeof vi.fn>
    }> = []

    let bootIdx = 0
    class MockV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      remove_listener = vi.fn((event: string, cb: (...args: any[]) => void) => {
        this.listeners.get(event)?.delete(cb)
      })
      constructor(_config: V86Config) {
        const idx = ++bootIdx
        createdInstances.push(this)
        setTimeout(() => {
          if (idx === 1) {
            this.emit('download-error', { file_name: 'linux.iso' })
          } else {
            for (const ch of 'login: ') {
              this.emit('serial0-output-byte', ch.charCodeAt(0))
            }
          }
        }, 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockResolvedValue(undefined)
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(coldBaselineBytes)
      destroy = vi.fn().mockResolvedValue(undefined)
    }

    window.V86 = MockV86 as unknown as Window['V86']
    const engine = new VmEngine({
      useSnapshot: false,
      profile: {
        id: 'test-vm',
        name: 'Test VM',
        description: 'Test VM profile',
        memoryMB: 32,
        vgaMemoryMB: 2,
        libPath: 'v86/libv86.js',
        wasmPath: 'v86/v86.wasm',
        biosPath: 'v86/seabios.bin',
        vgaBiosPath: 'v86/vgabios.bin',
        cdromPath: 'v86/linux.iso',
        snapshotPath: 'v86/vm.state-v1.bin',
        shell: 'ash',
        defaultUser: 'root',
        capabilities: ['busybox', 'ash'],
      },
    })

    // 1. 启动失败销毁旧实例
    const failBoot = engine.ensureBooted().catch((err) => err)
    await vi.advanceTimersByTimeAsync(50)
    const err = await failBoot
    expect(err).toBeInstanceOf(Error)
    expect(engine.getStatus().kind).toBe('error')

    const failedInst = createdInstances[0]
    expect(failedInst.remove_listener).toHaveBeenCalledWith('download-progress', expect.any(Function))
    // 若强制按 listener 引用再次派发或对旧实例触发，不应覆盖 error 状态
    failedInst.emit('download-progress', { file_name: 'linux.iso', lengthComputable: true, loaded: 50, total: 100 })
    expect(engine.getStatus().kind).toBe('error')

    // 2. 冷启动成功并 pause() 后，解绑生效且不再篡改为 loading
    const okBoot = engine.ensureBooted()
    await vi.advanceTimersByTimeAsync(2500)
    await okBoot
    expect(engine.isReady()).toBe(true)

    const liveInst = createdInstances[1]
    expect(liveInst.remove_listener).toHaveBeenCalledWith('download-progress', expect.any(Function))

    await engine.pause()
    expect(engine.isPaused()).toBe(true)
    expect(engine.getStatus().kind).toBe('idle')

    liveInst.emit('download-progress', { file_name: 'linux.iso', lengthComputable: true, loaded: 60, total: 100 })
    expect(engine.getStatus().kind).toBe('idle')
  })

  it('extends snapshot idle timeout while stream chunks arrive and reports exact file timeout on stalled cold download', async () => {
    vi.useFakeTimers()

    // 1. 慢速流式下载：每 20s 到达一个 chunk，总耗时 45s（超过旧 30s 硬超时），仍应成功
    const slowStream = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => controller.enqueue(new Uint8Array([1, 2])), 20_000)
        setTimeout(() => controller.enqueue(new Uint8Array([3, 4])), 40_000)
        setTimeout(() => controller.close(), 45_000)
      },
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '4' }),
      body: slowStream,
    } as unknown as Response)

    class SlowOkV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        setTimeout(() => this.emit('emulator-ready'), 5)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockResolvedValue(undefined)
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(new ArrayBuffer(4))
    }

    window.V86 = SlowOkV86 as unknown as Window['V86']
    const engine1 = createTestEngine()
    const boot1 = engine1.ensureBooted()
    // 推进到 35s：已超过旧 30s 硬超时，但流仍在活跃推送，应仍处于 loading 状态而非超时
    await vi.advanceTimersByTimeAsync(35_000)
    expect(engine1.getStatus().kind).toBe('loading')
    expect(engine1.isReady()).toBe(false)
    // 推进剩余时间，流结束并恢复就绪
    await vi.advanceTimersByTimeAsync(11_000)
    await boot1
    expect(engine1.isReady()).toBe(true)

    // 2. 快照流停滞超时 -> 发出一次性 notice 降级 -> 冷启动卡在 seabios.bin 下载时报错精确指向 seabios.bin
    const stalledStream = new ReadableStream<Uint8Array>({
      start() {
        // 永不推送数据，触发 30s 空闲超时
      },
    })
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '1024' }),
      body: stalledStream,
    } as unknown as Response)

    class StalledSeabiosV86 implements V86Instance {
      private listeners = new Map<string, Set<(...args: any[]) => void>>()
      constructor(_config: V86Config) {
        // 50s 时仍有一次进度续期，之后完全停滞
        setTimeout(() => {
          this.emit('download-progress', {
            file_name: './v86/seabios.bin',
            lengthComputable: true,
            loaded: 32_768,
            total: 131_072,
          })
        }, 50_000)
      }
      add_listener(event: string, cb: (...args: any[]) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set())
        this.listeners.get(event)!.add(cb)
      }
      remove_listener(event: string, cb: (...args: any[]) => void) {
        this.listeners.get(event)?.delete(cb)
      }
      emit(event: string, ...args: any[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args)
      }
      serial0_send() {}
      stop = vi.fn().mockResolvedValue(undefined)
      run = vi.fn().mockResolvedValue(undefined)
      restore_state = vi.fn().mockResolvedValue(undefined)
      save_state = vi.fn().mockResolvedValue(new ArrayBuffer(4))
      destroy = vi.fn().mockResolvedValue(undefined)
    }

    window.V86 = StalledSeabiosV86 as unknown as Window['V86']
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const engine2 = createTestEngine()
    const notices: string[] = []
    engine2.subscribeStatus((ev) => {
      if (ev.notice) notices.push(ev.notice)
    })

    const boot2 = engine2.ensureBooted().catch((err) => err)
    // 让出微任务使 fetchAndDecodeSnapshot 注册空闲定时器，再推进 30s 触发快照停滞超时
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(30_000)
    // 验证 notice 已一次性发出，且新订阅者不会重复回放该 notice
    expect(notices).toEqual([expect.stringContaining('快照下载超时')])
    const lateNotices: string[] = []
    engine2.subscribeStatus((ev) => {
      if (ev.notice) lateNotices.push(ev.notice)
    })
    expect(lateNotices).toHaveLength(0)

    // 再推进 70s（冷启动第 70s，因 50s 续期过，不应在 60s 被误杀）
    await vi.advanceTimersByTimeAsync(70_000)
    expect(engine2.getStatus().kind).toBe('loading')

    // 再推进 75s（超过 50s + 90s = 140s），此时才触发精准的 seabios.bin 下载超时
    await vi.advanceTimersByTimeAsync(75_000)
    const err = await boot2
    expect(warnSpy).toHaveBeenCalled()
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('seabios.bin')
    expect((err as Error).message).not.toContain('冷启动等待登录超时')
  })
})
