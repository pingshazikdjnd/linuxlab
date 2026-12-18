import type { AppStorage } from '../../core/storage'
import type { TerminalController } from '../../core/terminal/terminalController'
import type { VmBridge } from '../../core/vm/vmBridge'
import type { VmEngine } from '../../core/vm/vmEngine'
import type { VmStatusEvent } from '../../core/vm/types'
import { escapeHtml } from '../../utils/html'
import type { CheatSheetDrawer } from '../components/cheatSheetDrawer'
import { createMobileKeybar } from '../components/mobileKeybar'
import { showToast } from '../components/toast'
import { iconSvg } from '../icons'

interface SandboxPreset {
  id: string
  label: string
  description: string
  setup: string
  welcomeHint: string
}

const SANDBOX_PRESETS: readonly SandboxPreset[] = [
  {
    id: 'logs',
    label: '日志分析沙盒',
    description: '生成 /root/sandbox/access.log 与 app.log（含 INFO/WARN/ERROR 与 IP 流量）',
    setup: `mkdir -p /root/sandbox
cat > /root/sandbox/access.log << 'EOF'
192.168.1.10 - GET /api/users 200 18ms
192.168.1.25 - POST /api/login 401 9ms
192.168.1.10 - GET /api/orders 200 42ms
10.0.0.8 - GET /api/health 200 2ms
192.168.1.25 - POST /api/login 401 11ms
192.168.1.25 - POST /api/login 429 4ms
172.16.0.4 - GET /api/orders/99 500 315ms
192.168.1.10 - DELETE /api/cache 204 15ms
EOF
cat > /root/sandbox/app.log << 'EOF'
2026-12-17 10:00:01 INFO  server started on :8080
2026-12-17 10:01:12 WARN  slow query detected duration=420ms table=orders
2026-12-17 10:01:45 ERROR db connection timeout host=10.0.0.5
2026-12-17 10:02:03 INFO  retrying db connection attempt=1
2026-12-17 10:02:05 ERROR db connection refused port=5432
EOF`,
    welcomeHint: '已生成 /root/sandbox/access.log 与 app.log — 试着用 awk 统计高频客户端 IP，或用 grep -E 筛出 4xx/5xx 报错！',
  },
  {
    id: 'files',
    label: '文件权限与归档沙盒',
    description: '生成多层目录、可执行脚本与若干测试文档',
    setup: `mkdir -p /root/lab/src /root/lab/docs /root/lab/backup
cat > /root/lab/src/deploy.sh << 'EOF'
#!/bin/sh
echo "hello from LinuxLab"
EOF
cat > /root/lab/docs/app.conf << 'EOF'
server_port=8080
log_level=info
EOF
cat > /root/lab/docs/notes.txt << 'EOF'
alpha
beta
gamma
EOF
touch /root/lab/docs/.hidden_env`,
    welcomeHint: '已生成 /root/lab 目录树 — 试着用 find 找出隐藏文件、给 deploy.sh 赋权，或用 tar | gzip 打包备份！',
  },
  {
    id: 'text',
    label: '文本处理数据集',
    description: '生成 CSV 成绩单与待比对的两个配置文件',
    setup: `mkdir -p /root/data
cat > /root/data/scores.csv << 'EOF'
name,dept,score
Alice,Backend,92
Bob,Frontend,78
Carol,Backend,95
Dave,Ops,88
Eve,Frontend,91
Alice,Backend,92
EOF
cat > /root/data/v1.conf << 'EOF'
port=8080
workers=4
debug=true
EOF
cat > /root/data/v2.conf << 'EOF'
port=8080
workers=8
debug=false
timeout=30
EOF`,
    welcomeHint: '已生成 /root/data/scores.csv 及 v1.conf / v2.conf — 试着用 diff -u 对比配置变更，或用 sort | uniq 清洗重行！',
  },
]

export class SandboxView {
  private root: HTMLElement
  private terminalSlot: HTMLDivElement
  private statusDot: HTMLSpanElement
  private statusText: HTMLSpanElement
  private progressBar: HTMLDivElement
  private unsubscribeVm: (() => void) | null = null
  private mounted = false
  private actionSeq = 0
  private activeActionToken: number | null = null
  private syncSizeSeq = 0
  private activeSyncSizeToken: number | null = null
  private loadSeq = 0

