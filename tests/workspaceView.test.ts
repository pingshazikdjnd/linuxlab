import { afterEach, describe, expect, it, vi } from 'vitest'
import { courseRepository } from '../src/core/course/repository'
import type { HashRouter } from '../src/core/router'
import { AppStorage } from '../src/core/storage'
import type { TerminalController } from '../src/core/terminal/terminalController'
import { CommandInputTracker, type ShellProbeResult, type VmBridge } from '../src/core/vm/vmBridge'
import type { VmEngine } from '../src/core/vm/vmEngine'
import type { CheatSheetDrawer } from '../src/ui/components/cheatSheetDrawer'
import { WorkspaceView } from '../src/ui/views/workspaceView'

describe('WorkspaceView concurrency & step switching', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    window.localStorage.clear()
    courseRepository.clearCache()
  })

  it('keeps Step 1 verify button enabled when switching steps during slow Step 0 verification', async () => {
    vi.spyOn(courseRepository, 'findScenarioMeta').mockResolvedValue({
      course: {
        id: 'linux-fundamentals',
        title: 'Linux 基础',
        description: '基础课程',
        difficulty: 'Beginner',
        scenarios: [
          {
            id: 'demo-1',
            title: 'Demo 1',
            description: 'Demo',
            mode: 'hands-on',
            estimatedMinutes: 5,
            tags: ['ls'],
          },
        ],
      },
      scenario: {
        id: 'demo-1',
        title: 'Demo 1',
        description: 'Demo',
        mode: 'hands-on',
        estimatedMinutes: 5,
        tags: ['ls'],
      },
      orderIndex: 0,
    })

    vi.spyOn(courseRepository, 'getScenario').mockResolvedValue({
      id: 'demo-1',
      title: 'Demo 1',
      description: 'Demo',
      steps: [
        {
          index: 0,
          title: 'Step 0',
          textPath: 'step0.md',
          check: { description: 'check 0', shell: 'test -f /tmp/0' },
        },
        {
          index: 1,
          title: 'Step 1',
          textPath: 'step1.md',
          check: { description: 'check 1', shell: 'test -f /tmp/1' },
        },
      ],
    })

    vi.spyOn(courseRepository, 'getStepMarkdown').mockImplementation(async (_id, textPath) => {
      return `## ${textPath}\n\n练习内容\n`
    })

    let resolveCheck!: (val: ShellProbeResult) => void
    const checkPromise = new Promise<ShellProbeResult>((resolve) => {
      resolveCheck = resolve
    })

    const mockRouter = {
      navigate: vi.fn(),
    } as unknown as HashRouter

    const mockVm = {
      subscribeStatus: vi.fn((cb: (ev: { kind: 'ready'; message: string; progress: number }) => void) => {
        cb({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
        return () => {}
      }),
      getActiveContextId: () => 'scenario:demo-1',
      setActiveContextId: vi.fn(),
      hasEmulator: () => true,
      isReady: () => true,
      isBusy: () => false,
      ensureBooted: vi.fn().mockResolvedValue(undefined),
      getStatus: () => ({ kind: 'ready' as const, message: 'Linux 终端已就绪', progress: 100 }),
      sendTextQueued: vi.fn().mockResolvedValue(undefined),
    } as unknown as VmEngine

    const mockBridge = {
      tracker: new CommandInputTracker(),
      runSetup: vi.fn().mockResolvedValue(true),
      runShellCheck: vi.fn().mockReturnValue(checkPromise),
      syncTerminalSize: vi.fn().mockResolvedValue(true),
    } as unknown as VmBridge

    const mockTerminal = {
      mount: vi.fn(),
      unmount: vi.fn(),
      fit: vi.fn(),
      getDimensions: () => ({ rows: 24, cols: 80 }),
      getFontSize: () => 14,
      setFontSize: vi.fn(),
      resetDisplay: vi.fn(),
      writeln: vi.fn(),
      focus: vi.fn(),
      clearScreen: vi.fn(),
      sendCommand: vi.fn(),
    } as unknown as TerminalController

    const storage = new AppStorage()
    const mockDrawer = { open: vi.fn() } as unknown as CheatSheetDrawer

    const view = new WorkspaceView(
      mockRouter,
      mockVm,
      mockBridge,
      mockTerminal,
      storage,
      mockDrawer,
    )

    const container = document.createElement('div')
    document.body.appendChild(container)
    await view.mount(container, 'linux-fundamentals', 'demo-1', 0)

    const verifyBtn0 = container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!
    expect(verifyBtn0).toBeTruthy()
    verifyBtn0.click()

    // Step 0 正在校验中，按钮处于禁用态
    await Promise.resolve()
    const verifyBtn0Busy = container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!
    expect(verifyBtn0Busy.disabled).toBe(true)

    // 校验尚未完成时切换至 Step 1
    const tab1 = container.querySelector<HTMLButtonElement>('[data-step-tab="1"]')!
    tab1.click()
    await new Promise((r) => setTimeout(r, 10))

    const verifyBtn1DuringStep0 = container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!
    expect(verifyBtn1DuringStep0.disabled).toBe(false)

    // 完成 Step 0 慢速校验
    resolveCheck({ status: 'pass' })
    await new Promise((r) => setTimeout(r, 10))

    const verifyBtn1After = container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!
    expect(verifyBtn1After.disabled).toBe(false)
    expect(storage.isStepCompleted('demo-1', 0)).toBe(true)
  })
})
