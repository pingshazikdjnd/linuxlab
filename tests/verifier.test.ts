import { afterEach, describe, expect, it, vi } from 'vitest'
import { courseRepository } from '../src/core/course/repository'
import { verifyStep } from '../src/core/course/verifier'
import { CommandInputTracker, type VmBridge } from '../src/core/vm/vmBridge'

describe('verifyStep external verifyScript guards', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    courseRepository.clearCache()
  })

  it('returns fail when verifyScript fails to load', async () => {
    vi.spyOn(courseRepository, 'getVerifyScript').mockRejectedValue(new Error('HTTP 500'))
    const mockBridge = {
      tracker: new CommandInputTracker(),
      runShellCheck: vi.fn(),
    } as unknown as VmBridge

    const res = await verifyStep(
      'demo-1',
      { description: 'check file', verifyScript: 'verify.sh' },
      mockBridge,
    )

    expect(res.passed).toBe(false)
    expect(res.status).toBe('fail')
    expect(res.message).toContain('加载失败')
    expect(mockBridge.runShellCheck).not.toHaveBeenCalled()
  })

  it('returns fail when verifyScript is empty or contains only a shebang line', async () => {
    vi.spyOn(courseRepository, 'getVerifyScript').mockResolvedValue('#!/bin/sh\n   \n')
    const mockBridge = {
      tracker: new CommandInputTracker(),
      runShellCheck: vi.fn(),
    } as unknown as VmBridge

    const res = await verifyStep(
      'demo-1',
      { description: 'check file', verifyScript: 'verify.sh' },
      mockBridge,
    )

    expect(res.passed).toBe(false)
    expect(res.status).toBe('fail')
    expect(res.message).toContain('内容为空')
    expect(mockBridge.runShellCheck).not.toHaveBeenCalled()
  })
})