  constructor(
    private vm: VmEngine,
    private bridge: VmBridge,
    private terminal: TerminalController,
    private storage: AppStorage,
    private drawer: CheatSheetDrawer,
  ) {
    this.root = document.createElement('section')
    this.root.className = 'sandbox-view'
    this.root.innerHTML = `
      <div class="sandbox-toolbar">
        <div class="sandbox-title-group">
          <span class="mod-icon-badge mod-emerald">${iconSvg('terminal', 15)}</span>
          <h1>自由 Linux 沙盒</h1>
          <span class="profile-chip">${escapeHtml(this.vm.getProfile().name)}</span>
        </div>
        <div class="sandbox-actions">
          <div class="preset-group">
            ${SANDBOX_PRESETS.map(
              (p) =>
                `<button type="button" class="btn-subtle" data-preset="${p.id}" title="${escapeHtml(p.description)}">+ ${escapeHtml(p.label)}</button>`,
            ).join('')}
          </div>
          <div class="term-controls">
            <button type="button" class="icon-btn" data-action="font-dec" title="缩小终端字号">A-</button>
            <button type="button" class="icon-btn" data-action="font-inc" title="放大终端字号">A+</button>
            <button type="button" class="icon-btn" data-action="sync-size" title="同步 Linux TTY 窗口行列尺寸 (stty)">${iconSvg('sliders', 13)}<span>同步尺寸</span></button>
            <button type="button" class="icon-btn" data-action="clear-term" title="清空终端屏幕">${iconSvg('eraser', 13)}<span>清屏</span></button>
            <button type="button" class="btn-outline" data-action="reset-vm" title="从快照瞬间恢复干净的 Linux 系统">${iconSvg('reset', 13)}<span>重置环境</span></button>
          </div>
        </div>
      </div>
      <div class="sandbox-statusbar">
        <div class="term-toolbar-left">
          <div class="window-dots compact-dots" aria-hidden="true">
            <span class="wdot wdot-red"></span>
            <span class="wdot wdot-yellow"></span>
            <span class="wdot wdot-green"></span>
          </div>
          <span class="tty-chip">ttyS0</span>
          <div class="vm-status-indicator">
            <span class="status-dot" id="sandbox-status-dot"></span>
            <span id="sandbox-status-text">准备就绪</span>
          </div>
        </div>
        <div class="sandbox-hint">
          随便折腾、改崩了点「重置环境」秒级恢复 · 忘记 BusyBox 写法随时按 <kbd>Ctrl+K</kbd>
          <button type="button" class="link-btn" data-action="open-cheatsheet">查速查手册</button>
        </div>
      </div>
      <div class="vm-progress-track"><div class="vm-progress-fill" id="sandbox-progress"></div></div>
      <div class="sandbox-terminal-wrap" id="sandbox-terminal-slot"></div>
    `

    this.terminalSlot = this.root.querySelector('#sandbox-terminal-slot') as HTMLDivElement
    this.statusDot = this.root.querySelector('#sandbox-status-dot') as HTMLSpanElement
    this.statusText = this.root.querySelector('#sandbox-status-text') as HTMLSpanElement
    this.progressBar = this.root.querySelector('#sandbox-progress') as HTMLDivElement

    this.root.appendChild(
      createMobileKeybar((seq) => {
        if (!this.vm.isReady()) {
          showToast('虚拟机正在启动，请稍候再试', 'warn', 1500)
          return
        }
        this.terminal.sendRawInput(seq)
      }),
    )

    this.bindEvents()
  }

  private bindEvents(): void {
    this.root.addEventListener('click', async (e) => {
      const target = e.target as HTMLElement
      const presetBtn = target.closest<HTMLElement>('[data-preset]')
      if (presetBtn) {
        if (this.activeActionToken !== null) return
        const preset = SANDBOX_PRESETS.find((p) => p.id === presetBtn.dataset.preset)
        if (!preset) return
        if (!this.vm.isReady() || this.vm.isBusy()) {
          showToast('虚拟机正在启动或执行任务中，请稍候…', 'warn')
          return
        }
        const seq = this.loadSeq
        const myToken = ++this.actionSeq
        this.activeActionToken = myToken
        try {
          showToast(`正在准备「${preset.label}」…`, 'info', 1500)
          if (this.vm.getActiveContextId() !== 'sandbox') {
            this.vm.setActiveContextId(null)
          }
          const ok = await this.bridge.runSetup(preset.setup)
          if (!this.mounted || seq !== this.loadSeq) return
          if (ok) {
            this.vm.setActiveContextId('sandbox')
            this.terminal.writeln(`\r\n\x1b[32m[LinuxLab] ${preset.welcomeHint}\x1b[0m`)
            void this.vm.sendTextQueued('ls -la\n')
            this.terminal.focus()
            showToast(`已载入${preset.label}`, 'success')
          } else {
            this.vm.setActiveContextId(null)
            showToast('预置环境超时，请确保终端位于命令提示符后重试', 'warn')
          }
        } catch (err) {
          if (!this.mounted || seq !== this.loadSeq) return
          const msg = err instanceof Error ? err.message : String(err)
          showToast(`载入预设失败：${msg}`, 'error', 2400)
        } finally {
          if (this.activeActionToken === myToken) {
            this.activeActionToken = null
          }
        }
        return
      }

      const actionBtn = target.closest<HTMLElement>('[data-action]')
      if (!actionBtn) return
      const action = actionBtn.dataset.action
      if (action === 'font-dec') {
        const next = Math.max(12, this.terminal.getFontSize() - 1)
        this.terminal.setFontSize(next)
        this.storage.updatePreferences({ terminalFontSize: next })
      } else if (action === 'font-inc') {
        const next = Math.min(20, this.terminal.getFontSize() + 1)
        this.terminal.setFontSize(next)
        this.storage.updatePreferences({ terminalFontSize: next })
      } else if (action === 'sync-size') {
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
      } else if (action === 'clear-term') {
        this.terminal.clearScreen()
        this.terminal.focus()
      } else if (action === 'reset-vm') {
        if (this.activeActionToken !== null) return
        if (this.vm.isOperationInProgress()) {
          showToast('虚拟机仍在执行任务中，请稍候…', 'warn')
          return
        }
        const vmKind = this.vm.getStatus().kind
        if (vmKind === 'loading' || vmKind === 'booting' || vmKind === 'resetting') {
          showToast('虚拟机仍在启动或重置中，请稍候…', 'warn')
          return
        }
        const seq = this.loadSeq
        const myToken = ++this.actionSeq
        this.activeActionToken = myToken
        try {
          this.terminal.resetDisplay()
          const ok = await this.vm.reset()
          if (!this.mounted || seq !== this.loadSeq) return
          if (ok) {
            this.vm.setActiveContextId('sandbox')
            const { rows, cols } = this.terminal.getDimensions()
            await this.bridge.syncTerminalSize(rows, cols)
            if (!this.mounted || seq !== this.loadSeq) return
            void this.vm.sendTextQueued('\n')
            this.terminal.focus()
            showToast('Linux 沙盒已恢复到干净初始状态', 'success')
          } else {
            showToast('环境重置失败，请再次点击「↺ 重置环境」重试或刷新页面', 'error')
          }
        } catch (err) {
          if (!this.mounted || seq !== this.loadSeq) return
          const msg = err instanceof Error ? err.message : String(err)
          this.terminal.writeln(`\r\n\x1b[31m[重置失败] ${msg}\x1b[0m`)
          showToast('环境重置失败，请再次点击「↺ 重置环境」重试或刷新页面', 'error', 2800)
        } finally {
          if (this.activeActionToken === myToken) {
            this.activeActionToken = null
          }
        }
      } else if (action === 'open-cheatsheet') {
        this.drawer.open()
      }
    })
  }

