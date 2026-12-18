const STORAGE_KEY = 'linuxlab:state:v2'

export type ThemeMode = 'dark' | 'light'

export interface UserPreferences {
  terminalFontSize: number
  docFontSize: number
  allowQuickSend: boolean
  splitRatio: number
  theme: ThemeMode
}

export interface LastVisited {
  courseId: string
  scenarioId: string
  stepIndex: number
  updatedAt: number
}

export interface PersistedState {
  version: 2
  completedSteps: Record<string, number[]>
  completedScenarios: string[]
  lastVisited: LastVisited | null
  preferences: UserPreferences
}

const DEFAULT_PREFERENCES: UserPreferences = {
  terminalFontSize: 14,
  docFontSize: 15,
  allowQuickSend: false,
  splitRatio: 0.47,
  theme: 'dark',
}

function createDefaultState(): PersistedState {
  return {
    version: 2,
    completedSteps: {},
    completedScenarios: [],
    lastVisited: null,
    preferences: { ...DEFAULT_PREFERENCES },
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

function normalizeStepIndices(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const valid = new Set<number>()
  for (const item of raw) {
    if (typeof item === 'number' && Number.isInteger(item) && item >= 0) {
      valid.add(item)
    }
  }
  return Array.from(valid).sort((a, b) => a - b)
}

type ChangeListener = (state: PersistedState) => void

export class AppStorage {
  private state: PersistedState
  private listeners = new Set<ChangeListener>()

  constructor() {
    this.state = this.load()
  }

  private load(): PersistedState {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      if (!raw) return createDefaultState()
      const parsed = JSON.parse(raw) as unknown
      if (!isPlainObject(parsed) || parsed.version !== 2) return createDefaultState()

      const completedSteps: Record<string, number[]> = {}
      if (isPlainObject(parsed.completedSteps)) {
        for (const [key, val] of Object.entries(parsed.completedSteps)) {
          if (!key) continue
          const steps = normalizeStepIndices(val)
          if (steps.length > 0) {
            completedSteps[key] = steps
          }
        }
      }

      const completedScenariosSet = new Set<string>()
      if (Array.isArray(parsed.completedScenarios)) {
        for (const item of parsed.completedScenarios) {
          if (typeof item === 'string' && item.trim().length > 0) {
            completedScenariosSet.add(item)
          }
        }
      }

      let lastVisited: LastVisited | null = null
      if (isPlainObject(parsed.lastVisited)) {
        const lv = parsed.lastVisited
        if (
          typeof lv.courseId === 'string' &&
          lv.courseId.trim().length > 0 &&
          typeof lv.scenarioId === 'string' &&
          lv.scenarioId.trim().length > 0 &&
          typeof lv.stepIndex === 'number' &&
          Number.isInteger(lv.stepIndex) &&
          lv.stepIndex >= 0 &&
          typeof lv.updatedAt === 'number' &&
          Number.isFinite(lv.updatedAt)
        ) {
          lastVisited = {
            courseId: lv.courseId,
            scenarioId: lv.scenarioId,
            stepIndex: lv.stepIndex,
            updatedAt: lv.updatedAt,
          }
        }
      }

      const rawPrefs = isPlainObject(parsed.preferences) ? parsed.preferences : {}
      const rawFont = rawPrefs.terminalFontSize
      const terminalFontSize =
        typeof rawFont === 'number' && Number.isFinite(rawFont)
          ? Math.max(12, Math.min(20, Math.round(rawFont)))
          : DEFAULT_PREFERENCES.terminalFontSize
      const rawDocFont = rawPrefs.docFontSize
      const docFontSize =
        typeof rawDocFont === 'number' && Number.isFinite(rawDocFont)
          ? Math.max(13, Math.min(20, Math.round(rawDocFont)))
          : DEFAULT_PREFERENCES.docFontSize
      const rawRatio = rawPrefs.splitRatio
      const splitRatio =
        typeof rawRatio === 'number' && Number.isFinite(rawRatio)
          ? Math.max(0.28, Math.min(0.72, rawRatio))
          : DEFAULT_PREFERENCES.splitRatio
      const allowQuickSend =
        rawPrefs.allowQuickSend !== undefined
          ? Boolean(rawPrefs.allowQuickSend)
          : DEFAULT_PREFERENCES.allowQuickSend
      const theme: ThemeMode =
        rawPrefs.theme === 'light' || rawPrefs.theme === 'dark'
          ? rawPrefs.theme
          : DEFAULT_PREFERENCES.theme

      return {
        version: 2,
        completedSteps,
        completedScenarios: Array.from(completedScenariosSet),
        lastVisited,
        preferences: {
          terminalFontSize,
          docFontSize,
          allowQuickSend,
          splitRatio,
          theme,
        },
      }
    } catch {
      return createDefaultState()
    }
  }

  private save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state))
    } catch {
      // 隐私模式或存储满时静默降级为内存态
    }
    for (const listener of this.listeners) {
      listener(this.state)
    }
  }

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getState(): Readonly<PersistedState> {
    return this.state
  }

  getPreferences(): Readonly<UserPreferences> {
    return this.state.preferences
  }

  updatePreferences(patch: Partial<UserPreferences>): void {
    this.state = {
      ...this.state,
      preferences: {
        ...this.state.preferences,
        ...patch,
      },
    }
    this.save()
  }

  getCompletedSteps(scenarioId: string): number[] {
    return this.state.completedSteps[scenarioId] ?? []
  }

  isStepCompleted(scenarioId: string, stepIndex: number): boolean {
    return this.getCompletedSteps(scenarioId).includes(stepIndex)
  }

  isScenarioCompleted(scenarioId: string): boolean {
    return this.state.completedScenarios.includes(scenarioId)
  }

  markStepCompleted(scenarioId: string, stepIndex: number, totalSteps: number): void {
    if (!Number.isInteger(stepIndex) || stepIndex < 0) return
    const existing = new Set(this.getCompletedSteps(scenarioId))
    existing.add(stepIndex)
    const sorted = Array.from(existing).sort((a, b) => a - b)

    const validCompletedCount =
      totalSteps > 0 ? sorted.filter((i) => i >= 0 && i < totalSteps).length : 0

    const completedScenarios = new Set(this.state.completedScenarios)
    if (totalSteps > 0 && validCompletedCount >= totalSteps) {
      completedScenarios.add(scenarioId)
    }

    this.state = {
      ...this.state,
      completedSteps: {
        ...this.state.completedSteps,
        [scenarioId]: sorted,
      },
      completedScenarios: Array.from(completedScenarios),
    }
    this.save()
  }

  markScenarioCompleted(scenarioId: string, totalSteps: number): void {
    const allSteps = Array.from({ length: totalSteps }, (_, i) => i)
    const completedScenarios = new Set(this.state.completedScenarios)
    completedScenarios.add(scenarioId)

    this.state = {
      ...this.state,
      completedSteps: {
        ...this.state.completedSteps,
        [scenarioId]: allSteps,
      },
      completedScenarios: Array.from(completedScenarios),
    }
    this.save()
  }

  recordVisit(courseId: string, scenarioId: string, stepIndex: number): void {
    this.state = {
      ...this.state,
      lastVisited: {
        courseId,
        scenarioId,
        stepIndex,
        updatedAt: Date.now(),
      },
    }
    this.save()
  }

  getLastVisited(): LastVisited | null {
    return this.state.lastVisited
  }

  resetProgress(): void {
    this.state = {
      ...createDefaultState(),
      preferences: { ...this.state.preferences },
    }
    this.save()
  }
}

export const appStorage = new AppStorage()
