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

  it('prevents verify sentinel from matching echoed command payload and avoids && subshell', () => {
    const token = '7'
    const payload = buildVerifyPayload('[ -f /root/test.txt ]', token)
    expect(payload.startsWith('\x15')).toBe(true)
    expect(payload).toContain("; [ $? -eq 0 ] && printf 'PASS' || printf 'FAIL';")
    expect(payload).not.toContain(') >/dev/null 2>&1 && printf')
    expect(parseVerifyOutput(payload, token)).toBeNull()
    expect(parseVerifyOutput(`${payload}\r\n__LLB_V_7:PASS:7__\r\n`, token)).toBe('pass')
    expect(parseVerifyOutput(`${payload}\r\n__LLB_V_7:FAIL:7__\r\n`, token)).toBe('fail')
  })

  it('prevents setup sentinel from matching echoed command payload and prefixes Ctrl+U', () => {
    const token = '9'
    const payload = buildSetupPayload('touch /root/demo.txt', token)
    expect(payload.includes('__LLB_SETUP_9__')).toBe(false)

    const phases = buildSetupPhases('touch /root/demo.txt', token)
    expect(phases.muteCmd.startsWith('\x15')).toBe(true)
    expect(phases.muteCmd).toContain('stty -echo')
    expect(phases.bodyCmd).toContain('touch /root/demo.txt')
    expect(phases.unmuteCmd).toContain('stty echo')
    expect(phases.sentinelCmd).not.toContain('__LLB_SETUP_9__')
  })

  it('builds stty sync payload with Ctrl+U prefix and without cd /root', () => {
    const payload = buildSttyPayload(30, 120, '3')
    expect(payload.startsWith('\x15')).toBe(true)
    expect(payload).toContain('stty rows 30 cols 120')
    expect(payload).not.toContain('cd /root')
    expect(payload.includes('__LLB_STTY_3__')).toBe(false)
  })

  it('guards single-fire sentinel matching across back-to-back probes with trailing prompt bytes', async () => {
    let listener: ((byte: number) => void) | null = null
    let opChain: Promise<unknown> = Promise.resolve()
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()

    const handleSentText = (text: string) => {
      const m = text.match(/'(\d+)'/)
      const token = m ? m[1] : '1'
      // 模拟命令执行后持续输出多字节尾部提示符（过去会导致重复触发 setTimeout 破坏下一次探针）
      setTimeout(() => {
        const out = encoder.encode(`\r\n__LLB_V_${token}:PASS:${token}__\r\n/root # `)
        for (const b of out) listener?.(b)
      }, 5)
    }

    const mockVm = {
      isReady: () => true,
      setCaptureListener: (fn: ((byte: number) => void) | null) => {
        listener = fn
      },
      sendText: handleSentText,
      sendBytes: (bytes: Uint8Array) => {
        handleSentText(decoder.decode(bytes))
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

  it('isolates trailing # comments in verify payload and sends Ctrl+C + stty echo on timeout', async () => {
    const payload = buildVerifyPayload('test -f /root/a # trailing comment', '42')
    expect(parseVerifyOutput(payload, '42')).toBeNull()
    expect(payload).toContain('(\ntest -f /root/a # trailing comment\n) >/dev/null 2>&1')

    const sent: string[] = []
    let opChain: Promise<unknown> = Promise.resolve()
    const decoder = new TextDecoder()
    const mockVm = {
      isReady: () => true,
      setCaptureListener: () => {},
      sendText: (text: string) => {
        sent.push(text)
      },
      sendBytes: (bytes: Uint8Array) => {
        sent.push(decoder.decode(bytes))
      },
      runExclusive: <T>(task: () => Promise<T>) => {
        const run = opChain.then(task, task)
        opChain = run.catch(() => undefined)
        return run
      },
    } as unknown as VmEngine

    const bridge = new VmBridge(mockVm)
    const setupOk = await bridge.runSetup('echo hi', 30)
    expect(setupOk).toBe(false)
    expect(sent.some((chunk) => chunk === '\x03')).toBe(true)
    expect(sent.some((chunk) => chunk.includes('stty echo 2>/dev/null'))).toBe(true)

    sent.length = 0
    const checkRes = await bridge.runShellCheck('sleep 10', 30)
    expect(checkRes.status).toBe('timeout')
    expect(sent.some((chunk) => chunk === '\x03')).toBe(true)
  })

  it('chunks sendChunked by UTF-8 bytes without splitting emoji surrogate pairs or Chinese characters', async () => {
    const sentChunks: Uint8Array[] = []
    const mockVm = {
      sendBytes: (bytes: Uint8Array) => {
        sentChunks.push(new Uint8Array(bytes))
      },
    } as unknown as VmEngine

    const bridge = new VmBridge(mockVm)
    // 构造跨 48 字节边界的中文 + emoji 代理对长文本
    const text = `echo "${'你好世界🎉'.repeat(12)}" # end`
    await bridge.sendChunked(text)

    expect(sentChunks.length).toBeGreaterThan(1)
    for (const chunk of sentChunks) {
      expect(chunk.byteLength).toBeLessThanOrEqual(48)
    }

    const totalLen = sentChunks.reduce((sum, c) => sum + c.byteLength, 0)
    const merged = new Uint8Array(totalLen)
    let offset = 0
    for (const c of sentChunks) {
      merged.set(c, offset)
      offset += c.byteLength
    }
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(merged)
    expect(decoded).toBe(text)
    expect(decoded.includes('\uFFFD')).toBe(false)
  })

  it('clears buffered incomplete input in CommandInputTracker when probes send Ctrl+U', async () => {
    let listener: ((byte: number) => void) | null = null
    let opChain: Promise<unknown> = Promise.resolve()
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()

    const handleSent = (text: string) => {
      const m = text.match(/'(\d+)'/)
      const token = m ? m[1] : '1'
      setTimeout(() => {
        const out = encoder.encode(`\r\n__LLB_STTY_${token}__\r\n/root # `)
        for (const b of out) listener?.(b)
      }, 5)
    }

    const mockVm = {
      isReady: () => true,
      setCaptureListener: (fn: ((byte: number) => void) | null) => {
        listener = fn
      },
      sendText: handleSent,
      sendBytes: (bytes: Uint8Array) => {
        handleSent(decoder.decode(bytes))
      },
      runExclusive: <T>(task: () => Promise<T>) => {
        const run = opChain.then(task, task)
        opChain = run.catch(() => undefined)
        return run
      },
    } as unknown as VmEngine

    const bridge = new VmBridge(mockVm)
    bridge.tracker.feed('ls -l')
    const ok = await bridge.syncTerminalSize(24, 80, 500)
    expect(ok).toBe(true)

    bridge.tracker.feed('pwd\r')
    expect(bridge.tracker.getHistory()).toEqual(['pwd'])
  })
})
