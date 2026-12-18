import { describe, expect, it, vi } from 'vitest'
import { buildHash, HashRouter, parseHash } from '../src/core/router'

describe('HashRouter parsing & building', () => {
  it('parses home and empty hashes', () => {
    expect(parseHash('')).toEqual({ view: 'home' })
    expect(parseHash('#')).toEqual({ view: 'home' })
    expect(parseHash('#home')).toEqual({ view: 'home' })
  })

  it('parses sandbox route', () => {
    expect(parseHash('#sandbox')).toEqual({ view: 'sandbox' })
    expect(buildHash({ view: 'sandbox' })).toBe('#sandbox')
  })

  it('parses course and scenario routes with optional step index', () => {
    expect(parseHash('#course/linux-fundamentals')).toEqual({
      view: 'course',
      courseId: 'linux-fundamentals',
    })
    expect(parseHash('#scenario/linux-fundamentals/lf-1-navigation')).toEqual({
      view: 'scenario',
      courseId: 'linux-fundamentals',
      scenarioId: 'lf-1-navigation',
      stepIndex: undefined,
    })
    expect(parseHash('#scenario/linux-fundamentals/lf-1-navigation/2')).toEqual({
      view: 'scenario',
      courseId: 'linux-fundamentals',
      scenarioId: 'lf-1-navigation',
      stepIndex: 2,
    })
  })

  it('roundtrips built hashes cleanly', () => {
    expect(
      buildHash({
        view: 'scenario',
        courseId: 'linux-fundamentals',
        scenarioId: 'lf-2-file-ops',
        stepIndex: 1,
      }),
    ).toBe('#scenario/linux-fundamentals/lf-2-file-ops/1')
    expect(
      buildHash({
        view: 'scenario',
        courseId: 'linux-fundamentals',
        scenarioId: 'lf-2-file-ops',
        stepIndex: 0,
      }),
    ).toBe('#scenario/linux-fundamentals/lf-2-file-ops')
  })

  it('does not throw on malformed percent-encoded hashes', () => {
    expect(() => parseHash('#scenario/linux/%E0%A4%A')).not.toThrow()
    expect(parseHash('#scenario/linux/%E0%A4%A')).toEqual({
      view: 'scenario',
      courseId: 'linux',
      scenarioId: '%E0%A4%A',
      stepIndex: undefined,
    })
  })

  it('supports silent replace navigation without triggering route listeners', () => {
    const router = new HashRouter()
    const spy = vi.fn()
    router.subscribe(spy)
    router.navigate(
      { view: 'scenario', courseId: 'linux-fundamentals', scenarioId: 'lf-1-navigation', stepIndex: 1 },
      { replace: true, silent: true },
    )
    expect(spy).not.toHaveBeenCalled()
    expect(router.getRoute()).toEqual({
      view: 'scenario',
      courseId: 'linux-fundamentals',
      scenarioId: 'lf-1-navigation',
      stepIndex: 1,
    })
    router.destroy()
  })

  it('skips duplicate notifications for same hash unless force is true', () => {
    window.location.hash = '#home'
    const router = new HashRouter()
    const spy = vi.fn()
    router.subscribe(spy)

    router.navigate({ view: 'home' })
    expect(spy).not.toHaveBeenCalled()

    router.navigate({ view: 'home' }, { force: true })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ view: 'home' })
    router.destroy()
  })
})
