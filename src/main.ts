import './styles/app.css'
import { courseRepository } from './core/course/repository'
import { HashRouter, type AppRoute } from './core/router'
import { appStorage, type ThemeMode } from './core/storage'
import { TerminalController } from './core/terminal/terminalController'
import { VmBridge } from './core/vm/vmBridge'
import { vmEngine } from './core/vm/vmEngine'
import { CheatSheetDrawer } from './ui/components/cheatSheetDrawer'
import { GlobalNavbar } from './ui/navbar'
import { CourseDetailView } from './ui/views/courseDetailView'
import { HomeView } from './ui/views/homeView'
import { SandboxView } from './ui/views/sandboxView'
import { WorkspaceView } from './ui/views/workspaceView'

interface MountableView {
  unmount(): void
}

function applyDocumentTheme(theme: ThemeMode, suppressTransition = false): void {
  const root = document.documentElement
  if (suppressTransition && root.dataset.theme && root.dataset.theme !== theme) {
    root.classList.add('theme-switching')
    root.dataset.theme = theme
    // 强制一次同步样式结算，再于下一帧恢复常规 hover 过渡
    void root.offsetWidth
    window.requestAnimationFrame(() => {
      root.classList.remove('theme-switching')
    })
  } else {
    root.dataset.theme = theme
  }
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', theme === 'light' ? '#f5f7fc' : '#070a10')
  }
}

function bootstrap(): void {
  applyDocumentTheme(appStorage.getPreferences().theme, false)
  appStorage.subscribe((state) => {
    applyDocumentTheme(state.preferences.theme, true)
  })

  const navbarRoot = document.getElementById('navbar-root')
  const viewRoot = document.getElementById('view-root')
  if (!navbarRoot || !viewRoot) {
    throw new Error('缺少 #navbar-root 或 #view-root 挂载节点')
  }

  const router = new HashRouter()
  const bridge = new VmBridge(vmEngine)
  const terminal = new TerminalController(
    vmEngine,
    bridge,
    appStorage.getPreferences().terminalFontSize,
  )
  const drawer = new CheatSheetDrawer()
  const navbar = new GlobalNavbar(navbarRoot, router, appStorage, drawer)

  const homeView = new HomeView(router, appStorage, drawer)
  const courseDetailView = new CourseDetailView(router, appStorage)
  const workspaceView = new WorkspaceView(router, vmEngine, bridge, terminal, appStorage, drawer)
  const sandboxView = new SandboxView(vmEngine, bridge, terminal, appStorage, drawer)

  let activeView: MountableView | null = null
  let pauseTimer: number | undefined

  // 预拉取有效关卡集合用于顶栏进度胶囊统计
  courseRepository
    .getCourses()
    .then((courses) => {
      const ids = courses.flatMap((c) => c.scenarios.map((s) => s.id))
      navbar.setValidScenarioIds(ids)
    })
    .catch(() => {
      // 首页视图会展示详细错误提示
    })

  const renderRoute = async (route: AppRoute): Promise<void> => {
    activeView?.unmount()
    navbar.updateActiveRoute(route)

    if (pauseTimer !== undefined) {
      window.clearTimeout(pauseTimer)
      pauseTimer = undefined
    }

    // 工作台与沙盒使用全屏视口锁高布局；大厅与课程详情允许自然页面滚动
    const isFullHeight = route.view === 'scenario' || route.view === 'sandbox'
    document.body.classList.toggle('viewport-locked', isFullHeight)
    if (!isFullHeight && vmEngine.hasEmulator()) {
      pauseTimer = window.setTimeout(() => {
        pauseTimer = undefined
        const current = router.getRoute()
        if (current.view !== 'scenario' && current.view !== 'sandbox') {
          void vmEngine.pause()
        }
      }, 1500)
    }

    switch (route.view) {
      case 'home':
        activeView = homeView
        await homeView.mount(viewRoot)
        break
      case 'course':
        activeView = courseDetailView
        await courseDetailView.mount(viewRoot, route.courseId)
        break
      case 'scenario':
        activeView = workspaceView
        await workspaceView.mount(viewRoot, route.courseId, route.scenarioId, route.stepIndex)
        break
      case 'sandbox':
        activeView = sandboxView
        await sandboxView.mount(viewRoot)
        break
    }
  }

  router.subscribe((route) => {
    void renderRoute(route)
  })
  void renderRoute(router.getRoute())
}

bootstrap()
