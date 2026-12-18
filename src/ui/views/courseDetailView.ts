import { courseRepository } from '../../core/course/repository'
import {
  DIFFICULTY_LABEL,
  MODE_META,
  type CourseGroup,
  type ScenarioMode,
} from '../../core/course/types'
import type { HashRouter } from '../../core/router'
import type { AppStorage } from '../../core/storage'
import { escapeHtml, splitScenarioTitle } from '../../utils/html'
import { bindSpotlightCards, getCourseVisual, iconSvg } from '../icons'

type DetailFilter = 'all' | 'todo' | 'interactive' | ScenarioMode

export class CourseDetailView {
  private root: HTMLElement
  private currentCourse: CourseGroup | null = null
  private filter: DetailFilter = 'all'
  private unsubStorage: (() => void) | null = null
  private mounted = false
  private loadSeq = 0

  constructor(
    private router: HashRouter,
    private storage: AppStorage,
  ) {
    this.root = document.createElement('section')
    this.root.className = 'detail-view'
    this.bindEvents()
    bindSpotlightCards(this.root, '.scenario-row')
  }

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement

      if (target.closest('[data-action="back-home"]')) {
        this.router.navigate({ view: 'home' })
        return
      }

      const filterBtn = target.closest<HTMLElement>('[data-detail-filter]')
      if (filterBtn) {
        this.filter = (filterBtn.dataset.detailFilter as DetailFilter) || 'all'
        this.render()
        return
      }

