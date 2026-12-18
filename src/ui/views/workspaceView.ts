import { renderStepMarkdown } from '../../core/course/markdownRenderer'
import { courseRepository } from '../../core/course/repository'
import {
  MODE_META,
  type CourseGroup,
  type LoadedScenario,
  type ScenarioSummary,
  type StepCheckSpec,
} from '../../core/course/types'
import {
  deriveFallbackCheck,
  verifyStep,
  type VerificationResult,
} from '../../core/course/verifier'
import type { HashRouter } from '../../core/router'
import type { AppStorage } from '../../core/storage'
import type { TerminalController } from '../../core/terminal/terminalController'
import type { VmStatusEvent } from '../../core/vm/types'
import type { VmBridge } from '../../core/vm/vmBridge'
import type { VmEngine } from '../../core/vm/vmEngine'
import { decodeDataAttr, escapeHtml, splitScenarioTitle } from '../../utils/html'
import type { CheatSheetDrawer } from '../components/cheatSheetDrawer'
import { createMobileKeybar } from '../components/mobileKeybar'
import { copyToClipboard, showToast } from '../components/toast'
import { iconSvg } from '../icons'

export class WorkspaceView {
  private root: HTMLElement
  private currentCourse: CourseGroup | null = null
  private currentSummary: ScenarioSummary | null = null
  private currentScenario: LoadedScenario | null = null
  private currentStepIndex = 0
  private currentExecCommands: string[] = []
  private lastVerifyResult: VerificationResult | null = null
  private justVerifiedStepKey: string | null = null
  private terminalVisible = true
  private mobilePane: 'doc' | 'term' = 'doc'
  private docFontSize = 15
  private onWindowKeyDown: ((e: KeyboardEvent) => void) | null = null
  private verifyRunSeq = 0
  private activeVerifyToken: number | null = null
  private verifyingStepKey: string | null = null
  private resetRunSeq = 0
  private activeResetToken: number | null = null
  private syncSizeSeq = 0
  private activeSyncSizeToken: number | null = null
  private cancelSplitDrag: (() => void) | null = null
  private prepareTask: { seq: number; promise: Promise<void> } | null = null
  private isStepLoading = false
  private loadSeq = 0
  private stepRenderSeq = 0
  private pauseTimer: number | undefined
  private unsubscribeVm: (() => void) | null = null
  private mounted = false

  // DOM refs
  private titleEl!: HTMLElement
  private modeBadgeEl!: HTMLElement
  private quickSendToggle!: HTMLInputElement
  private toggleTerminalBtn!: HTMLButtonElement
  private splitContainer!: HTMLDivElement
  private mobileTabsEl!: HTMLDivElement
  private mobileDocTab!: HTMLButtonElement
  private mobileTermTab!: HTMLButtonElement
  private mobileStatusDot!: HTMLSpanElement
  private leftPane!: HTMLDivElement
  private leftScrollEl!: HTMLDivElement
  private readProgressFill!: HTMLDivElement
  private resizerEl!: HTMLDivElement
  private rightPane!: HTMLDivElement
  private stepperEl!: HTMLDivElement
  private stepHeadingEl!: HTMLElement
  private markdownEl!: HTMLDivElement
  private verifyCardEl!: HTMLDivElement
  private prevBtn!: HTMLButtonElement
  private nextBtn!: HTMLButtonElement
  private terminalSlot!: HTMLDivElement
  private statusDot!: HTMLSpanElement
  private statusText!: HTMLSpanElement
  private progressBar!: HTMLDivElement

  constructor(
    private router: HashRouter,
    private vm: VmEngine,
    private bridge: VmBridge,
    private terminal: TerminalController,
    private storage: AppStorage,
    private drawer: CheatSheetDrawer,
  ) {
    this.root = document.createElement('section')
    this.root.className = 'workspace-view'
    this.buildShell()
    this.bindEvents()
    this.bindSplitter()
  }

