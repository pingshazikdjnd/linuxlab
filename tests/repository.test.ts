import { describe, expect, it } from 'vitest'
import { CourseRepository } from '../src/core/course/repository'

describe('CourseRepository path safety', () => {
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
})
