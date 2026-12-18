import { courseRepository } from '../../core/course/repository'
import { highlightCode } from '../../core/course/syntaxHighlight'
import {
  DIFFICULTY_LABEL,
  MODE_META,
  type CourseDifficulty,
  type CourseGroup,
  type ScenarioMode,
  type ScenarioSummary,
} from '../../core/course/types'
import type { HashRouter } from '../../core/router'
import type { AppStorage } from '../../core/storage'
import { escapeHtml, splitScenarioTitle } from '../../utils/html'
import type { CheatSheetDrawer } from '../components/cheatSheetDrawer'
import { showConfirmDialog } from '../components/confirmDialog'
import { showToast } from '../components/toast'
import { bindSpotlightCards, getCourseVisual, iconSvg } from '../icons'

type ModeFilter = 'all' | 'interactive' | ScenarioMode
type DifficultyFilter = 'all' | CourseDifficulty

interface ConsoleDemoItem {
  tag: string
  cmd: string
  out: string
}

const HERO_DEMO_COMMANDS: readonly ConsoleDemoItem[] = [
  {
    tag: 'LOG // AWK',
    cmd: "awk '{print $1}' access.log | sort | uniq -c | sort -nr | head -n 3",
    out: '  482 192.168.1.25   # 异常高频 IP 锁定',
  },
  {
    tag: 'SRE // MEM',
    cmd: 'grep -E "MemTotal|MemFree|Cached" /proc/meminfo',
    out: 'Cached:    14208 kB  # 内核页缓存充裕，非内存泄漏',
  },
  {
    tag: 'OPS // FIND',
    cmd: 'find /var/log -name "*.log" -size +1024k -exec ls -lh {} +',
    out: '-rw-r--r-- 1 root root 2.4M /var/log/app-error.log',
  },
  {
    tag: 'VFS // LINK',
    cmd: 'ls -ld /opt/app/current && readlink /opt/app/current',
    out: 'lrwxrwxrwx /opt/app/current -> /opt/app/releases/v2.4.1',
  },
]

export class HomeView {
  private root: HTMLElement
  private courses: CourseGroup[] = []
  private query = ''
  private modeFilter: ModeFilter = 'all'
  private diffFilter: DifficultyFilter = 'all'
  private unsubStorage: (() => void) | null = null
  private mounted = false
  private loadSeq = 0
  private demoTimer: number | undefined
  private demoIndex = 0
  private demoCharIndex = 0
  private demoPhase: 'typing' | 'holding' = 'typing'

  constructor(
    private router: HashRouter,
    private storage: AppStorage,
    private drawer: CheatSheetDrawer,
  ) {
    this.root = document.createElement('section')
    this.root.className = 'home-view'
    this.bindEvents()
    bindSpotlightCards(this.root, '.course-card, .scenario-row')
  }

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement

      const scenarioLink = target.closest<HTMLElement>('[data-open-scenario]')
      if (scenarioLink) {
        const courseId = scenarioLink.dataset.courseId
        const scenarioId = scenarioLink.dataset.openScenario
        const stepStr = scenarioLink.dataset.stepIndex
        if (courseId && scenarioId) {
          const stepIndex = stepStr ? Number.parseInt(stepStr, 10) : undefined
          this.router.navigate({ view: 'scenario', courseId, scenarioId, stepIndex })
        }
        return
      }

      const courseCard = target.closest<HTMLElement>('[data-open-course]')
      if (courseCard) {
        const courseId = courseCard.dataset.openCourse
        if (courseId) this.router.navigate({ view: 'course', courseId })
        return
      }

      const modeBtn = target.closest<HTMLElement>('[data-mode-filter]')
      if (modeBtn) {
        this.modeFilter = (modeBtn.dataset.modeFilter as ModeFilter) || 'all'
        this.renderDynamicArea()
        return
      }

