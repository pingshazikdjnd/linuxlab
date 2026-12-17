import type { AppStorage } from '../../core/storage'
import type { TerminalController } from '../../core/terminal/terminalController'
import type { VmBridge } from '../../core/vm/vmBridge'
import type { VmEngine } from '../../core/vm/vmEngine'
import type { VmStatusEvent } from '../../core/vm/types'
import { escapeHtml } from '../../utils/html'
import type { CheatSheetDrawer } from '../components/cheatSheetDrawer'
import { showToast } from '../components/toast'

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
    welcomeHint: '已创建 /root/sandbox/access.log 与 app.log，可练习 grep / awk / sort / uniq',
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
    welcomeHint: '已创建 /root/lab 目录树，可练习 find / chmod / ln / tar + gzip',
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
    welcomeHint: '已创建 /root/data/scores.csv 及 v1.conf / v2.conf，可练习 cut / sort / uniq / diff / sed',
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
  private isBusy = false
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
            <button type="button" class="icon-btn" data-action="sync-size" title="同步 Linux TTY 窗口行列尺寸 (stty)">同步尺寸</button>
            <button type="button" class="icon-btn" data-action="clear-term" title="清空终端屏幕">清屏</button>
            <button type="button" class="btn-outline" data-action="reset-vm" title="从快照瞬间恢复干净的 Linux 系统">↺ 重置环境</button>
          </div>
        </div>
      </div>
      <div class="sandbox-statusbar">
        <div class="vm-status-indicator">
          <span class="status-dot" id="sandbox-status-dot"></span>
          <span id="sandbox-status-text">准备就绪</span>
        </div>
        <div class="sandbox-hint">
          纯离线浏览器 x86 虚拟机 · 提示：忘记 BusyBox 差异写法可按 <kbd>Ctrl+K</kbd> 打开速查手册
          <button type="button" class="link-btn" data-action="open-cheatsheet">查看手册</button>
        </div>
      </div>
      <div class="vm-progress-track"><div class="vm-progress-fill" id="sandbox-progress"></div></div>
      <div class="sandbox-terminal-wrap" id="sandbox-terminal-slot"></div>
    `

    this.terminalSlot = this.root.querySelector('#sandbox-terminal-slot') as HTMLDivElement
    this.statusDot = this.root.querySelector('#sandbox-status-dot') as HTMLSpanElement
    this.statusText = this.root.querySelector('#sandbox-status-text') as HTMLSpanElement
    this.progressBar = this.root.querySelector('#sandbox-progress') as HTMLDivElement

    this.bindEvents()
  }

  private bindEvents(): void {
    this.root.addEventListener('click', async (e) => {
      const target = e.target as HTMLElement
      const presetBtn = target.closest<HTMLElement>('[data-preset]')
      if (presetBtn) {
        if (this.isBusy) return
        const preset = SANDBOX_PRESETS.find((p) => p.id === presetBtn.dataset.preset)
        if (!preset) return
        if (!this.vm.isReady()) {
          showToast('虚拟机正在启动，请稍候…', 'warn')
          return
        }
        this.isBusy = true
        try {
          showToast(`正在准备「${preset.label}」…`, 'info', 1500)
          const ok = await this.bridge.runSetup(preset.setup)
          if (!this.mounted) return
          if (ok) {
            this.vm.setActiveContextId('sandbox')
            this.terminal.writeln(`\r\n\x1b[32m[LinuxLab] ${preset.welcomeHint}\x1b[0m`)
            this.vm.sendText('ls -la\n')
            this.terminal.focus()
            showToast(`已载入${preset.label}`, 'success')
          } else {
            showToast('预置环境超时，请确保终端位于命令提示符后重试', 'warn')
          }
        } finally {
          this.isBusy = false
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
        const seq = this.loadSeq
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
      } else if (action === 'clear-term') {
        this.terminal.clearScreen()
        this.terminal.focus()
      } else if (action === 'reset-vm') {
        if (this.isBusy) return
        const seq = this.loadSeq
        this.isBusy = true
        try {
          this.terminal.resetDisplay()
          const ok = await this.vm.reset()
          if (!this.mounted || seq !== this.loadSeq) return
          if (ok) {
            this.vm.setActiveContextId('sandbox')
            const { rows, cols } = this.terminal.getDimensions()
            await this.bridge.syncTerminalSize(rows, cols)
            if (!this.mounted || seq !== this.loadSeq) return
            this.vm.sendText('\n')
            this.terminal.focus()
            showToast('Linux 沙盒已恢复到干净初始状态', 'success')
          } else {
            showToast('环境重置失败，请刷新页面或使用 ?fresh=1 冷启动', 'error')
          }
        } finally {
          this.isBusy = false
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
  }

  async mount(container: HTMLElement): Promise<void> {
    const seq = ++this.loadSeq
    container.innerHTML = ''
    container.appendChild(this.root)
    this.mounted = true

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
        if (hadEmulator && this.vm.getActiveContextId() !== null) {
          this.terminal.resetDisplay()
          const resetOk = await this.vm.reset()
          if (!this.mounted || seq !== this.loadSeq) return
          if (!resetOk) return
        }
        const { rows, cols } = this.terminal.getDimensions()
        await this.bridge.syncTerminalSize(rows, cols)
        if (!this.mounted || seq !== this.loadSeq) return
        this.vm.setActiveContextId('sandbox')
        this.terminal.writeln('\x1b[32m✓ 沙盒已就绪\x1b[0m — 可直接输入 Linux 命令，或点击上方按钮一键生成练习数据。\r\n')
        this.vm.sendText('\n')
      }
      this.terminal.focus()
    } catch (err) {
      if (!this.mounted || seq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.terminal.writeln(`\r\n\x1b[31m[启动失败] ${msg}\x1b[0m`)
      this.terminal.writeln('可尝试在当前地址的 # 之前加上 ?fresh=1 启用冷启动模式。')
    }
  }

  unmount(): void {
    this.mounted = false
    this.unsubscribeVm?.()
    this.unsubscribeVm = null
  }
}
