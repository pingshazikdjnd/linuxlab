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

    s1.updatePreferences({
      allowQuickSend: true,
      terminalFontSize: 16,
      docFontSize: 18,
      theme: 'light',
    })
    s1.recordVisit('linux-fundamentals', 'lf-1-navigation', 1)

    const s2 = new AppStorage()
    expect(s2.isScenarioCompleted('lf-1-navigation')).toBe(true)
    expect(s2.getPreferences().allowQuickSend).toBe(true)
    expect(s2.getPreferences().terminalFontSize).toBe(16)
    expect(s2.getPreferences().docFontSize).toBe(18)
    expect(s2.getPreferences().theme).toBe('light')
    expect(s2.getLastVisited()?.scenarioId).toBe('lf-1-navigation')
  })

  it('safely falls back when localStorage contains malformed fields', () => {
    window.localStorage.setItem(
      'linuxlab:state:v2',
      JSON.stringify({
        version: 2,
        completedSteps: ['not-an-object'],
        completedScenarios: [123, '', 'lf-1-navigation', 'lf-1-navigation'],
        lastVisited: { courseId: '', scenarioId: 'x', stepIndex: -1, updatedAt: 'bad' },
        preferences: {
          terminalFontSize: -5,
          docFontSize: 99,
          theme: 'neon',
          splitRatio: 'bad',
          allowQuickSend: 1,
        },
      }),
    )

    const s1 = new AppStorage()
    expect(s1.getState().completedSteps).toEqual({})
    expect(s1.getState().completedScenarios).toEqual(['lf-1-navigation'])
    expect(s1.getLastVisited()).toBeNull()
    expect(s1.getPreferences().terminalFontSize).toBe(12)
    expect(s1.getPreferences().docFontSize).toBe(20)
    expect(s1.getPreferences().theme).toBe('dark')
    expect(s1.getPreferences().splitRatio).toBe(0.47)
    expect(s1.getPreferences().allowQuickSend).toBe(true)

    window.localStorage.setItem(
      'linuxlab:state:v2',
      JSON.stringify({
        version: 2,
        completedSteps: {
          'lf-1-navigation': 42,
          'lf-2-file-ops': [2, -1, 1.5, 0, 2, 'bad'],
        },
      }),
    )
    const s2 = new AppStorage()
    expect(s2.getCompletedSteps('lf-1-navigation')).toEqual([])
    expect(s2.getCompletedSteps('lf-2-file-ops')).toEqual([0, 2])
  })

  it('ignores out-of-range step indices when deciding scenario completion after step count shrinks', () => {
    window.localStorage.setItem(
      'linuxlab:state:v2',
      JSON.stringify({
        version: 2,
        completedSteps: {
          'lf-1-navigation': [5, 6],
        },
        completedScenarios: [],
      }),
    )

    const s = new AppStorage()
    s.markStepCompleted('lf-1-navigation', -1, 2)
    s.markStepCompleted('lf-1-navigation', 1.5, 2)
    expect(s.getCompletedSteps('lf-1-navigation')).toEqual([5, 6])

    s.markStepCompleted('lf-1-navigation', 0, 2)
    expect(s.isScenarioCompleted('lf-1-navigation')).toBe(false)

    s.markStepCompleted('lf-1-navigation', 1, 2)
    expect(s.isScenarioCompleted('lf-1-navigation')).toBe(true)
  })
})
