export type IconName =
  | 'terminal'
  | 'play'
  | 'book'
  | 'search'
  | 'sun'
  | 'moon'
  | 'command'
  | 'reset'
  | 'check'
  | 'checkCircle'
  | 'target'
  | 'arrowRight'
  | 'arrowLeft'
  | 'sliders'
  | 'eraser'
  | 'close'
  | 'layers'
  | 'zap'
  | 'cpu'
  | 'gitBranch'
  | 'cloud'
  | 'compass'
  | 'sparkles'
  | 'layoutSplit'

const ICON_PATHS: Record<IconName, string> = {
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  command: '<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
  arrowRight: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
  arrowLeft: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4"/>',
  gitBranch: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  sparkles: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z"/>',
  layoutSplit: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/>',
}

export function iconSvg(name: IconName, size = 16, extraClass = ''): string {
  const cls = extraClass ? `ui-icon ${extraClass}` : 'ui-icon'
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`
}

export interface CourseVisualMeta {
  code: string
  icon: IconName
  themeClass: string
}

const COURSE_VISUAL_MAP: Record<string, CourseVisualMeta> = {
  'linux-fundamentals': { code: 'CORE // 01', icon: 'terminal', themeClass: 'mod-emerald' },
  'linux-practical-labs': { code: 'LABS // 02', icon: 'layers', themeClass: 'mod-cyan' },
  'linux-advanced': { code: 'ADV // 03', icon: 'cpu', themeClass: 'mod-violet' },
  'linux-troubleshooting': { code: 'SRE // 04', icon: 'zap', themeClass: 'mod-rose' },
  'git-fundamentals': { code: 'GIT // 05', icon: 'gitBranch', themeClass: 'mod-amber' },
  'cloud-native-reading': { code: 'K8S // 06', icon: 'cloud', themeClass: 'mod-sky' },
}

export function getCourseVisual(courseId: string): CourseVisualMeta {
  return (
    COURSE_VISUAL_MAP[courseId] ?? {
      code: 'MOD // 00',
      icon: 'compass',
      themeClass: 'mod-emerald',
    }
  )
}

/**
 * 轻量指针跟随聚光效（零依赖单事件委托，仅细指针桌面端激活）。
 */
export function bindSpotlightCards(container: HTMLElement, selector: string): void {
  container.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return
    const card = (e.target as HTMLElement).closest<HTMLElement>(selector)
    if (!card) return
    const rect = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`)
    card.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`)
  })
}