  private renderStatus(ev: VmStatusEvent): void {
    this.statusText.textContent = ev.message
    this.statusDot.className = `status-dot status-${ev.kind}`
    if (ev.kind === 'loading' || ev.kind === 'booting' || ev.kind === 'resetting') {
      this.progressBar.style.opacity = '1'
      this.progressBar.style.width = `${ev.progress ?? 40}%`
    } else {
      this.progressBar.style.width = '100%'
      this.progressBar.style.opacity = '0'
    }
    if (ev.notice) {
      this.terminal.writeln(`\x1b[33m[提示]\x1b[0m ${ev.notice}`)
    }
  }

  async mount(container: HTMLElement): Promise<void> {
    const seq = ++this.loadSeq
    container.innerHTML = ''
    container.appendChild(this.root)
    this.mounted = true
    this.activeActionToken = null
    this.activeSyncSizeToken = null

    this.terminal.mount(this.terminalSlot)
    this.unsubscribeVm?.()
    this.unsubscribeVm = this.vm.subscribeStatus((ev) => this.renderStatus(ev))

    const hadEmulator = this.vm.hasEmulator()
    if (!hadEmulator) {
      this.terminal.resetDisplay()
      this.terminal.writeln('\x1b[36m[LinuxLab]\x1b[0m 正在启动本地真实 Linux 虚拟机（快照秒级恢复）…\r\n')
    }

    try {
      await this.vm.ensureBooted()
      if (!this.mounted || seq !== this.loadSeq) return
      this.terminal.fit()
      if (!hadEmulator || this.vm.getActiveContextId() !== 'sandbox') {
        if (hadEmulator) {
          this.terminal.resetDisplay()
          const resetOk = await this.vm.reset()
          if (!this.mounted || seq !== this.loadSeq) return
          if (!resetOk) {
            showToast('沙盒环境重置失败，请点击右上角「↺ 重置环境」重试', 'error', 2600)
            return
          }
        }
        const { rows, cols } = this.terminal.getDimensions()
        await this.bridge.syncTerminalSize(rows, cols)
        if (!this.mounted || seq !== this.loadSeq) return
        this.vm.setActiveContextId('sandbox')
        this.terminal.writeln('\x1b[32m✓ 真机沙盒已就绪\x1b[0m — 随便敲命令做实验，改坏了点右上角「↺ 重置环境」1 秒还原。\r\n')
        void this.vm.sendTextQueued('\n')
      }
      this.terminal.focus()
    } catch (err) {
      if (!this.mounted || seq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.terminal.writeln(`\r\n\x1b[31m[启动失败] ${msg}\x1b[0m`)
      this.terminal.writeln(
        '可点击右上角「↺ 重置环境」重试；若国内直连在线版加载较慢，建议切换网络或在代理环境下访问。',
      )
    }
  }

  unmount(): void {
    this.mounted = false
    this.terminal.unmount()
    this.unsubscribeVm?.()
    this.unsubscribeVm = null
  }
}