      const diffBtn = target.closest<HTMLElement>('[data-diff-filter]')
      if (diffBtn) {
        this.diffFilter = (diffBtn.dataset.diffFilter as DifficultyFilter) || 'all'
        this.renderDynamicArea()
        return
      }

      const actionBtn = target.closest<HTMLElement>('[data-action]')
      if (!actionBtn) return
      const action = actionBtn.dataset.action
      if (action === 'open-sandbox') {
        this.router.navigate({ view: 'sandbox' })
      } else if (action === 'open-cheatsheet') {
        this.drawer.open()
      } else if (action === 'next-demo') {
        this.advanceDemoManual()
      } else if (action === 'reset-progress') {
        void showConfirmDialog({
          title: '清空学习进度',
          message: '确定要清空所有关卡与步骤的完成记录吗？你的终端字号、主题与分栏偏好会保留。',
          confirmText: '确认清空',
          cancelText: '暂不清空',
          tone: 'danger',
        }).then((confirmed) => {
          if (!confirmed || !this.mounted) return
          this.storage.resetProgress()
          showToast('学习进度已重置', 'info')
          this.render()
        })
      }
    })

    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      const target = e.target as HTMLElement
      const interactiveCard = target.closest<HTMLElement>('[data-open-scenario], [data-open-course]')
      if (interactiveCard) {
        e.preventDefault()
        interactiveCard.click()
      }
    })

    this.root.addEventListener('input', (e) => {
      const target = e.target as HTMLElement
      if (target.id === 'home-search-input') {
        this.query = (target as HTMLInputElement).value.trim()
        this.renderDynamicArea()
      }
    })
  }

  async mount(container: HTMLElement): Promise<void> {
    const seq = ++this.loadSeq
    container.innerHTML = ''
    container.appendChild(this.root)
    this.mounted = true

    if (this.courses.length === 0) {
      this.root.innerHTML = `<div class="page-loading">正在加载课程目录…</div>`
      try {
        const loaded = await courseRepository.getCourses()
        if (!this.mounted || seq !== this.loadSeq) return
        this.courses = loaded
      } catch (err) {
        if (!this.mounted || seq !== this.loadSeq) return
        const msg = err instanceof Error ? err.message : String(err)
        this.root.innerHTML = `<div class="error-panel">课程目录加载失败：${escapeHtml(msg)}。请检查网络连接后刷新重试（本地开发请确认已启动预览或开发服务）。</div>`
        return
      }
    }

    if (!this.mounted || seq !== this.loadSeq) return
    this.unsubStorage?.()
    this.unsubStorage = this.storage.subscribe(() => {
      if (this.mounted && this.root.isConnected) this.renderDynamicArea()
    })

    this.render()
  }

  unmount(): void {
    this.mounted = false
    this.stopDemoLoop()
    this.unsubStorage?.()
    this.unsubStorage = null
  }

  private stopDemoLoop(): void {
    if (this.demoTimer !== undefined) {
      window.clearTimeout(this.demoTimer)
      this.demoTimer = undefined
    }
  }

  private prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  }

  private renderDemoFrame(showOutput: boolean): void {
    const cmdEl = this.root.querySelector<HTMLElement>('#hero-demo-cmd')
    const outEl = this.root.querySelector<HTMLElement>('#hero-demo-out')
    const tagEl = this.root.querySelector<HTMLElement>('#hero-demo-tag')
    if (!cmdEl || !outEl || !tagEl) return

    const item = HERO_DEMO_COMMANDS[this.demoIndex]
    const slice = item.cmd.slice(0, this.demoCharIndex)
    tagEl.textContent = item.tag
    cmdEl.innerHTML = highlightCode(slice, 'bash')
    outEl.textContent = showOutput ? item.out : ''
    outEl.classList.toggle('visible', showOutput)
  }

  private startDemoLoop(): void {
    this.stopDemoLoop()
    if (!this.mounted) return

    if (this.prefersReducedMotion()) {
      const item = HERO_DEMO_COMMANDS[this.demoIndex]
      this.demoCharIndex = item.cmd.length
      this.demoPhase = 'holding'
      this.renderDemoFrame(true)
      return
    }

    this.demoCharIndex = 0
    this.demoPhase = 'typing'
    this.renderDemoFrame(false)

    const tick = () => {
      if (!this.mounted || !this.root.isConnected) return
      if (typeof document !== 'undefined' && document.hidden) {
        this.demoTimer = window.setTimeout(tick, 600)
        return
      }

      const item = HERO_DEMO_COMMANDS[this.demoIndex]
      if (this.demoPhase === 'typing') {
        this.demoCharIndex = Math.min(item.cmd.length, this.demoCharIndex + 2)
        const done = this.demoCharIndex >= item.cmd.length
        this.renderDemoFrame(done)
        if (done) {
          this.demoPhase = 'holding'
          this.demoTimer = window.setTimeout(tick, 3200)
        } else {
          this.demoTimer = window.setTimeout(tick, 38)
        }
      } else {
        this.demoIndex = (this.demoIndex + 1) % HERO_DEMO_COMMANDS.length
        this.demoCharIndex = 0
        this.demoPhase = 'typing'
        this.renderDemoFrame(false)
        this.demoTimer = window.setTimeout(tick, 260)
      }
    }

    this.demoTimer = window.setTimeout(tick, 320)
  }

  private advanceDemoManual(): void {
    this.demoIndex = (this.demoIndex + 1) % HERO_DEMO_COMMANDS.length
    this.startDemoLoop()
  }

  private matchesMode(mode: ScenarioMode): boolean {
    if (this.modeFilter === 'all') return true
    if (this.modeFilter === 'interactive') return mode === 'hands-on' || mode === 'partial'
    return mode === this.modeFilter
  }

  private render(): void {
    this.stopDemoLoop()
    const allScenarios = this.courses.flatMap((c) => c.scenarios)
    const totalCount = allScenarios.length
    const interactiveCount = allScenarios.filter((s) => s.mode !== 'reading').length
    const completedSet = new Set(this.storage.getState().completedScenarios)
    const completedCount = allScenarios.filter((s) => completedSet.has(s.id)).length
    const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0

    const last = this.storage.getLastVisited()
    let continueBlock = ''
    if (last) {
      const course = this.courses.find((c) => c.id === last.courseId)
      const scenario = course?.scenarios.find((s) => s.id === last.scenarioId)
      if (course && scenario) {
        const { mainTitle } = splitScenarioTitle(scenario.title)
        continueBlock = `
          <button type="button" class="btn-primary hero-cta-primary" data-open-scenario="${escapeHtml(scenario.id)}" data-course-id="${escapeHtml(course.id)}" data-step-index="${last.stepIndex}" title="${escapeHtml(scenario.title)}">
            ${iconSvg('play', 15)}
            <span>继续学习：${escapeHtml(mainTitle)}</span>
          </button>
        `
      }
    }

    if (!continueBlock && this.courses[0]?.scenarios[0]) {
      const firstCourse = this.courses[0]
      const firstScenario = firstCourse.scenarios[0]
      continueBlock = `
        <button type="button" class="btn-primary hero-cta-primary" data-open-scenario="${escapeHtml(firstScenario.id)}" data-course-id="${escapeHtml(firstCourse.id)}">
          ${iconSvg('play', 15)}
          <span>从第 1 关开启真机实战</span>
        </button>
      `
    }

    this.root.innerHTML = `
      <div class="home-container">
        <section class="hero-card">
          <div class="hero-main">
            <div class="hero-kicker">
              <span class="live-dot" aria-hidden="true"></span>
              <span>纯离线运行 · 浏览器 x86 真机内核 · 快照秒级恢复</span>
            </div>
            <h1 class="hero-title">
              Linux 命令行<span class="hero-title-accent">实战工作台</span><span class="hero-cursor" aria-hidden="true"></span>
            </h1>
            <p class="hero-desc">
              拒绝枯燥背参数——每一关都从真实开发与运维现场切入，在浏览器里的真实 Linux 内核中亲手验证、排错并一键验收。
            </p>
            <div class="hero-metrics">
              <span class="hero-metric-chip"><strong>${totalCount}</strong> 关系统化路径</span>
              <span class="hero-metric-chip"><strong>${interactiveCount}</strong> 关真机实操</span>
              <span class="hero-metric-chip"><strong>0</strong> 后端 · 纯本地 WASM</span>
            </div>
            <div class="hero-actions">
              ${continueBlock}
              <button type="button" class="btn-secondary" data-action="open-sandbox">
                ${iconSvg('terminal', 15)}
                <span>进入自由沙盒</span>
              </button>
              <button type="button" class="btn-ghost" data-action="open-cheatsheet">
                ${iconSvg('command', 15)}
                <span>命令速查</span>
              </button>
            </div>
          </div>

          <div class="hero-stats">
            <div class="hero-console">
              <div class="console-topbar">
                <div class="window-dots" aria-hidden="true">
                  <span class="wdot wdot-red"></span>
                  <span class="wdot wdot-yellow"></span>
                  <span class="wdot wdot-green"></span>
                </div>
                <span class="console-host">root@linuxlab:~ — ttyS0</span>
                <button type="button" class="console-tag-btn" id="hero-demo-tag" data-action="next-demo" title="点击切换演示命令">LOG // AWK</button>
              </div>
              <div class="console-demo" data-action="next-demo" title="点击切换下一条实战排错演示">
                <div class="console-line">
                  <span class="console-prompt">root@linuxlab:~#</span>
                  <code class="console-cmd" id="hero-demo-cmd"></code><span class="console-caret" aria-hidden="true"></span>
                </div>
                <div class="console-out" id="hero-demo-out"></div>
              </div>
              <div class="console-telemetry">
                <div class="telemetry-head">
                  <span class="telemetry-label">MASTERY // 总体通关进度</span>
                  <div class="telemetry-value">
                    <strong>${completedCount}</strong><span> / ${totalCount} 关 · ${pct}%</span>
                  </div>
                </div>
                <div class="progress-bar console-progress"><div class="progress-fill" style="width:${pct}%"></div></div>
                <div class="stat-foot">
                  <span class="telemetry-sub">Linux 2.6.34 · BusyBox 1.21 · 32MB VM</span>
                  ${completedCount > 0 ? `<button type="button" class="link-btn muted" data-action="reset-progress">重置进度</button>` : ''}
                </div>
              </div>
            </div>

            <details class="path-accordion">
              <summary>
                ${iconSvg('sparkles', 14)}
                <span>推荐通关路线（零基础 → 线上排障）</span>
              </summary>
              <ol class="path-steps">
                <li><strong>建立肌肉记忆</strong>：拿下「Linux 核心基础」前 6 关，把路径、权限、find、inode 与流式归档变成条件反射</li>
                <li><strong>驯服文本流</strong>：打通 sort / uniq / cut / diff 与 sed / grep / awk，学会一条管道搞定日志清洗与聚合</li>
                <li><strong>直面生产故障</strong>：练透进程信号、环境变量与作业控制，再进「故障排查」实战 CPU、磁盘、句柄与内核日志定位</li>
                <li><strong>打通研发全链路</strong>：精读 Git 底层对象模型与 Kubernetes 网络存储专题，把单机内功延伸到团队协作与云原生</li>
              </ol>
            </details>
          </div>
        </section>

        <section class="filter-bar">
          <div class="search-wrap">
            <span class="search-icon">${iconSvg('search', 16)}</span>
            <input
              type="search"
              id="home-search-input"
              class="search-input"
              aria-label="搜索课程、命令或关卡"
              value="${escapeHtml(this.query)}"
              placeholder="搜索命令、主题或关卡（如 awk、tar、权限、磁盘、git、grep）…"
            />
          </div>
          <div class="filter-groups">
            <div class="pill-group" id="mode-filter-group"></div>
            <div class="pill-group" id="diff-filter-group"></div>
          </div>
        </section>

        <div id="home-dynamic-area"></div>
      </div>
    `

    this.renderDynamicArea()
    this.startDemoLoop()
  }

  private renderDynamicArea(): void {
    const modeGroup = this.root.querySelector('#mode-filter-group')
    const diffGroup = this.root.querySelector('#diff-filter-group')
    const dynamicEl = this.root.querySelector('#home-dynamic-area')
    if (!modeGroup || !diffGroup || !dynamicEl) return

    const modeOptions: Array<{ id: ModeFilter; label: string }> = [
      { id: 'all', label: '全部模式' },
      { id: 'interactive', label: '真机实操优先' },
      { id: 'hands-on', label: '真机实操' },
      { id: 'partial', label: '适配实操' },
      { id: 'reading', label: '深度精读' },
    ]
    modeGroup.innerHTML = modeOptions
      .map(
        (m) =>
          `<button type="button" class="pill-btn ${this.modeFilter === m.id ? 'active' : ''}" data-mode-filter="${m.id}">${m.label}</button>`,
      )
      .join('')

    const diffOptions: Array<{ id: DifficultyFilter; label: string }> = [
      { id: 'all', label: '全部难度' },
      { id: 'Beginner', label: '入门' },
      { id: 'Intermediate', label: '进阶' },
      { id: 'Advanced', label: '实战' },
    ]
    diffGroup.innerHTML = diffOptions
      .map(
        (d) =>
          `<button type="button" class="pill-btn ${this.diffFilter === d.id ? 'active' : ''}" data-diff-filter="${d.id}">${d.label}</button>`,
      )
      .join('')

    const q = this.query.toLowerCase()
    const completedSet = new Set(this.storage.getState().completedScenarios)

    // 搜索关键词激活时，优先直接展示匹配的关卡列表，点击直达工作台
    if (q) {
      const hits: Array<{ course: CourseGroup; scenario: ScenarioSummary }> = []
      for (const course of this.courses) {
        if (this.diffFilter !== 'all' && course.difficulty !== this.diffFilter) continue
        for (const scenario of course.scenarios) {
          if (!this.matchesMode(scenario.mode)) continue
          const haystack = `${course.title} ${scenario.id} ${scenario.title} ${scenario.description} ${(scenario.tags ?? []).join(' ')}`.toLowerCase()
          if (haystack.includes(q)) {
            hits.push({ course, scenario })
          }
        }
      }

      if (hits.length === 0) {
        dynamicEl.innerHTML = `<div class="empty-state">没有找到和「${escapeHtml(this.query)}」匹配的关卡——试试放宽筛选，或直接按 <kbd>Ctrl+K</kbd> 打开命令速查手册。</div>`
        return
      }

      dynamicEl.innerHTML = `
        <div class="search-results-header">找到 <strong>${hits.length}</strong> 个匹配关卡</div>
        <div class="scenario-search-list">
          ${hits
            .map(({ course, scenario }) => {
              const done = completedSet.has(scenario.id)
              const modeInfo = MODE_META[scenario.mode]
              const visual = getCourseVisual(course.id)
              const { mainTitle, cmdHint } = splitScenarioTitle(scenario.title)
              return `
                <article class="scenario-row spotlight-card ${visual.themeClass} ${done ? 'is-done' : ''}" role="button" tabindex="0" data-open-scenario="${escapeHtml(scenario.id)}" data-course-id="${escapeHtml(course.id)}">
                  <div class="scenario-row-main">
                    <div class="scenario-row-meta">
                      <span class="course-crumb">${escapeHtml(course.title)}</span>
                      <span class="mode-badge mode-${scenario.mode}">${modeInfo.label}</span>
                      ${done ? `<span class="done-badge">${iconSvg('check', 13)} 已完成</span>` : ''}
                    </div>
                    <div class="scenario-title-row">
                      <h3>${escapeHtml(mainTitle)}</h3>
                      ${cmdHint ? `<code class="cmd-hint-chip">${escapeHtml(cmdHint)}</code>` : ''}
                    </div>
                    <p>${escapeHtml(scenario.description)}</p>
                  </div>
                  <span class="row-cta">${scenario.mode === 'reading' ? '阅读' : '实战'} ${iconSvg('arrowRight', 14)}</span>
                </article>
              `
            })
            .join('')}
        </div>
      `
      return
    }

    // 默认按模块卡片网格展示
    const filteredCourses = this.courses
      .filter((c) => this.diffFilter === 'all' || c.difficulty === this.diffFilter)
      .map((course) => ({
        course,
        visibleScenarios: course.scenarios.filter((s) => this.matchesMode(s.mode)),
      }))
      .filter((entry) => entry.visibleScenarios.length > 0)

    if (filteredCourses.length === 0) {
      dynamicEl.innerHTML = `<div class="empty-state">当前筛选条件下暂无课程，请放宽模式或难度筛选。</div>`
      return
    }

    dynamicEl.innerHTML = `
      <div class="course-grid">
        ${filteredCourses
          .map(({ course, visibleScenarios }, idx) => {
            const total = course.scenarios.length
            const done = course.scenarios.filter((s) => completedSet.has(s.id)).length
            const pct = total > 0 ? Math.round((done / total) * 100) : 0
            const handsOn = visibleScenarios.filter((s) => s.mode === 'hands-on').length
            const partial = visibleScenarios.filter((s) => s.mode === 'partial').length
            const reading = visibleScenarios.filter((s) => s.mode === 'reading').length
            const isComplete = total > 0 && done === total
            const visual = getCourseVisual(course.id)

            return `
              <article
                class="course-card spotlight-card ${visual.themeClass} ${isComplete ? 'is-complete' : ''}"
                style="--card-index:${idx}"
                role="button"
                tabindex="0"
                data-open-course="${escapeHtml(course.id)}"
              >
                <div class="course-card-rail" aria-hidden="true"></div>
                <div class="course-card-top">
                  <div class="course-mod-id">
                    <span class="mod-icon-badge">${iconSvg(visual.icon, 16)}</span>
                    <span class="mod-code">${visual.code}</span>
                  </div>
                  <div class="course-card-top-right">
                    ${isComplete ? `<span class="complete-ribbon">${iconSvg('check', 12)} 已通关</span>` : ''}
                    <span class="diff-badge diff-${course.difficulty}">${DIFFICULTY_LABEL[course.difficulty]}</span>
                    <span class="course-count">${visibleScenarios.length} 关</span>
                  </div>
                </div>
                <h3>${escapeHtml(course.title)}</h3>
                <p class="course-card-desc">${escapeHtml(course.description)}</p>
                <div class="course-card-progress">
                  <div class="progress-bar small"><div class="progress-fill" style="width:${pct}%"></div></div>
                  <span class="progress-text">${done}/${total}</span>
                </div>
                <div class="course-card-footer">
                  <div class="mode-dots">
                    ${handsOn ? `<span class="dot-hands">● 真机实操 ${handsOn}</span>` : ''}
                    ${partial ? `<span class="dot-partial">● 适配实操 ${partial}</span>` : ''}
                    ${reading ? `<span class="dot-reading">● 深度精读 ${reading}</span>` : ''}
                  </div>
                  <span class="card-enter">进入 ${iconSvg('arrowRight', 14)}</span>
                </div>
              </article>
            `
          })
          .join('')}
      </div>
    `
  }
}
