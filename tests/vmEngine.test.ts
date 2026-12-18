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
})