  private buildShell(): void {
    this.root.innerHTML = `
      <div class="ws-toolbar">
        <div class="ws-toolbar-left">
          <button type="button" class="btn-ghost compact" data-action="back-course">${iconSvg('arrowLeft', 14)}<span>返回目录</span></button>
          <span class="ws-divider"></span>
          <h1 class="ws-title" id="ws-scenario-title">加载中…</h1>
          <span class="mode-badge" id="ws-mode-badge"></span>
        </div>
        <div class="ws-toolbar-right">
          <div class="doc-font-controls" role="group" aria-label="教程字号">
            <button type="button" class="icon-btn" data-action="doc-font-dec" title="缩小教程正文字号">字-</button>
            <button type="button" class="icon-btn" data-action="doc-font-inc" title="放大教程正文字号">字+</button>
          </div>
          <label class="switch-label" title="开启后命令块显示「▶ 执行」按钮，可一键发送到终端；关闭时锻炼手敲肌肉记忆">
            <input type="checkbox" id="ws-quicksend-toggle" />
            <span>允许一键执行</span>
          </label>
          <button type="button" class="btn-subtle" id="ws-toggle-terminal" data-action="toggle-terminal">隐藏终端</button>
        </div>
      </div>

      <div class="mobile-pane-tabs" id="ws-mobile-tabs" role="tablist" aria-label="视图切换">
        <button type="button" class="mobile-pane-tab active" id="ws-mobile-doc-tab" role="tab" aria-selected="true" data-mobile-pane="doc">
          ${iconSvg('book', 15)}
          <span>教程文档</span>
        </button>
        <button type="button" class="mobile-pane-tab" id="ws-mobile-term-tab" role="tab" aria-selected="false" data-mobile-pane="term">
          <span class="status-dot" id="ws-mobile-dot"></span>
          ${iconSvg('terminal', 15)}
          <span>实战终端</span>
        </button>
      </div>

      <div class="ws-split" id="ws-split">
        <div class="ws-pane ws-left" id="ws-left-pane">
          <div class="ws-stepper" id="ws-stepper" role="tablist" aria-label="步骤目录"></div>
          <div class="ws-read-progress-track" aria-hidden="true"><div class="ws-read-progress-fill" id="ws-read-progress"></div></div>
          <div class="ws-scroll" id="ws-left-scroll" role="tabpanel" aria-labelledby="ws-step-title">
            <div class="ws-step-header">
              <span class="ws-step-eyebrow" id="ws-step-eyebrow">STEP 01 / 01</span>
              <h2 class="ws-step-title" id="ws-step-title">正在加载…</h2>
            </div>
            <article class="markdown-body" id="ws-markdown"></article>
            <div class="verify-card" id="ws-verify-card"></div>
          </div>
          <footer class="ws-step-footer">
            <button type="button" class="btn-secondary" id="ws-prev-btn" data-action="prev-step">← 上一步</button>
            <button type="button" class="btn-primary" id="ws-next-btn" data-action="next-step">下一步 →</button>
          </footer>
        </div>

        <div class="ws-resizer" id="ws-resizer" role="separator" aria-orientation="vertical" title="拖动调整左右宽度"><span class="resizer-grip" aria-hidden="true"></span></div>

        <div class="ws-pane ws-right" id="ws-right-pane">
          <div class="term-toolbar">
            <div class="term-toolbar-left">
              <div class="window-dots compact-dots" aria-hidden="true">
                <span class="wdot wdot-red"></span>
                <span class="wdot wdot-yellow"></span>
                <span class="wdot wdot-green"></span>
              </div>
              <span class="tty-chip">ttyS0</span>
              <div class="vm-status-indicator">
                <span class="status-dot" id="ws-status-dot"></span>
                <span id="ws-status-text">等待启动…</span>
              </div>
            </div>
            <div class="term-controls">
              <button type="button" class="icon-btn" data-action="font-dec" title="缩小终端字号">A-</button>
              <button type="button" class="icon-btn" data-action="font-inc" title="放大终端字号">A+</button>
              <button type="button" class="icon-btn" data-action="sync-size" title="同步 Linux TTY 行列尺寸 (stty)">${iconSvg('sliders', 13)}<span>同步尺寸</span></button>
              <button type="button" class="icon-btn" data-action="clear-term" title="清空终端屏幕">${iconSvg('eraser', 13)}<span>清屏</span></button>
              <button type="button" class="icon-btn" data-action="open-cheatsheet" title="查看 BusyBox 差异与命令速查">${iconSvg('command', 13)}<span>速查</span></button>
              <button type="button" class="btn-outline compact" data-action="reset-env" title="重置虚拟机并重新初始化本关实验文件">${iconSvg('reset', 13)}<span>重置</span></button>
            </div>
          </div>
          <div class="vm-progress-track"><div class="vm-progress-fill" id="ws-progress"></div></div>
          <div class="ws-terminal-slot" id="ws-terminal-slot"></div>
        </div>
      </div>
    `

    this.titleEl = this.root.querySelector('#ws-scenario-title') as HTMLElement
    this.modeBadgeEl = this.root.querySelector('#ws-mode-badge') as HTMLElement
    this.quickSendToggle = this.root.querySelector('#ws-quicksend-toggle') as HTMLInputElement
    this.toggleTerminalBtn = this.root.querySelector('#ws-toggle-terminal') as HTMLButtonElement
    this.splitContainer = this.root.querySelector('#ws-split') as HTMLDivElement
    this.mobileTabsEl = this.root.querySelector('#ws-mobile-tabs') as HTMLDivElement
    this.mobileDocTab = this.root.querySelector('#ws-mobile-doc-tab') as HTMLButtonElement
    this.mobileTermTab = this.root.querySelector('#ws-mobile-term-tab') as HTMLButtonElement
    this.mobileStatusDot = this.root.querySelector('#ws-mobile-dot') as HTMLSpanElement
    this.leftPane = this.root.querySelector('#ws-left-pane') as HTMLDivElement
    this.leftScrollEl = this.root.querySelector('#ws-left-scroll') as HTMLDivElement
    this.readProgressFill = this.root.querySelector('#ws-read-progress') as HTMLDivElement
    this.resizerEl = this.root.querySelector('#ws-resizer') as HTMLDivElement
    this.rightPane = this.root.querySelector('#ws-right-pane') as HTMLDivElement
    this.stepperEl = this.root.querySelector('#ws-stepper') as HTMLDivElement
    this.stepHeadingEl = this.root.querySelector('#ws-step-title') as HTMLElement
    this.markdownEl = this.root.querySelector('#ws-markdown') as HTMLDivElement
    this.verifyCardEl = this.root.querySelector('#ws-verify-card') as HTMLDivElement
    this.prevBtn = this.root.querySelector('#ws-prev-btn') as HTMLButtonElement
    this.nextBtn = this.root.querySelector('#ws-next-btn') as HTMLButtonElement
    this.terminalSlot = this.root.querySelector('#ws-terminal-slot') as HTMLDivElement
    this.statusDot = this.root.querySelector('#ws-status-dot') as HTMLSpanElement
    this.statusText = this.root.querySelector('#ws-status-text') as HTMLSpanElement
    this.progressBar = this.root.querySelector('#ws-progress') as HTMLDivElement

    this.rightPane.appendChild(
      createMobileKeybar((seq) => {
        if (!this.vm.isReady()) {
          showToast('虚拟机正在启动，请稍候再试', 'warn', 1500)
          return
        }
        this.terminal.sendRawInput(seq)
      }),
    )
  }

