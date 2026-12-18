import { afterEach, describe, expect, it, vi } from 'vitest'
import { CourseRepository } from '../src/core/course/repository'

describe('CourseRepository path safety & asset error handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects scenarioId or asset paths containing path traversal or invalid characters', async () => {
    const repo = new CourseRepository()

    await expect(repo.getScenario('../../etc/passwd')).rejects.toThrow('非法关卡标识')
    await expect(repo.getScenario('lf-1/nested')).rejects.toThrow('非法关卡标识')
    await expect(repo.getStepMarkdown('lf-1-navigation', '../secret.md')).rejects.toThrow(
      '非法关卡资源路径',
    )
    await expect(repo.getStepMarkdown('lf-1-navigation', '/abs/path.md')).rejects.toThrow(
      '非法关卡资源路径',
    )
    await expect(repo.getVerifyScript('lf-1-navigation', '../../evil.sh')).rejects.toThrow(
      '非法关卡资源路径',
    )
  })

  it('throws and avoids caching scenario when external setupScript returns HTTP 500, then succeeds on retry', async () => {
    const repo = new CourseRepository()
    let setupCall = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/index.json')) {
        return new Response(
          JSON.stringify({
            title: 'Demo',
            description: 'Demo desc',
            details: {
              setupScript: 'setup.sh',
              steps: [{ title: 'Step 1', text: 'step1.md' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/setup.sh')) {
        setupCall++
        if (setupCall === 1) {
          return new Response('Server Error', { status: 500 })
        }
        return new Response('mkdir -p /root/demo\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
      return new Response('Not Found', { status: 404 })
    })

    await expect(repo.getScenario('demo-1')).rejects.toThrow('HTTP 500')

    const loaded = await repo.getScenario('demo-1')
    expect(loaded.setupScript).toBe('mkdir -p /root/demo')
    expect(setupCall).toBe(2)
  })

  it('rejects HTTP 200 responses with text/html Content-Type (SPA fallback)', async () => {
    const repo = new CourseRepository()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    )

    await expect(repo.getVerifyScript('lf-1-navigation', 'verify.sh')).rejects.toThrow('HTML')
    await expect(repo.getStepMarkdown('lf-1-navigation', 'step1.md')).rejects.toThrow('HTML')
  })
})