      const scenarioEl = target.closest<HTMLElement>('[data-scenario-id]')
      if (scenarioEl && this.currentCourse) {
        const scenarioId = scenarioEl.dataset.scenarioId
        if (scenarioId) {
          this.router.navigate({
            view: 'scenario',
            courseId: this.currentCourse.id,
            scenarioId,
          })
        }
      }
    })

    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      const target = e.target as HTMLElement
      const scenarioEl = target.closest<HTMLElement>('[data-scenario-id]')
      if (scenarioEl) {
        e.preventDefault()
        scenarioEl.click()
      }
    })
  }

  async mount(container: HTMLElement, courseId: string): Promise<void> {
    const seq = ++this.loadSeq
    container.innerHTML = ''
    container.appendChild(this.root)
    this.mounted = true
    this.filter = 'all'
    this.root.innerHTML = `<div class="page-loading">正在加载课程详情…</div>`

    try {
      const course = await courseRepository.findCourse(courseId)
      if (!this.mounted || seq !== this.loadSeq) return
      if (!course) {
        this.currentCourse = null
        this.root.innerHTML = `
          <div class="detail-container">
            <div class="error-panel">
              未找到课程「${escapeHtml(courseId)}」。
              <button type="button" class="btn-secondary" data-action="back-home">← 返回课程大厅</button>
            </div>
          </div>
        `
        return
      }
      this.currentCourse = course
      this.unsubStorage?.()
      this.unsubStorage = this.storage.subscribe(() => {
        if (this.mounted && this.root.isConnected && this.currentCourse) this.render()
      })
      this.render()
    } catch (err) {
      if (!this.mounted || seq !== this.loadSeq) return
      const msg = err instanceof Error ? err.message : String(err)
      this.root.innerHTML = `<div class="error-panel">课程详情加载失败：${escapeHtml(msg)}</div>`
    }
  }

  unmount(): void {
    this.mounted = false
    this.unsubStorage?.()
    this.unsubStorage = null
  }

  private render(): void {
    const course = this.currentCourse
    if (!course) return

    const completedSet = new Set(this.storage.getState().completedScenarios)
    const completedCount = course.scenarios.filter((s) => completedSet.has(s.id)).length
    const totalCount = course.scenarios.length
    const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0

    const nextTodo =
      course.scenarios.find((s) => !completedSet.has(s.id)) ?? course.scenarios[0]

    const visible = course.scenarios.filter((s) => {
      if (this.filter === 'all') return true
      if (this.filter === 'todo') return !completedSet.has(s.id)
      if (this.filter === 'interactive') return s.mode !== 'reading'
      return s.mode === this.filter
    })

    const filters: Array<{ id: DetailFilter; label: string }> = [
      { id: 'all', label: `全部 (${totalCount})` },
      { id: 'todo', label: `待挑战 (${totalCount - completedCount})` },
      { id: 'interactive', label: '仅真机实操' },
      { id: 'reading', label: '深度精读' },
    ]

    const visual = getCourseVisual(course.id)

    this.root.innerHTML = `
      <div class="detail-container ${visual.themeClass}">
        <div class="detail-top-nav">
          <button type="button" class="btn-ghost" data-action="back-home">${iconSvg('arrowLeft', 15)}<span>返回课程大厅</span></button>
        </div>

        <header class="detail-hero ${visual.themeClass}">
          <div class="detail-hero-rail" aria-hidden="true"></div>
          <div class="detail-hero-info">
            <div class="detail-badges">
              <span class="mod-icon-badge">${iconSvg(visual.icon, 16)}</span>
              <span class="mod-code">${visual.code}</span>
              <span class="diff-badge diff-${course.difficulty}">${DIFFICULTY_LABEL[course.difficulty]}</span>
              <span class="detail-count-text">共 ${totalCount} 个关卡</span>
            </div>
            <h1>${escapeHtml(course.title)}</h1>
            <p>${escapeHtml(course.description)}</p>
          </div>
          <div class="detail-hero-side">
            <div class="detail-progress-box">
              <div class="detail-progress-head">
                <span>MODULE // 模块进度</span>
                <strong>${completedCount} / ${totalCount} (${pct}%)</strong>
              </div>
              <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
            </div>
            ${
              nextTodo
                ? `<button type="button" class="btn-primary full-width" data-scenario-id="${escapeHtml(nextTodo.id)}" title="${escapeHtml(nextTodo.title)}">
                    ${iconSvg('play', 14)}
                    <span>${
                      completedCount === totalCount
                        ? '本模块已通关 · 重新复习'
                        : completedCount > 0
                          ? '继续下一未完成关'
                          : '从首关开始实战'
                    }：${escapeHtml(splitScenarioTitle(nextTodo.title).mainTitle)}</span>
                  </button>`
                : ''
            }
          </div>
        </header>

        <div class="detail-filter-bar">
          <div class="pill-group">
            ${filters
              .map(
                (f) =>
                  `<button type="button" class="pill-btn ${this.filter === f.id ? 'active' : ''}" data-detail-filter="${f.id}">${f.label}</button>`,
              )
              .join('')}
          </div>
        </div>

        <div class="scenario-list">
          ${
            visible.length === 0
              ? `<div class="empty-state">${this.filter === 'todo' ? '🎉 本模块全部关卡均已完成！切换到「全部」可随时回炉复习。' : '当前筛选条件下没有关卡，切换上方筛选试试。'}</div>`
              : visible
                  .map((scenario) => {
                    const order = course.scenarios.indexOf(scenario) + 1
                    const done = completedSet.has(scenario.id)
                    const doneSteps = this.storage.getCompletedSteps(scenario.id).length
                    const modeInfo = MODE_META[scenario.mode]
                    const { mainTitle, cmdHint } = splitScenarioTitle(scenario.title)
                    const fallbackTags =
                      !cmdHint && scenario.tags && scenario.tags.length > 0
                        ? scenario.tags.slice(0, 3)
                        : []
                    return `
                      <article class="scenario-row spotlight-card ${visual.themeClass} ${done ? 'is-done' : ''}" role="button" tabindex="0" data-scenario-id="${escapeHtml(scenario.id)}">
                        <div class="scenario-index ${done ? 'done' : ''}">${done ? iconSvg('check', 15) : order}</div>
                        <div class="scenario-row-main">
                          <div class="scenario-row-meta">
                            <span class="mode-badge mode-${scenario.mode}" title="${escapeHtml(modeInfo.description)}">${modeInfo.label}</span>
                            ${
                              !done && doneSteps > 0
                                ? `<span class="in-progress-badge">已完成 ${doneSteps} 步</span>`
                                : ''
                            }
                            ${
                              scenario.estimatedMinutes
                                ? `<span class="time-badge">约 ${scenario.estimatedMinutes} 分钟</span>`
                                : ''
                            }
                          </div>
                          <div class="scenario-title-row">
                            <h3>${escapeHtml(mainTitle)}</h3>
                            ${cmdHint ? `<code class="cmd-hint-chip">${escapeHtml(cmdHint)}</code>` : ''}
                            ${fallbackTags.map((t) => `<span class="topic-tag-chip">${escapeHtml(t)}</span>`).join('')}
                          </div>
                          <p>${escapeHtml(scenario.description)}</p>
                        </div>
                        <span class="row-cta">${done ? '复习' : scenario.mode === 'reading' ? '阅读' : '实战'} ${iconSvg('arrowRight', 14)}</span>
                      </article>
                    `
                  })
                  .join('')
          }
        </div>
      </div>
    `
  }
}