  private bindEvents(): void {
    this.quickSendToggle.addEventListener('change', () => {
      const enabled = this.quickSendToggle.checked
      this.storage.updatePreferences({ allowQuickSend: enabled })
      showToast(
        enabled
          ? '演示模式已开启：可点命令块「▶ 执行」一键发送到终端'
          : '手敲模式已开启：亲手敲一遍，肌肉记忆远胜复制粘贴',
        'info',
        2000,
      )
      void this.renderCurrentStep(false)
    })

    this.leftScrollEl.addEventListener('scroll', () => {
      this.updateReadProgress()
    })

    this.root.addEventListener('click', async (e) => {
      const target = e.target as HTMLElement

      // 移动端教程 / 终端 Tab 切换
      const mobileTab = target.closest<HTMLElement>('[data-mobile-pane]')
      if (mobileTab) {
        const pane = mobileTab.dataset.mobilePane === 'term' ? 'term' : 'doc'
        this.setMobilePane(pane)
        return
      }

      // 复制 / 一键执行命令
      const cmdBtn = target.closest<HTMLElement>('[data-action="copy-cmd"], [data-action="run-cmd"]')
      if (cmdBtn) {
        const cmd = decodeDataAttr(cmdBtn.dataset.cmd)
        if (!cmd) return
        if (cmdBtn.dataset.action === 'copy-cmd') {
          await copyToClipboard(cmd, cmdBtn)
        } else {
          const seq = this.loadSeq
          if (!this.terminalVisible) {
            this.setTerminalVisible(true)
            const targetContext = this.currentScenario ? `scenario:${this.currentScenario.id}` : null
            const needsPrepare = targetContext !== this.vm.getActiveContextId()
            await this.ensureTerminalAndVmReady(needsPrepare, seq)
            if (!this.mounted || seq !== this.loadSeq) return
          } else if (this.prepareTask && this.prepareTask.seq === seq) {
            await this.prepareTask.promise
            if (!this.mounted || seq !== this.loadSeq) return
          }
          if (this.vm.isPaused()) {
            try {
              await this.vm.resume()
            } catch (err) {
              if (!this.mounted || seq !== this.loadSeq) return
              const msg = err instanceof Error ? err.message : String(err)
              showToast(`恢复虚拟机失败：${msg}`, 'error', 2400)
              return
            }
            if (!this.mounted || seq !== this.loadSeq) return
          }
          if (!this.vm.isReady()) {
            showToast('虚拟机正在启动，请稍候 1 秒后再试', 'warn')
            return
          }
          if (window.innerWidth <= 960) {
            this.setMobilePane('term')
          }
          this.terminal.sendCommand(cmd)
          showToast(window.innerWidth <= 960 ? '命令已发送并切到终端' : '命令已发送到右侧终端', 'success', 1400)
        }
        return
      }

      // 切换步骤标签
      const stepTab = target.closest<HTMLElement>('[data-step-tab]')
      if (stepTab) {
        const idx = Number.parseInt(stepTab.dataset.stepTab || '0', 10)
        if (Number.isFinite(idx)) {
          await this.goToStep(idx)
        }
        return
      }

      const actionEl = target.closest<HTMLElement>('[data-action]')
      if (!actionEl) return
      const action = actionEl.dataset.action

      switch (action) {
        case 'back-course':
          if (this.currentCourse) {
            this.router.navigate({ view: 'course', courseId: this.currentCourse.id })
          } else {
            this.router.navigate({ view: 'home' })
          }
          break
        case 'toggle-terminal':
          this.setTerminalVisible(!this.terminalVisible)
          if (this.terminalVisible) {
            if (window.innerWidth <= 960) {
              this.setMobilePane('term')
            }
            const seq = this.loadSeq
            const targetContext = this.currentScenario ? `scenario:${this.currentScenario.id}` : null
            const needsPrepare = targetContext !== this.vm.getActiveContextId()
            await this.ensureTerminalAndVmReady(needsPrepare, seq)
          }
          break
        case 'prev-step':
          if (this.currentStepIndex > 0) {
            await this.goToStep(this.currentStepIndex - 1)
          }
          break
        case 'next-step':
          await this.handleNextAction()
          break
        case 'verify-step':
          await this.handleVerifyStep()
          break
        case 'mark-step-done':
          this.handleManualComplete()
          break
        case 'doc-font-dec': {
          const next = Math.max(13, this.docFontSize - 1)
          this.applyDocFontSize(next)
          this.storage.updatePreferences({ docFontSize: next })
          break
        }
        case 'doc-font-inc': {
          const next = Math.min(20, this.docFontSize + 1)
          this.applyDocFontSize(next)
          this.storage.updatePreferences({ docFontSize: next })
          break
        }
        case 'font-dec': {
          const next = Math.max(12, this.terminal.getFontSize() - 1)
          this.terminal.setFontSize(next)
          this.storage.updatePreferences({ terminalFontSize: next })
          break
        }
        case 'font-inc': {
          const next = Math.min(20, this.terminal.getFontSize() + 1)
          this.terminal.setFontSize(next)
          this.storage.updatePreferences({ terminalFontSize: next })
          break
        }
        case 'sync-size': {
          if (this.activeSyncSizeToken !== null || this.vm.isOperationInProgress()) {
            showToast('虚拟机正在执行任务中，请稍候…', 'warn', 1600)
            return
          }
          const seq = this.loadSeq
          const myToken = ++this.syncSizeSeq
          this.activeSyncSizeToken = myToken
          try {
            this.terminal.fit()
            const { rows, cols } = this.terminal.getDimensions()
            const synced = await this.bridge.syncTerminalSize(rows, cols)
            if (!this.mounted || seq !== this.loadSeq) return
            if (synced) {
              showToast(`已同步 TTY 尺寸：${cols} × ${rows}`, 'success', 1600)
            } else {
              showToast('同步尺寸超时或虚拟机未就绪（若在 vi/top 中请先退出再试）', 'warn', 2200)
            }
            this.terminal.focus()
          } finally {
            if (this.activeSyncSizeToken === myToken) {
              this.activeSyncSizeToken = null
            }
          }
          break
        }
        case 'clear-term':
          this.terminal.clearScreen()
          this.terminal.focus()
          break
        case 'open-cheatsheet':
          this.drawer.open()
          break
        case 'reset-env':
          await this.handleResetEnvironment()
          break
      }
    })
  }

