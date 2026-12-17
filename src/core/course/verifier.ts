import type { VmBridge } from '../vm/vmBridge'
import { courseRepository } from './repository'
import type { StepCheckSpec } from './types'

export interface VerificationResult {
  passed: boolean
  status: 'pass' | 'fail' | 'timeout' | 'not-ready' | 'manual'
  message: string
  hint?: string
}

/**
 * 若某可实操步骤未显式配置 check，可从其 {{exec}} 块生成宽松的命令执行回退规则。
 */
export function deriveFallbackCheck(execCommands: string[]): StepCheckSpec | undefined {
  const tokens: string[] = []
  for (const block of execCommands) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))
    for (const line of lines) {
      const firstWord = line.split(/\s+/)[0]
      if (firstWord && /^[a-zA-Z0-9._/-]+$/.test(firstWord)) {
        const escaped = firstWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (!tokens.includes(escaped)) {
          tokens.push(escaped)
        }
      }
    }
  }
  if (tokens.length === 0) return undefined
  return {
    description: `在右侧终端至少实践本步核心命令（${tokens.slice(0, 3).map((t) => t.replace(/\\/g, '')).join(' / ')}）`,
    commandPatterns: tokens.slice(0, 2).map((t) => `(?:^|[;&|\\s])${t}(?:\\s|$)`),
    hint: '请先在右侧终端手动输入并回车执行本步示例命令，再点击「验证本步」。',
  }
}

export async function verifyStep(
  scenarioId: string,
  check: StepCheckSpec,
  bridge: VmBridge,
): Promise<VerificationResult> {
  // 1. 先检查命令历史匹配（毫秒级，不打扰 VM）
  if (check.commandPatterns && check.commandPatterns.length > 0) {
    for (const rawPattern of check.commandPatterns) {
      const regex = new RegExp(rawPattern)
      if (!bridge.tracker.hasMatchingCommand(regex)) {
        return {
          passed: false,
          status: 'fail',
          message: `尚未检测到你执行关键命令，请完成：${check.description}`,
          hint: check.hint || '请先在右侧终端实际敲入本步命令并按回车执行。',
        }
      }
    }
  }

  // 2. 若配置了真实 VM 校验表达式或外部 verify.sh，则在 Linux 虚拟机中实测验收
  let shellExpr = check.shell?.trim()
  if (!shellExpr && check.verifyScript) {
    const loaded = await courseRepository.getVerifyScript(scenarioId, check.verifyScript)
    if (loaded) {
      // 去除 shebang 行，直接在 BusyBox ash 子 shell 执行
      shellExpr = loaded.replace(/^#!.*\r?\n/, '').trim()
    }
  }

  if (shellExpr) {
    const probe = await bridge.runShellCheck(shellExpr)
    if (probe.status === 'not-ready' || probe.status === 'timeout') {
      return {
        passed: false,
        status: probe.status,
        message: probe.detail || '虚拟机校验未能完成，请重试。',
      }
    }
    if (probe.status === 'fail') {
      return {
        passed: false,
        status: 'fail',
        message: `环境状态尚未达标：${check.description}`,
        hint: check.hint || '请检查命令参数、目标路径或文件权限是否与本步要求一致。',
      }
    }
  }

  return {
    passed: true,
    status: 'pass',
    message: `验收通过！已完成：${check.description}`,
  }
}
