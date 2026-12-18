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
      isPaused: () => false,
      isBusy: () => false,
      isOperationInProgress: () => false,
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

  it('allows clicking reset when VM is in error state and shows feedback if verify is clicked while prior verify is active', async () => {
    vi.spyOn(courseRepository, 'findScenarioMeta').mockResolvedValue({
      course: {
        id: 'linux-fundamentals',
        title: 'Linux 基础',
        description: '基础课程',
        difficulty: 'Beginner',
        scenarios: [
          {
            id: 'demo-2',
            title: 'Demo 2',
            description: 'Demo',
            mode: 'hands-on',
            estimatedMinutes: 5,
            tags: ['ls'],
          },
        ],
      },
      scenario: {
        id: 'demo-2',
        title: 'Demo 2',
        description: 'Demo',
        mode: 'hands-on',
        estimatedMinutes: 5,
        tags: ['ls'],
      },
      orderIndex: 0,
    })

    vi.spyOn(courseRepository, 'getScenario').mockResolvedValue({
      id: 'demo-2',
      title: 'Demo 2',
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
    const pendingCheck = new Promise<ShellProbeResult>((resolve) => {
      resolveCheck = resolve
    })

    let vmStatus: { kind: 'ready' | 'error'; message: string; progress?: number } = {
      kind: 'ready',
      message: 'Linux 终端已就绪',
      progress: 100,
    }
    const statusSubs = new Set<(ev: { kind: 'ready' | 'error'; message: string; progress?: number }) => void>()
    const resetMock = vi.fn().mockImplementation(async () => {
      vmStatus = { kind: 'ready', message: 'Linux 终端已就绪', progress: 100 }
      for (const cb of statusSubs) cb(vmStatus)
      return true
    })

    const mockRouter = { navigate: vi.fn() } as unknown as HashRouter
    const mockVm = {
      subscribeStatus: vi.fn((cb: (ev: typeof vmStatus) => void) => {
        statusSubs.add(cb)
        cb(vmStatus)
        return () => statusSubs.delete(cb)
      }),
      getActiveContextId: () => 'scenario:demo-2',
      setActiveContextId: vi.fn(),
      hasEmulator: () => vmStatus.kind === 'ready',
      isReady: () => vmStatus.kind === 'ready',
      isPaused: () => false,
      isBusy: () => vmStatus.kind !== 'ready',
      isOperationInProgress: () => false,
      ensureBooted: vi.fn().mockResolvedValue(undefined),
      reset: resetMock,
      getStatus: () => vmStatus,
      sendTextQueued: vi.fn().mockResolvedValue(undefined),
    } as unknown as VmEngine

    const runShellCheckMock = vi.fn().mockReturnValueOnce(pendingCheck)
    const mockBridge = {
      tracker: new CommandInputTracker(),
      runSetup: vi.fn().mockResolvedValue(true),
      runShellCheck: runShellCheckMock,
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

    const view = new WorkspaceView(
      mockRouter,
      mockVm,
      mockBridge,
      mockTerminal,
      new AppStorage(),
      { open: vi.fn() } as unknown as CheatSheetDrawer,
    )

    const container = document.createElement('div')
    document.body.appendChild(container)
    await view.mount(container, 'linux-fundamentals', 'demo-2', 0)

    // 1. Step 0 verify in-flight -> switch to Step 1 -> click verify gives feedback and does not re-enter
    container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!.click()
    await Promise.resolve()

    container.querySelector<HTMLButtonElement>('[data-step-tab="1"]')!.click()
    await new Promise((r) => setTimeout(r, 10))

    container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!.click()
    await Promise.resolve()

    expect(runShellCheckMock).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('上一步验收仍在进行中，请稍候片刻再试')

    resolveCheck({ status: 'fail' })
    await new Promise((r) => setTimeout(r, 10))

    // 2. VM enters error state (isBusy()===true, isOperationInProgress()===false) -> reset still works
    vmStatus = { kind: 'error', message: '虚拟机异常' }
    for (const cb of statusSubs) cb(vmStatus)

    container.querySelector<HTMLButtonElement>('[data-action="reset-env"]')!.click()
    await new Promise((r) => setTimeout(r, 10))

    expect(resetMock).toHaveBeenCalledTimes(1)
  })

  it('prevents concurrent sync-size stacking and clears body drag styles on unmount', async () => {
    vi.spyOn(courseRepository, 'findScenarioMeta').mockResolvedValue({
      course: {
        id: 'linux-fundamentals',
        title: 'Linux 基础',
        description: '基础课程',
        difficulty: 'Beginner',
        scenarios: [
          {
            id: 'demo-3',
            title: 'Demo 3',
            description: 'Demo',
            mode: 'hands-on',
            estimatedMinutes: 5,
            tags: ['ls'],
          },
        ],
      },
      scenario: {
        id: 'demo-3',
        title: 'Demo 3',
        description: 'Demo',
        mode: 'hands-on',
        estimatedMinutes: 5,
        tags: ['ls'],
      },
      orderIndex: 0,
    })

    vi.spyOn(courseRepository, 'getScenario').mockResolvedValue({
      id: 'demo-3',
      title: 'Demo 3',
      description: 'Demo',
      steps: [
        {
          index: 0,
          title: 'Step 0',
          textPath: 'step0.md',
        },
      ],
    })

    vi.spyOn(courseRepository, 'getStepMarkdown').mockResolvedValue('## Step 0\n\n正文\n')

    let resolveSync!: (ok: boolean) => void
    const syncTerminalSizeMock = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSync = resolve
        }),
    )

    const mockRouter = { navigate: vi.fn() } as unknown as HashRouter
    const mockVm = {
      subscribeStatus: vi.fn((cb: (ev: { kind: 'ready'; message: string; progress: number }) => void) => {
        cb({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
        return () => {}
      }),
      getActiveContextId: () => 'scenario:demo-3',
      setActiveContextId: vi.fn(),
      hasEmulator: () => true,
      isReady: () => true,
      isPaused: () => false,
      isBusy: () => false,
      isOperationInProgress: () => false,
      ensureBooted: vi.fn().mockResolvedValue(undefined),
      getStatus: () => ({ kind: 'ready' as const, message: 'Linux 终端已就绪', progress: 100 }),
      sendTextQueued: vi.fn().mockResolvedValue(undefined),
    } as unknown as VmEngine

    const mockBridge = {
      tracker: new CommandInputTracker(),
      runSetup: vi.fn().mockResolvedValue(true),
      runShellCheck: vi.fn(),
      syncTerminalSize: syncTerminalSizeMock,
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

    const view = new WorkspaceView(
      mockRouter,
      mockVm,
      mockBridge,
      mockTerminal,
      new AppStorage(),
      { open: vi.fn() } as unknown as CheatSheetDrawer,
    )

    const container = document.createElement('div')
    document.body.appendChild(container)
    await view.mount(container, 'linux-fundamentals', 'demo-3', 0)

    const syncBtn = container.querySelector<HTMLButtonElement>('[data-action="sync-size"]')!
    syncBtn.click()
    syncBtn.click()
    syncBtn.click()
    await Promise.resolve()

    expect(syncTerminalSizeMock).toHaveBeenCalledTimes(1)

    resolveSync(true)
    await new Promise((r) => setTimeout(r, 10))

    // 开始分栏拖拽后立即 unmount，body 全局样式与 dragging 类必须复位
    const resizer = container.querySelector<HTMLElement>('#ws-resizer')!
    const ev =
      typeof PointerEvent !== 'undefined'
        ? new PointerEvent('pointerdown', { bubbles: true })
        : new Event('pointerdown', { bubbles: true })
    resizer.dispatchEvent(ev)

    expect(document.body.style.cursor).toBe('col-resize')
    expect(document.body.style.userSelect).toBe('none')
    expect(resizer.classList.contains('dragging')).toBe(true)

    view.unmount()
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
    expect(resizer.classList.contains('dragging')).toBe(false)
  })

  it('supports doc font scaling, mobile pane tab switching, mobile keybar input, and verified next-step CTA', async () => {
    vi.spyOn(courseRepository, 'findScenarioMeta').mockResolvedValue({
      course: {
        id: 'linux-fundamentals',
        title: 'Linux 基础',
        description: '基础课程',
        difficulty: 'Beginner',
        scenarios: [
          {
            id: 'demo-4',
            title: '1. 权限实战 (chmod / chown)',
            description: 'Demo',
            mode: 'hands-on',
            estimatedMinutes: 5,
            tags: ['chmod'],
          },
        ],
      },
      scenario: {
        id: 'demo-4',
        title: '1. 权限实战 (chmod / chown)',
        description: 'Demo',
        mode: 'hands-on',
        estimatedMinutes: 5,
        tags: ['chmod'],
      },
      orderIndex: 0,
    })

    vi.spyOn(courseRepository, 'getScenario').mockResolvedValue({
      id: 'demo-4',
      title: '1. 权限实战 (chmod / chown)',
      description: 'Demo',
      steps: [
        {
          index: 0,
          title: 'Step 0',
          textPath: 'step0.md',
          check: { description: 'check 0', shell: 'true' },
        },
        {
          index: 1,
          title: 'Step 1',
          textPath: 'step1.md',
        },
      ],
    })

    vi.spyOn(courseRepository, 'getStepMarkdown').mockResolvedValue('## Step\n\n正文内容\n')

    const mockRouter = { navigate: vi.fn() } as unknown as HashRouter
    const mockVm = {
      subscribeStatus: vi.fn((cb: (ev: { kind: 'ready'; message: string; progress: number }) => void) => {
        cb({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
        return () => {}
      }),
      getActiveContextId: () => 'scenario:demo-4',
      setActiveContextId: vi.fn(),
      hasEmulator: () => true,
      isReady: () => true,
      isPaused: () => false,
      isBusy: () => false,
      isOperationInProgress: () => false,
      ensureBooted: vi.fn().mockResolvedValue(undefined),
      getStatus: () => ({ kind: 'ready' as const, message: 'Linux 终端已就绪', progress: 100 }),
      sendTextQueued: vi.fn().mockResolvedValue(undefined),
    } as unknown as VmEngine

    const mockBridge = {
      tracker: new CommandInputTracker(),
      runSetup: vi.fn().mockResolvedValue(true),
      runShellCheck: vi.fn().mockResolvedValue({ status: 'pass' }),
      syncTerminalSize: vi.fn().mockResolvedValue(true),
    } as unknown as VmBridge

    const sendRawInputMock = vi.fn()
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
      sendRawInput: sendRawInputMock,
    } as unknown as TerminalController

    const storage = new AppStorage()
    const view = new WorkspaceView(
      mockRouter,
      mockVm,
      mockBridge,
      mockTerminal,
      storage,
      { open: vi.fn() } as unknown as CheatSheetDrawer,
    )

    const container = document.createElement('div')
    document.body.appendChild(container)
    await view.mount(container, 'linux-fundamentals', 'demo-4', 0)

    // 标题拆分：顶栏仅显示干净主标题，完整标题保留在 tooltip
    const titleEl = container.querySelector('#ws-scenario-title')!
    expect(titleEl.textContent).toBe('1. 权限实战')
    expect(titleEl.getAttribute('title')).toBe('1. 权限实战 (chmod / chown)')

    // 正文字号调节与持久化
    container.querySelector<HTMLButtonElement>('[data-action="doc-font-inc"]')!.click()
    expect(storage.getPreferences().docFontSize).toBe(16)
    expect((container.querySelector('#ws-markdown') as HTMLElement).style.getPropertyValue('--doc-font-size')).toBe('16px')

    // 移动端教程 / 终端 Tab 切换与快捷按键栏
    const splitEl = container.querySelector('#ws-split')!
    container.querySelector<HTMLButtonElement>('[data-mobile-pane="term"]')!.click()
    expect(splitEl.classList.contains('mobile-show-term')).toBe(true)

    const escBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.mkey-btn')).find(
      (b) => b.textContent === 'Esc',
    )!
    escBtn.click()
    expect(sendRawInputMock).toHaveBeenCalledWith('\x1b')

    // 验收通过后，验收卡片直接出现「进入下一步 →」主按钮
    container.querySelector<HTMLButtonElement>('[data-action="verify-step"]')!.click()
    await new Promise((r) => setTimeout(r, 15))
    const verifyNextBtn = container.querySelector<HTMLButtonElement>('#ws-verify-card [data-action="next-step"]')
    expect(verifyNextBtn).toBeTruthy()
    expect(verifyNextBtn!.textContent).toContain('进入下一步')

    view.unmount()
  })
})
