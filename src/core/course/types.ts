export type ScenarioMode = 'hands-on' | 'partial' | 'reading'

export type CourseDifficulty = 'Beginner' | 'Intermediate' | 'Advanced'

export interface ScenarioSummary {
  id: string
  title: string
  description: string
  mode: ScenarioMode
  tags?: string[]
  estimatedMinutes?: number
}

export interface CourseGroup {
  id: string
  title: string
  subtitle?: string
  description: string
  difficulty: CourseDifficulty
  category?: 'core' | 'specialty' | 'advanced' | 'ops' | 'git' | 'extension'
  scenarios: ScenarioSummary[]
}

export interface StepCheckSpec {
  description: string
  /** 在真实 Linux VM 内执行的 POSIX sh 检测表达式（退出码 0 视为通过） */
  shell?: string
  /** 外部脚本路径（相对于场景目录，如 step1/verify.sh） */
  verifyScript?: string
  /** 命令输入历史需匹配的正则（字符串形式，每个元素至少命中一条历史） */
  commandPatterns?: string[]
  /** 失败时的排查提示 */
  hint?: string
}

export interface ScenarioStep {
  index: number
  title: string
  textPath: string
  check?: StepCheckSpec
}

export interface LoadedScenario {
  id: string
  title: string
  description: string
  setupScript?: string
  steps: ScenarioStep[]
}

export interface RawScenarioIndex {
  title?: string
  description?: string
  details?: {
    setup?: string
    setupScript?: string
    intro?: { title?: string; text: string; background?: string }
    steps?: Array<{
      title?: string
      text: string
      verify?: string
      check?: StepCheckSpec
    }>
    finish?: { title?: string; text: string }
  }
}

export const MODE_META: Record<
  ScenarioMode,
  { label: string; shortLabel: string; description: string }
> = {
  'hands-on': {
    label: '真机实操',
    shortLabel: '真机实操',
    description: '全部命令均可在右侧真实 Linux 内核中直接运行，并自动验收环境状态',
  },
  partial: {
    label: '适配实操',
    shortLabel: '适配实操',
    description: '核心流程可在真机跑通，个别参数已适配 BusyBox 并附带 GNU/Linux 生产对照',
  },
  reading: {
    label: '深度精读',
    shortLabel: '深度精读',
    description: '聚焦集群、网络与完整发行版工具的底层原理、排障链路与生产反模式',
  },
}

export const DIFFICULTY_LABEL: Record<CourseDifficulty, string> = {
  Beginner: '入门',
  Intermediate: '进阶',
  Advanced: '实战',
}
