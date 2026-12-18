export type AppRoute =
  | { view: 'home' }
  | { view: 'course'; courseId: string }
  | { view: 'scenario'; courseId: string; scenarioId: string; stepIndex?: number }
  | { view: 'sandbox' }

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export function parseHash(hash: string): AppRoute {
  const clean = hash.replace(/^#\/?/, '').trim()
  if (!clean || clean === 'home') {
    return { view: 'home' }
  }
  if (clean === 'sandbox') {
    return { view: 'sandbox' }
  }
  const parts = clean.split('/').map(safeDecode)
  if (parts[0] === 'course' && parts[1]) {
    return { view: 'course', courseId: parts[1] }
  }
  if (parts[0] === 'scenario' && parts[1] && parts[2]) {
    const parsedStep = parts[3] !== undefined ? Number.parseInt(parts[3], 10) : undefined
    return {
      view: 'scenario',
      courseId: parts[1],
      scenarioId: parts[2],
      stepIndex: parsedStep !== undefined && Number.isFinite(parsedStep) && parsedStep >= 0 ? parsedStep : undefined,
    }
  }
  return { view: 'home' }
}

export function buildHash(route: AppRoute): string {
  switch (route.view) {
    case 'home':
      return '#home'
    case 'sandbox':
      return '#sandbox'
    case 'course':
      return `#course/${encodeURIComponent(route.courseId)}`
    case 'scenario': {
      const base = `#scenario/${encodeURIComponent(route.courseId)}/${encodeURIComponent(route.scenarioId)}`
      return route.stepIndex !== undefined && route.stepIndex > 0 ? `${base}/${route.stepIndex}` : base
    }
  }
}

export class HashRouter {
  private listeners = new Set<(route: AppRoute) => void>()
  private current: AppRoute

  constructor() {
    this.current = parseHash(window.location.hash)
    window.addEventListener('hashchange', this.handleHashChange)
  }

  private handleHashChange = (): void => {
    this.current = parseHash(window.location.hash)
    for (const listener of this.listeners) {
      listener(this.current)
    }
  }

  getRoute(): AppRoute {
    return this.current
  }

  navigate(route: AppRoute, options?: { replace?: boolean; silent?: boolean; force?: boolean }): void {
    const targetHash = buildHash(route)
    if (options?.silent) {
      this.current = route
      if (window.location.hash !== targetHash) {
        if (options.replace) {
          window.history.replaceState(null, '', targetHash)
        } else {
          window.history.pushState(null, '', targetHash)
        }
      }
      return
    }
    if (window.location.hash === targetHash) {
      if (!options?.force) return
      this.current = route
      for (const listener of this.listeners) {
        listener(this.current)
      }
      return
    }
    if (options?.replace) {
      window.history.replaceState(null, '', targetHash)
      this.handleHashChange()
    } else {
      window.location.hash = targetHash
    }
  }

  subscribe(listener: (route: AppRoute) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  destroy(): void {
    window.removeEventListener('hashchange', this.handleHashChange)
    this.listeners.clear()
  }
}
