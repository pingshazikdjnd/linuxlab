const STORAGE_KEY = 'linuxlab:state:v2'

export interface UserPreferences {
  terminalFontSize: number
  allowQuickSend: boolean
  splitRatio: number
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
  allowQuickSend: false,
  splitRatio: 0.47,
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
      const parsed = JSON.parse(raw) as Partial<PersistedState>
      if (parsed.version !== 2) return createDefaultState()
      return {
        version: 2,
        completedSteps:
          parsed.completedSteps && typeof parsed.completedSteps === 'object'
            ? parsed.completedSteps
            : {},
        completedScenarios: Array.isArray(parsed.completedScenarios)
          ? parsed.completedScenarios
          : [],
        lastVisited: parsed.lastVisited ?? null,
        preferences: {
          ...DEFAULT_PREFERENCES,
          ...(parsed.preferences ?? {}),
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
    const existing = new Set(this.getCompletedSteps(scenarioId))
    existing.add(stepIndex)
    const sorted = Array.from(existing).sort((a, b) => a - b)

    const completedScenarios = new Set(this.state.completedScenarios)
    if (totalSteps > 0 && sorted.length >= totalSteps) {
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
