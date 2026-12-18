import { describe, expect, it } from 'vitest'
import {
  buildSetupPayload,
  buildSetupPhases,
  buildSttyPayload,
  buildVerifyPayload,
  CommandInputTracker,
  parseVerifyOutput,
  VmBridge,
} from '../src/core/vm/vmBridge'
import type { VmEngine } from '../src/core/vm/vmEngine'

describe('VmBridge protocol & CommandInputTracker', () => {
  it('tracks typed commands while handling backspace, CSI/SS3 arrows, and Ctrl+C/U', () => {
    const tracker = new CommandInputTracker()
    tracker.feed('pwdd\x7f\r')
    tracker.feed('\x1bOHls -la\x1b[A\x1bOF\r')
    tracker.feed('rm -rf /tmp/oops\x03')
    tracker.feed('chmod u+x secret.sh\n')

    expect(tracker.getHistory()).toEqual(['pwd', 'ls -la', 'chmod u+x secret.sh'])
    expect(tracker.hasMatchingCommand(/^pwd$/)).toBe(true)
    expect(tracker.hasMatchingCommand(/rm -rf/)).toBe(false)
    expect(tracker.hasMatchingCommand(/chmod\s+u\+x/)).toBe(true)
  })

  it('prevents verify sentinel from matching echoed command payload', () => {
    const token = '7'
    const payload = buildVerifyPayload('[ -f /root/test.txt ]', token)
    expect(parseVerifyOutput(payload, token)).toBeNull()
    expect(parseVerifyOutput(`${payload}\r\n__LLB_V_7:PASS:7__\r\n`, token)).toBe('pass')
    expect(parseVerifyOutput(`${payload}\r\n__LLB_V_7:FAIL:7__\r\n`, token)).toBe('fail')
  })

  it('prevents setup sentinel from matching echoed command payload and separates stty phases', () => {
    const token = '9'
    const payload = buildSetupPayload('touch /root/demo.txt', token)
    expect(payload.includes('__LLB_SETUP_9__')).toBe(false)

    const phases = buildSetupPhases('touch /root/demo.txt', token)
    expect(phases.muteCmd).toContain('stty -echo')
    expect(phases.bodyCmd).toContain('touch /root/demo.txt')
    expect(phases.unmuteCmd).toContain('stty echo')
    expect(phases.sentinelCmd).not.toContain('__LLB_SETUP_9__')
  })

  it('builds stty sync payload without cd /root', () => {
    const payload = buildSttyPayload(30, 120, '3')
    expect(payload).toContain('stty rows 30 cols 120')
    expect(payload).not.toContain('cd /root')
    expect(payload.includes('__LLB_STTY_3__')).toBe(false)
  })

  it('guards single-fire sentinel matching across back-to-back probes with trailing prompt bytes', async () => {
    let listener: ((byte: number) => void) | null = null
    let opChain: Promise<unknown> = Promise.resolve()
    const encoder = new TextEncoder()

    const mockVm = {
      isReady: () => true,
      setCaptureListener: (fn: ((byte: number) => void) | null) => {
        listener = fn
      },
      sendText: (text: string) => {
        const m = text.match(/'(\d+)'/)
        const token = m ? m[1] : '1'
        // 模拟命令执行后持续输出多字节尾部提示符（过去会导致重复触发 setTimeout 破坏下一次探针）
        setTimeout(() => {
          const out = encoder.encode(`\r\n__LLB_V_${token}:PASS:${token}__\r\n/root # `)
          for (const b of out) listener?.(b)
        }, 5)
      },
      runExclusive: <T>(task: () => Promise<T>) => {
        const run = opChain.then(task, task)
        opChain = run.catch(() => undefined)
        return run
      },
    } as unknown as VmEngine

    const bridge = new VmBridge(mockVm)
    const res = await Promise.all([
      bridge.runShellCheck('true', 1000),
      bridge.runShellCheck('true', 1000),
    ])
    expect(res[0].status).toBe('pass')
    expect(res[1].status).toBe('pass')
  })

  it('isolates trailing # comments in verify payload and restores stty echo when runSetup times out', async () => {
    const payload = buildVerifyPayload('test -f /root/a # trailing comment', '42')
    expect(parseVerifyOutput(payload, '42')).toBeNull()
    expect(payload).toContain('(\ntest -f /root/a # trailing comment\n) >/dev/null 2>&1')

    const sent: string[] = []
    let opChain: Promise<unknown> = Promise.resolve()
    const mockVm = {
      isReady: () => true,
      setCaptureListener: () => {},
      sendText: (text: string) => {
        sent.push(text)
      },
      runExclusive: <T>(task: () => Promise<T>) => {
        const run = opChain.then(task, task)
        opChain = run.catch(() => undefined)
        return run
      },
    } as unknown as VmEngine

    const bridge = new VmBridge(mockVm)
    const ok = await bridge.runSetup('echo hi', 30)
    expect(ok).toBe(false)
    expect(sent.some((chunk) => chunk.includes('stty echo 2>/dev/null'))).toBe(true)
  })
})