  private bindSplitter(): void {
    let dragging = false

    const resetDragVisuals = () => {
      if (!dragging) return
      dragging = false
      this.resizerEl.classList.remove('dragging')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    this.cancelSplitDrag = resetDragVisuals

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return
      const rect = this.splitContainer.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = Math.max(0.28, Math.min(0.72, (e.clientX - rect.left) / rect.width))
      this.applySplitRatio(ratio)
    }

    const onPointerUp = () => {
      if (!dragging) return
      resetDragVisuals()
      const rect = this.splitContainer.getBoundingClientRect()
      const leftWidth = this.leftPane.getBoundingClientRect().width
      if (rect.width > 0) {
        const ratio = Math.max(0.28, Math.min(0.72, leftWidth / rect.width))
        this.storage.updatePreferences({ splitRatio: ratio })
      }
      this.terminal.fit()
    }

    this.resizerEl.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      dragging = true
      this.resizerEl.classList.add('dragging')
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    })

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    window.addEventListener('blur', onPointerUp)
  }

  private applySplitRatio(ratio: number): void {
    const pct = `${(ratio * 100).toFixed(2)}%`
    this.leftPane.style.flexBasis = pct
  }

  private applyDocFontSize(size: number): void {
    const clamped = Math.max(13, Math.min(20, Math.round(size)))
    this.docFontSize = clamped
    this.markdownEl.style.setProperty('--doc-font-size', `${clamped}px`)
  }

  private setMobilePane(pane: 'doc' | 'term'): void {
    this.mobilePane = pane
    const showTerm = pane === 'term' && this.terminalVisible
    this.splitContainer.classList.toggle('mobile-show-term', showTerm)
    this.root.classList.toggle('mobile-term-active', showTerm)
    this.mobileDocTab.classList.toggle('active', !showTerm)
    this.mobileDocTab.setAttribute('aria-selected', String(!showTerm))
    this.mobileTermTab.classList.toggle('active', showTerm)
    this.mobileTermTab.setAttribute('aria-selected', String(showTerm))
    if (showTerm) {
      window.requestAnimationFrame(() => this.terminal.fit())
    }
  }

  private updateReadProgress(): void {
    const maxScroll = this.leftScrollEl.scrollHeight - this.leftScrollEl.clientHeight
    if (maxScroll <= 16) {
      this.readProgressFill.style.width = '0%'
      return
    }
    const pct = Math.max(0, Math.min(100, Math.round((this.leftScrollEl.scrollTop / maxScroll) * 100)))
    this.readProgressFill.style.width = `${pct}%`
  }

  private setTerminalVisible(visible: boolean): void {
    this.terminalVisible = visible
    this.splitContainer.classList.toggle('reading-focus', !visible)
    this.root.classList.toggle('reading-focus', !visible)
    this.rightPane.classList.toggle('hidden', !visible)
    this.resizerEl.classList.toggle('hidden', !visible)
    this.mobileTabsEl.classList.toggle('hidden', !visible)
    this.toggleTerminalBtn.textContent = visible ? '隐藏终端' : '打开终端实验'
    if (!visible) {
      this.setMobilePane('doc')
    } else {
      this.setMobilePane(this.mobilePane)
    }
    if (this.pauseTimer !== undefined) {
      window.clearTimeout(this.pauseTimer)
      this.pauseTimer = undefined
    }
    if (visible) {
      this.applySplitRatio(this.storage.getPreferences().splitRatio)
      window.requestAnimationFrame(() => this.terminal.fit())
    } else if (this.vm.hasEmulator()) {
      this.pauseTimer = window.setTimeout(() => {
        this.pauseTimer = undefined
        if (!this.terminalVisible && this.vm.hasEmulator()) {
          void this.vm.pause()
        }
      }, 1500)
    }
  }

  private renderVmStatus(ev: VmStatusEvent): void {
    this.statusText.textContent = ev.message
    const dotClass = `status-dot status-${ev.kind}`
    this.statusDot.className = dotClass
    this.mobileStatusDot.className = dotClass
    if (ev.kind === 'loading' || ev.kind === 'booting' || ev.kind === 'resetting') {
      this.progressBar.style.opacity = '1'
      this.progressBar.style.width = `${ev.progress ?? 40}%`
    } else {
      this.progressBar.style.width = '100%'
      this.progressBar.style.opacity = '0'
    }
    if (ev.notice && this.terminalVisible) {
      this.terminal.writeln(`\x1b[33m[提示]\x1b[0m ${ev.notice}`)
    }
  }

  async mount(
    container: HTMLElement,
    courseId: string,
    scenarioId: string,
    initialStepIndex?: number,
  ): Promise<void> {
    const seq = ++this.loadSeq
    container.innerHTML = ''
    container.appendChild(this.root)
    this.mounted = true

    const prefs = this.storage.getPreferences()
    this.quickSendToggle.checked = prefs.allowQuickSend
    this.applySplitRatio(prefs.splitRatio)
    this.applyDocFontSize(prefs.docFontSize)
    this.mobilePane = 'doc'
    this.setMobilePane('doc')

    if (this.onWindowKeyDown) {
      window.removeEventListener('keydown', this.onWindowKeyDown)
    }
    this.onWindowKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const active = document.activeElement
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active?.closest('.xterm')
      ) {
        return
      }
      if (e.key === 'ArrowLeft' && this.currentStepIndex > 0) {
        e.preventDefault()
        void this.goToStep(this.currentStepIndex - 1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        void this.handleNextAction()
      }
    }
    window.addEventListener('keydown', this.onWindowKeyDown)

    this.unsubscribeVm?.()
    this.unsubscribeVm = this.vm.subscribeStatus((ev) => this.renderVmStatus(ev))

    this.currentCourse = null
    this.currentSummary = null
    this.currentScenario = null
    this.currentExecCommands = []
    this.currentStepIndex = 0
    this.lastVerifyResult = null
    this.justVerifiedStepKey = null
    this.activeVerifyToken = null
    this.verifyingStepKey = null
    this.activeResetToken = null
    this.activeSyncSizeToken = null
    this.prepareTask = null
    this.isStepLoading = false

    this.titleEl.textContent = '正在加载关卡…'
    this.stepHeadingEl.textContent = '正在加载…'
    this.modeBadgeEl.className = 'mode-badge'
    this.modeBadgeEl.textContent = ''
    this.modeBadgeEl.title = ''
    this.prevBtn.disabled = true
    this.nextBtn.disabled = true
    this.nextBtn.textContent = '下一步 →'
    this.markdownEl.innerHTML = `<div class="page-loading">正在读取教程内容…</div>`
    this.verifyCardEl.innerHTML = ''
    this.stepperEl.innerHTML = ''

    try {
      const meta = await courseRepository.findScenarioMeta(courseId, scenarioId)
      if (seq !== this.loadSeq || !this.mounted) return
      if (!meta) {
        throw new Error(`未找到已注册关卡（${scenarioId}），请从课程目录重新进入`)
      }
      const scenario = await courseRepository.getScenario(meta.scenario.id)
      if (seq !== this.loadSeq || !this.mounted) return

      this.currentCourse = meta.course
      this.currentSummary = meta.scenario
      this.currentScenario = scenario
      const maxStep = Math.max(0, scenario.steps.length - 1)
      this.currentStepIndex = Math.min(Math.max(0, initialStepIndex ?? 0), maxStep)

      const rawTitle = this.currentSummary.title || scenario.title
      const { mainTitle } = splitScenarioTitle(rawTitle)
      this.titleEl.textContent = mainTitle
      this.titleEl.title = rawTitle
      const mode = this.currentSummary.mode
      const modeInfo = MODE_META[mode]
      this.modeBadgeEl.className = `mode-badge mode-${mode}`
      this.modeBadgeEl.textContent = modeInfo.label
      this.modeBadgeEl.title = modeInfo.description
      this.quickSendToggle.closest('.switch-label')?.classList.toggle('hidden', mode === 'reading')

      // 阅读课默认进入专注阅读模式，不强占右侧半屏；实操课默认打开双栏终端
      const shouldShowTerminal = mode !== 'reading'
      this.setTerminalVisible(shouldShowTerminal)

      this.storage.recordVisit(this.currentCourse.id, meta.scenario.id, this.currentStepIndex)

      await this.renderCurrentStep(true)
      if (seq !== this.loadSeq || !this.mounted) return

      if (shouldShowTerminal) {
        const isDifferentContext = this.vm.getActiveContextId() !== `scenario:${meta.scenario.id}`
        await this.ensureTerminalAndVmReady(isDifferentContext, seq)
      }
    } catch (err) {
      if (seq !== this.loadSeq || !this.mounted) return
      const msg = err instanceof Error ? err.message : String(err)
      this.titleEl.textContent = '加载失败'
      this.stepHeadingEl.textContent = '无法打开该关卡'
      this.markdownEl.innerHTML = `<div class="error-panel">加载关卡失败：${escapeHtml(msg)}</div>`
    }
  }

  unmount(): void {
    this.mounted = false
    this.cancelSplitDrag?.()
    if (this.onWindowKeyDown) {
      window.removeEventListener('keydown', this.onWindowKeyDown)
      this.onWindowKeyDown = null
    }
    if (this.pauseTimer !== undefined) {
      window.clearTimeout(this.pauseTimer)
      this.pauseTimer = undefined
    }
    this.terminal.unmount()
    this.unsubscribeVm?.()
    this.unsubscribeVm = null
  }

  private async ensureTerminalAndVmReady(forceResetAndSetup: boolean, seq: number): Promise<void> {
    if (!this.mounted || seq !== this.loadSeq) return
    if (this.prepareTask && this.prepareTask.seq === seq) {
      return this.prepareTask.promise
    }

    const taskPromise = this.runPrepareTerminalAndVm(forceResetAndSetup, seq).finally(() => {
      if (this.prepareTask?.promise === taskPromise) {
        this.prepareTask = null
      }
    })
    this.prepareTask = { seq, promise: taskPromise }
    return taskPromise
  }

  private async runPrepareTerminalAndVm(forceResetAndSetup: boolean, seq: number): Promise<void> {
    if (!this.mounted || seq !== this.loadSeq) return
    this.terminal.mount(this.terminalSlot)

    const scenario = this.currentScenario
    const hadEmulator = this.vm.hasEmulator()

    if (!hadEmulator) {
      this.terminal.resetDisplay()
      this.terminal.writeln('\x1b[36m[LinuxLab]\x1b[0m 正在启动本地真实 Linux 虚拟机（快照秒开）…\r\n')
    }

    try {
      await this.vm.ensureBooted()
      if (!this.mounted || seq !== this.loadSeq) return

      if (hadEmulator && forceResetAndSetup) {
        this.terminal.resetDisplay()
        const resetOk = await this.vm.reset()
        if (!this.mounted || seq !== this.loadSeq) return
        if (!resetOk) {
          showToast('虚拟机重置失败，请点击右上角「↺ 重置」重试', 'error', 2600)
          return
        }
      }

      if (!hadEmulator || forceResetAndSetup) {
        const targetContext = scenario ? `scenario:${scenario.id}` : null
        if (this.vm.getActiveContextId() !== targetContext) {
          this.vm.setActiveContextId(null)
        }
        this.bridge.tracker.clear()
        this.terminal.fit()
        const { rows, cols } = this.terminal.getDimensions()
        const safeRows = Math.max(12, Math.min(200, Math.floor(rows)))
        const safeCols = Math.max(40, Math.min(300, Math.floor(cols)))
        const initCmd = scenario?.setupScript
          ? `stty rows ${safeRows} cols ${safeCols} 2>/dev/null\n${scenario.setupScript}`
          : `stty rows ${safeRows} cols ${safeCols} 2>/dev/null`

        if (scenario?.setupScript) {
          this.renderVmStatus({ kind: 'resetting', message: '正在初始化本关实验文件…', progress: 85 })
        }
        const setupOk = await this.bridge.runSetup(initCmd)
        if (!this.mounted || seq !== this.loadSeq) return
        if (this.vm.isReady()) {
          this.renderVmStatus({ kind: 'ready', message: 'Linux 终端已就绪', progress: 100 })
        }

        if (!setupOk) {
          this.vm.setActiveContextId(null)
          this.terminal.writeln(
            '\x1b[33m⚠ 本关实验环境初始化超时，请点击右上角「↺ 重置」重新准备实验文件。\x1b[0m\r\n',
          )
          showToast('实验环境初始化超时，请点击「↺ 重置」重试', 'warn', 2800)
          void this.vm.sendTextQueued('\n')
          return
        }

        if (scenario) {
          this.vm.setActiveContextId(`scenario:${scenario.id}`)
          this.terminal.writeln(
            `\x1b[32m✓ 环境就绪\x1b[0m · 当前关卡：\x1b[1m${scenario.title}\x1b[0m${scenario.setupScript ? '（实验文件已自动初始化）' : ''}\r\n`,
          )
        }
        void this.vm.sendTextQueued('\n')
      }

      this.terminal.fit()
    } catch (err) {
      if (!this.mounted || seq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.terminal.writeln(`\r\n\x1b[31m[启动失败] ${msg}\x1b[0m`)
      this.terminal.writeln(
        '可点击右上角「↺ 重置」重试；若国内直连在线版加载较慢，建议切换网络或在代理环境下访问。',
      )
    }
  }

  private async handleResetEnvironment(): Promise<void> {
    if (!this.currentScenario || this.activeResetToken !== null) return
    if (this.prepareTask !== null || this.vm.isOperationInProgress()) {
      showToast('虚拟机仍在启动或执行任务中，请稍候…', 'warn')
      return
    }
    const vmKind = this.vm.getStatus().kind
    if (vmKind === 'loading' || vmKind === 'booting' || vmKind === 'resetting') {
      showToast('虚拟机仍在启动或重置中，请稍候…', 'warn')
      return
    }
    const seq = this.loadSeq
    const targetScenario = this.currentScenario
    const myToken = ++this.resetRunSeq
    this.activeResetToken = myToken
    try {
      this.terminal.mount(this.terminalSlot)
      this.terminal.resetDisplay()
      const ok = await this.vm.reset()
      if (!this.mounted || seq !== this.loadSeq) return
      if (!ok) {
        showToast('环境重置失败，请再次点击「↺ 重置」重试或刷新页面', 'error')
        return
      }
      this.bridge.tracker.clear()
      const { rows, cols } = this.terminal.getDimensions()
      const safeRows = Math.max(12, Math.min(200, Math.floor(rows)))
      const safeCols = Math.max(40, Math.min(300, Math.floor(cols)))
      const initCmd = targetScenario.setupScript
        ? `stty rows ${safeRows} cols ${safeCols} 2>/dev/null\n${targetScenario.setupScript}`
        : `stty rows ${safeRows} cols ${safeCols} 2>/dev/null`
      const setupOk = await this.bridge.runSetup(initCmd)
      if (!this.mounted || seq !== this.loadSeq) return
      if (!setupOk) {
        this.vm.setActiveContextId(null)
        this.terminal.writeln('\x1b[33m⚠ 重置后实验文件初始化超时，请再次点击「↺ 重置」。\x1b[0m\r\n')
        showToast('实验文件初始化超时，请重试', 'warn', 2400)
        void this.vm.sendTextQueued('\n')
        return
      }
      this.vm.setActiveContextId(`scenario:${targetScenario.id}`)
      this.terminal.writeln('\x1b[32m✓ 虚拟机与本关实验环境已重置到初始状态\x1b[0m\r\n')
      void this.vm.sendTextQueued('\n')
      this.terminal.focus()
      showToast('环境已重置', 'success', 1600)
    } catch (err) {
      if (!this.mounted || seq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.terminal.writeln(`\r\n\x1b[31m[重置失败] ${msg}\x1b[0m`)
      showToast('虚拟机重置失败，请再次点击「↺ 重置」重试或刷新页面', 'error', 2800)
    } finally {
      if (this.activeResetToken === myToken) {
        this.activeResetToken = null
      }
    }
  }

  private async goToStep(index: number): Promise<void> {
    if (!this.currentScenario) return
    if (index < 0 || index >= this.currentScenario.steps.length) return
    this.currentStepIndex = index
    this.currentExecCommands = []
    this.lastVerifyResult = null
    this.justVerifiedStepKey = null
    if (this.currentCourse) {
      this.storage.recordVisit(this.currentCourse.id, this.currentScenario.id, index)
      this.router.navigate(
        {
          view: 'scenario',
          courseId: this.currentCourse.id,
          scenarioId: this.currentScenario.id,
          stepIndex: index,
        },
        { replace: true, silent: true },
      )
    }
    await this.renderCurrentStep(true)
  }

  private async renderCurrentStep(scrollTop: boolean): Promise<void> {
    const scenario = this.currentScenario
    const summary = this.currentSummary
    if (!scenario || !summary) return

    const step = scenario.steps[this.currentStepIndex]
    if (!step) return
    const renderSeq = ++this.stepRenderSeq
    const mountSeq = this.loadSeq
    this.isStepLoading = true

    this.renderStepper()

    const eyebrow = this.root.querySelector('#ws-step-eyebrow')
    if (eyebrow) {
      eyebrow.textContent = `步骤 ${this.currentStepIndex + 1} / ${scenario.steps.length}`
    }
    this.stepHeadingEl.textContent = step.title

    try {
      const md = await courseRepository.getStepMarkdown(scenario.id, step.textPath)
      if (!this.mounted || mountSeq !== this.loadSeq || renderSeq !== this.stepRenderSeq) return
      const rendered = renderStepMarkdown(md, {
        allowQuickSend: this.storage.getPreferences().allowQuickSend,
        isReadingMode: summary.mode === 'reading',
      })
      this.currentExecCommands = rendered.execCommands
      this.markdownEl.innerHTML = rendered.html
    } catch (err) {
      if (!this.mounted || mountSeq !== this.loadSeq || renderSeq !== this.stepRenderSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.markdownEl.innerHTML = `<div class="error-panel">加载步骤内容失败：${escapeHtml(msg)}</div>`
      this.currentExecCommands = []
    } finally {
      if (renderSeq === this.stepRenderSeq) {
        this.isStepLoading = false
      }
    }

    if (!this.mounted || mountSeq !== this.loadSeq || renderSeq !== this.stepRenderSeq) return
    this.renderVerifyCard()
    this.updateFooterButtons()

    if (scrollTop) {
      this.leftScrollEl.scrollTop = 0
    }
    this.updateReadProgress()
  }

  private renderStepper(): void {
    const scenario = this.currentScenario
    if (!scenario) return
    const doneSteps = new Set(this.storage.getCompletedSteps(scenario.id))

    this.stepperEl.innerHTML = scenario.steps
      .map((s, idx) => {
        const active = idx === this.currentStepIndex
        const done = doneSteps.has(idx)
        return `
          <button
            type="button"
            role="tab"
            aria-selected="${active}"
            class="step-pill ${active ? 'active' : ''} ${done ? 'done' : ''}"
            data-step-tab="${idx}"
            title="${escapeHtml(s.title)}"
          >
            <span class="step-pill-num">${done ? '✓' : idx + 1}</span>
            <span class="step-pill-label">${escapeHtml(s.title)}</span>
          </button>
        `
      })
      .join('')
  }

  private resolveCurrentCheck(): StepCheckSpec | undefined {
    const scenario = this.currentScenario
    const summary = this.currentSummary
    if (!scenario || !summary || summary.mode === 'reading') return undefined
    const step = scenario.steps[this.currentStepIndex]
    if (!step) return undefined
    return step.check ?? deriveFallbackCheck(this.currentExecCommands)
  }

  private getStepKey(scenarioId: string, stepIndex: number): string {
    return `${scenarioId}:${stepIndex}`
  }

  private renderVerifyCard(): void {
    const scenario = this.currentScenario
    const summary = this.currentSummary
    if (!scenario || !summary) return

    const stepDone = this.storage.isStepCompleted(scenario.id, this.currentStepIndex)
    const check = this.resolveCurrentCheck()
    const isCurrentStepVerifying =
      this.activeVerifyToken !== null &&
      this.verifyingStepKey === this.getStepKey(scenario.id, this.currentStepIndex)

    const isLast = this.currentStepIndex >= scenario.steps.length - 1
    const nextScenario = isLast ? this.findNextScenario() : undefined
    const nextCtaLabel = !isLast
      ? '进入下一步 →'
      : nextScenario
        ? `前往下一关：${splitScenarioTitle(nextScenario.title).mainTitle} →`
        : '完成本模块 ✓'

    if (summary.mode === 'reading' || !check) {
      const justPassed = this.justVerifiedStepKey === this.getStepKey(scenario.id, this.currentStepIndex)
      this.verifyCardEl.innerHTML = `
        <div class="verify-card-inner ${stepDone ? 'verified' : ''} ${justPassed ? 'just-verified' : ''}">
          <div class="verify-info">
            <div class="verify-title">${stepDone ? `${iconSvg('checkCircle', 16, 'verify-icon-ok')}<span>本步已打卡完成</span>` : `${iconSvg('book', 16, 'verify-icon-info')}<span>吸收与确认</span>`}</div>
            <p class="verify-desc">${
              summary.mode === 'reading'
                ? '合上命令回想一遍末尾的「核心直觉」与微思考题，确认吃透后即可打卡进入下一步。'
                : '读完导览并观察右侧终端初始现场后，点击打卡或直接进入下一实操步。'
            }</p>
          </div>
          <div class="verify-actions">
            ${
              stepDone
                ? `<button type="button" class="btn-primary" data-action="next-step">${escapeHtml(nextCtaLabel)}</button>
                   <button type="button" class="btn-secondary" data-action="mark-step-done">${iconSvg('check', 14)}<span>已完成</span></button>`
                : `<button type="button" class="btn-primary" data-action="mark-step-done">标记本步已完成</button>`
            }
          </div>
        </div>
      `
      return
    }

    const res = this.lastVerifyResult
    const justPassed = this.justVerifiedStepKey === this.getStepKey(scenario.id, this.currentStepIndex)
    const feedbackHtml = res
      ? `<div class="verify-feedback verify-${res.passed ? 'pass' : res.status === 'timeout' ? 'warn' : 'fail'}">
          <strong>${escapeHtml(res.message)}</strong>
          ${res.hint && !res.passed ? `<p>${escapeHtml(res.hint)}</p>` : ''}
        </div>`
      : ''

    this.verifyCardEl.innerHTML = `
      <div class="verify-card-inner ${stepDone ? 'verified' : ''} ${justPassed ? 'just-verified' : ''}">
        <div class="verify-info">
          <div class="verify-title">${stepDone ? `${iconSvg('checkCircle', 16, 'verify-icon-ok')}<span>实操已验收通过</span>` : `${iconSvg('target', 16, 'verify-icon-target')}<span>本步实操验收</span>`}</div>
          <p class="verify-desc">${escapeHtml(check.description)}</p>
        </div>
        <div class="verify-actions">
          ${
            stepDone
              ? `<button type="button" class="btn-primary" data-action="next-step">${escapeHtml(nextCtaLabel)}</button>`
              : ''
          }
          <button type="button" class="${stepDone ? 'btn-secondary' : 'btn-primary'}" data-action="verify-step" ${isCurrentStepVerifying ? 'disabled' : ''}>
            ${isCurrentStepVerifying ? '正在检测 VM 状态…' : stepDone ? '重新验证' : '验证本步'}
          </button>
          ${
            !stepDone
              ? `<button type="button" class="btn-ghost compact" data-action="mark-step-done" title="若已在外部环境练习，可手动标记完成">手动标记完成</button>`
              : ''
          }
        </div>
        ${feedbackHtml}
      </div>
    `
  }

  private async handleVerifyStep(): Promise<void> {
    if (!this.currentScenario) return
    if (this.activeVerifyToken !== null) {
      showToast('上一步验收仍在进行中，请稍候片刻再试', 'info', 1600)
      return
    }
    if (this.isStepLoading) return
    const check = this.resolveCurrentCheck()
    if (!check) return

    const targetScenarioId = this.currentScenario.id
    const targetStepIndex = this.currentStepIndex
    const targetTotalSteps = this.currentScenario.steps.length
    const mountSeq = this.loadSeq
    const myToken = ++this.verifyRunSeq

    this.activeVerifyToken = myToken
    this.verifyingStepKey = this.getStepKey(targetScenarioId, targetStepIndex)
    this.renderVerifyCard()

    try {
      if (!this.terminalVisible) {
        this.setTerminalVisible(true)
        const needsPrepare = this.vm.getActiveContextId() !== `scenario:${targetScenarioId}`
        await this.ensureTerminalAndVmReady(needsPrepare, mountSeq)
        if (!this.mounted || mountSeq !== this.loadSeq) return
      } else if (this.prepareTask && this.prepareTask.seq === mountSeq) {
        await this.prepareTask.promise
        if (!this.mounted || mountSeq !== this.loadSeq) return
      }

      const result = await verifyStep(targetScenarioId, check, this.bridge)
      const stillOnSameStep =
        this.mounted &&
        mountSeq === this.loadSeq &&
        this.currentScenario?.id === targetScenarioId &&
        this.currentStepIndex === targetStepIndex

      if (result.passed) {
        this.storage.markStepCompleted(targetScenarioId, targetStepIndex, targetTotalSteps)
      }

      if (!stillOnSameStep) return

      this.lastVerifyResult = result
      if (result.passed) {
        this.justVerifiedStepKey = this.getStepKey(targetScenarioId, targetStepIndex)
        this.renderStepper()
        showToast('验收通过！这一步已经稳稳拿下', 'success', 1800)
      } else {
        this.justVerifiedStepKey = null
        showToast(result.status === 'timeout' ? '终端正忙，按 Ctrl+C 或退出交互程序后再验' : '还差一点，看看下方的排查提示', 'warn', 2200)
      }
    } catch (err) {
      if (!this.mounted || mountSeq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`验收过程出错：${msg}`, 'error', 2400)
    } finally {
      if (this.activeVerifyToken === myToken) {
        this.activeVerifyToken = null
        this.verifyingStepKey = null
      }
      if (this.mounted && mountSeq === this.loadSeq) {
        this.renderVerifyCard()
      }
    }
  }

  private handleManualComplete(): void {
    if (!this.currentScenario) return
    this.storage.markStepCompleted(
      this.currentScenario.id,
      this.currentStepIndex,
      this.currentScenario.steps.length,
    )
    this.lastVerifyResult = {
      passed: true,
      status: 'manual',
      message: '已记录本步完成状态。',
    }
    this.justVerifiedStepKey = this.getStepKey(this.currentScenario.id, this.currentStepIndex)
    this.renderStepper()
    this.renderVerifyCard()
    showToast('已标记本步完成', 'success', 1500)
  }

  private updateFooterButtons(): void {
    const scenario = this.currentScenario
    if (!scenario) return
    const total = scenario.steps.length
    const isLast = this.currentStepIndex >= total - 1
    this.prevBtn.disabled = this.currentStepIndex === 0
    this.nextBtn.disabled = false

    if (!isLast) {
      this.nextBtn.textContent = '下一步 →'
      this.nextBtn.title = '进入下一步 (Alt + →)'
    } else {
      const nextScenario = this.findNextScenario()
      this.nextBtn.textContent = nextScenario
        ? `下一关：${splitScenarioTitle(nextScenario.title).mainTitle} →`
        : '完成并返回目录 ✓'
      this.nextBtn.title = nextScenario ? nextScenario.title : '完成并返回课程目录'
    }
  }

  private findNextScenario(): ScenarioSummary | undefined {
    if (!this.currentCourse || !this.currentScenario) return undefined
    const idx = this.currentCourse.scenarios.findIndex((s) => s.id === this.currentScenario!.id)
    if (idx < 0 || idx + 1 >= this.currentCourse.scenarios.length) return undefined
    return this.currentCourse.scenarios[idx + 1]
  }

  private async handleNextAction(): Promise<void> {
    const scenario = this.currentScenario
    if (!scenario || this.isStepLoading) return
    const isLast = this.currentStepIndex >= scenario.steps.length - 1
    // 对无实操校验的辅助页（如 intro 导读 / finish 总结）翻页时自动记为已完成，避免阻塞整关通关
    if (this.currentSummary?.mode !== 'reading' && !this.resolveCurrentCheck()) {
      this.storage.markStepCompleted(scenario.id, this.currentStepIndex, scenario.steps.length)
    }
    if (!isLast) {
      await this.goToStep(this.currentStepIndex + 1)
      return
    }

    // 处于最后一页时，若是阅读课自动记录整关完成
    if (this.currentSummary?.mode === 'reading') {
      this.storage.markScenarioCompleted(scenario.id, scenario.steps.length)
    }

    const nextScenario = this.findNextScenario()
    if (nextScenario && this.currentCourse) {
      this.router.navigate({
        view: 'scenario',
        courseId: this.currentCourse.id,
        scenarioId: nextScenario.id,
      })
    } else if (this.currentCourse) {
      showToast('🎉 恭喜通关本模块全部关卡！你的命令行内功又进了一阶', 'success')
      this.router.navigate({ view: 'course', courseId: this.currentCourse.id })
    } else {
      this.router.navigate({ view: 'home' })
    }
  }
}
