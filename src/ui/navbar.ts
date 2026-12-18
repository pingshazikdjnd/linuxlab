import type { AppRoute, HashRouter } from '../core/router'
import type { AppStorage } from '../core/storage'
import type { CheatSheetDrawer } from './components/cheatSheetDrawer'
import { iconSvg } from './icons'

export class GlobalNavbar {
  private el: HTMLElement
  private progressBadgeEl: HTMLSpanElement
  private themeToggleBtn: HTMLButtonElement
  private navHomeBtn: HTMLButtonElement
  private navSandboxBtn: HTMLButtonElement
  private totalScenarios = 62
  private validScenarioIds: ReadonlySet<string> | null = null

  constructor(
    container: HTMLElement,
    private router: HashRouter,
    private storage: AppStorage,
    private drawer: CheatSheetDrawer,
  ) {
    this.el = document.createElement('header')
    this.el.className = 'topbar'
    this.el.innerHTML = `
      <div class="topbar-left">
        <button type="button" class="brand-btn" data-nav="home" title="返回学习大厅">
          <span class="brand-logo">${iconSvg('terminal', 15)}</span>
          <span class="brand-name">LinuxLab</span>
          <span class="brand-tag">x86 KERNEL</span>
        </button>
        <nav class="topbar-nav" aria-label="主导航">
          <button type="button" class="topbar-link" data-nav="home">
            ${iconSvg('compass', 15)}
            <span>课程大厅</span>
          </button>
          <button type="button" class="topbar-link" data-nav="sandbox">
            ${iconSvg('terminal', 15)}
            <span>自由沙盒</span>
          </button>
        </nav>
      </div>
      <div class="topbar-right">
        <span class="progress-pill" id="global-progress-pill" title="已通关关卡数">
          <span class="progress-pill-dot" aria-hidden="true"></span>
          <span id="global-progress-text">已完成 0 / 62</span>
        </span>
        <button type="button" class="topbar-theme-btn" id="toggle-theme-btn" title="切换深色 / 浅色阅读主题（终端保持高对比深色）" aria-label="切换主题">
          <span class="theme-icon" aria-hidden="true">${iconSvg('sun', 15)}</span>
          <span class="theme-label">浅色</span>
        </button>
        <button type="button" class="topbar-action-btn" id="open-cheatsheet-btn" title="打开命令速查与 BusyBox 差异手册 (Ctrl+K)">
          ${iconSvg('command', 14)}
          <span>命令速查</span>
          <kbd>Ctrl K</kbd>
        </button>
      </div>
    `
    container.appendChild(this.el)

    this.progressBadgeEl = this.el.querySelector('#global-progress-text') as HTMLSpanElement
    this.themeToggleBtn = this.el.querySelector('#toggle-theme-btn') as HTMLButtonElement
    this.navHomeBtn = this.el.querySelector('.topbar-nav [data-nav="home"]') as HTMLButtonElement
    this.navSandboxBtn = this.el.querySelector('.topbar-nav [data-nav="sandbox"]') as HTMLButtonElement

    this.el.addEventListener('click', (e) => {
      const target = e.target as HTMLElement
      const navBtn = target.closest<HTMLElement>('[data-nav]')
      if (navBtn) {
        const dest = navBtn.dataset.nav
        if (dest === 'home') this.router.navigate({ view: 'home' })
        else if (dest === 'sandbox') this.router.navigate({ view: 'sandbox' })
        return
      }
      if (target.closest('#toggle-theme-btn')) {
        const next = this.storage.getPreferences().theme === 'light' ? 'dark' : 'light'
        this.storage.updatePreferences({ theme: next })
        return
      }
      if (target.closest('#open-cheatsheet-btn')) {
        this.drawer.open()
      }
    })

    this.storage.subscribe(() => {
      this.refreshProgress()
      this.refreshThemeButton()
    })
    this.refreshProgress()
    this.refreshThemeButton()
  }

  private refreshThemeButton(): void {
    const isLight = this.storage.getPreferences().theme === 'light'
    const iconEl = this.themeToggleBtn.querySelector('.theme-icon')
    const labelEl = this.themeToggleBtn.querySelector('.theme-label')
    if (iconEl) iconEl.innerHTML = iconSvg(isLight ? 'moon' : 'sun', 15)
    if (labelEl) labelEl.textContent = isLight ? '深色' : '浅色'
    this.themeToggleBtn.setAttribute(
      'title',
      isLight ? '切换到深色黑曜石主题' : '切换到浅色阅读主题（终端保持高对比深色）',
    )
    this.themeToggleBtn.setAttribute('aria-pressed', String(isLight))
  }

  setValidScenarioIds(ids: Iterable<string>): void {
    const set = new Set(ids)
    this.validScenarioIds = set
    this.totalScenarios = set.size
    this.refreshProgress()
  }

  private refreshProgress(): void {
    const completedList = this.storage.getState().completedScenarios
    const completed = this.validScenarioIds
      ? completedList.filter((id) => this.validScenarioIds!.has(id)).length
      : completedList.length
    this.progressBadgeEl.textContent = `已完成 ${completed} / ${this.totalScenarios}`
  }

  updateActiveRoute(route: AppRoute): void {
    this.navHomeBtn.classList.toggle(
      'active',
      route.view === 'home' || route.view === 'course' || route.view === 'scenario',
    )
    this.navSandboxBtn.classList.toggle('active', route.view === 'sandbox')
  }
}
