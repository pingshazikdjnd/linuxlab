import { beforeEach, describe, expect, it } from 'vitest'
import { AppStorage } from '../src/core/storage'

describe('AppStorage', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('persists step and scenario completion and updates preferences', () => {
    const s1 = new AppStorage()
    s1.markStepCompleted('lf-1-navigation', 0, 2)
    expect(s1.isStepCompleted('lf-1-navigation', 0)).toBe(true)
    expect(s1.isScenarioCompleted('lf-1-navigation')).toBe(false)

    s1.markStepCompleted('lf-1-navigation', 1, 2)
    expect(s1.isScenarioCompleted('lf-1-navigation')).toBe(true)

    s1.updatePreferences({ allowQuickSend: true, terminalFontSize: 16 })
    s1.recordVisit('linux-fundamentals', 'lf-1-navigation', 1)

    const s2 = new AppStorage()
    expect(s2.isScenarioCompleted('lf-1-navigation')).toBe(true)
    expect(s2.getPreferences().allowQuickSend).toBe(true)
    expect(s2.getPreferences().terminalFontSize).toBe(16)
    expect(s2.getLastVisited()?.scenarioId).toBe('lf-1-navigation')
  })
})
