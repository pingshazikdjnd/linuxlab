/**
 * 课程数据与文案完整性自动校验脚本（0 错误、0 警告方可通过）
 *
 * 检查项：
 *  1. courses_db.json 结构、必填字段、合法 difficulty/mode
 *  2. 场景目录存在性、无重复 ID、无孤儿目录
 *  3. 每个场景 index.json、外部脚本（setupScript/verifyScript）与全部引用 Markdown 文件存在且非空
 *  4. 实操命令兼容性巡检：禁止 hands-on / partial 的 {{exec}} 出现 BusyBox 不支持的命令或参数
 *  5. 校验规则检查：check.shell 禁止 stat，commandPatterns 必须为合法正则
 *  6. 文案规范检查：无顶部重复 H1、无跳过 ## 标题层级、无 <br> / TODO / 裸 LaTeX / 裸内部场景 ID、
 *     <summary> 不含未解析 Markdown 语法、阅读课零 {{exec}} 且首步含 > 📖 引导
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked } from 'marked'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const COURSES_DIR = path.join(ROOT, 'public/courses')
const DB_PATH = path.join(COURSES_DIR, 'courses_db.json')

const VALID_MODES = new Set(['hands-on', 'partial', 'reading'])
const VALID_DIFFICULTIES = new Set(['Beginner', 'Intermediate', 'Advanced'])
const SAFE_SCENARIO_ID_RE = /^[a-zA-Z0-9_-]+$/
const SAFE_RELATIVE_ASSET_RE = /^[a-zA-Z0-9_./-]+$/

function isSafeScenarioId(id) {
  return typeof id === 'string' && SAFE_SCENARIO_ID_RE.test(id)
}

function isSafeRelativeAssetPath(assetPath) {
  return (
    typeof assetPath === 'string' &&
    assetPath.length > 0 &&
    !assetPath.startsWith('/') &&
    !assetPath.includes('..') &&
    SAFE_RELATIVE_ASSET_RE.test(assetPath)
  )
}

function checkSetupCompatibility(label, scriptContent) {
  const setupNoHeredoc = scriptContent.replace(/<<\s*['"]?(\w+)['"]?[\s\S]*?\r?\n\1(?:\r?\n|$)/g, '\n')
  if (/\[\[[\s\S]*?\]\]/.test(setupNoHeredoc)) {
    warnings.push(`[Setup 兼容] ${label} 含 bash [[ ... ]] 语法，请改用 POSIX [ ... ]`)
  }
  if (/(?:^|[;&|]\s*)source\s+/m.test(setupNoHeredoc)) {
    warnings.push(`[Setup 兼容] ${label} 含 bash source 命令，请改用 POSIX '.'`)
  }
  if (/(?:^|[;&|\s])stat\s+/m.test(setupNoHeredoc)) {
    warnings.push(`[Setup 兼容] ${label} 含 BusyBox 缺失的 stat 命令`)
  }
}

function checkVerifyCompatibility(label, shellContent) {
  if (/(?:^|[;&|\s])stat\s+/m.test(shellContent)) {
    warnings.push(`[校验兼容] ${label} 禁止使用 BusyBox 缺失的 stat`)
  }
  if (/\[\[[\s\S]*?\]\]/.test(shellContent)) {
    warnings.push(`[校验兼容] ${label} 含 bash [[ ... ]]，请改用 POSIX [ ... ]`)
  }
  if (/(?:^|[;&|]\s*)source\s+/m.test(shellContent)) {
    warnings.push(`[校验兼容] ${label} 含 bash source 命令，请改用 POSIX '.'`)
  }
  if (/\blsattr\b[^|\n]*\|\s*grep\b/.test(shellContent)) {
    warnings.push(`[校验严谨] ${label} 直接对 lsattr 整行 grep 易误匹配路径字符，请先用 awk '{print $1}' 提取属性列`)
  }
}

// BusyBox 1.21.1 + Buildroot 2013.08 镜像中明确不支持的命令/参数模式
const INCOMPATIBLE_EXEC_PATTERNS = [
  { name: 'tar -z/-j/-J (BusyBox tar 不支持内置压缩选项)', regex: /\btar\s+-[a-zA-Z]*[zjJ][a-zA-Z]*\b/ },
  { name: 'free -h (BusyBox free 不支持 -h，请用 free -m)', regex: /\bfree\s+-[a-zA-Z]*h\b/ },
  { name: 'find -size +NM (BusyBox find 不支持 M 单位，请用 k)', regex: /\bfind\b[^\n]*-size\s+[+-]?\d+M\b/ },
  { name: 'find -delete (BusyBox find 不支持 -delete)', regex: /\bfind\b[^\n]*\s-delete\b/ },
  { name: 'ls --all / --human-readable (BusyBox ls 仅支持短选项)', regex: /\bls\b[^\n]*--(all|human-readable)\b/ },
  { name: 'sort -h (BusyBox sort 不支持 -h)', regex: /\bsort\s+-[a-zA-Z]*h\b/ },
  { name: 'df -i (BusyBox df 不支持 -i)', regex: /\bdf\s+-[a-zA-Z]*i\b/ },
  { name: 'dmesg -T (BusyBox dmesg 不支持 -T)', regex: /\bdmesg\s+-[a-zA-Z]*T\b/ },
  { name: 'cat -n (BusyBox cat 未启用 -n，请用 grep -n "^" 替代)', regex: /\bcat\s+-[a-zA-Z]*n\b/ },
  { name: 'date -d "YYYY-MM-DD" (BusyBox date -d 需携带时间部分 YYYY-MM-DD HH:MM:SS)', regex: /\bdate\b[^\n]*\s-d\s+["']\d{4}-\d{2}-\d{2}["']/ },
  { name: 'useradd / usermod / userdel (请改用 adduser / deluser)', regex: /(?:^|[;&|]\s*)(useradd|usermod|userdel)\b/m },
  { name: 'sudo (本机默认 root，请用 su 演示切换用户)', regex: /(?:^|[;&|]\s*)sudo\b/m },
  { name: 'vim / nano (本机仅内置 vi)', regex: /(?:^|[;&|]\s*)(vim|nano)\b/m },
  { name: 'source (BusyBox ash 无 source，请改用 POSIX 点号 `.`)', regex: /(?:^|[;&|]\s*)source\s+/m },
  { name: 'git (当前精简镜像未安装 git)', regex: /(?:^|[;&|]\s*)git\b/m },
  { name: 'kubectl / kubeadm (当前单机镜像无 K8s)', regex: /(?:^|[;&|]\s*)(kubectl|kubeadm)\b/m },
  { name: 'systemctl / journalctl (无 systemd)', regex: /(?:^|[;&|]\s*)(systemctl|journalctl)\b/m },
  { name: 'ss / strace / tcpdump / nc / curl / rsync / tmux / screen / locate / cal / history / stat / lscpu / lsblk / nproc / pkill / pgrep', regex: /(?:^|[;&|]\s*)(ss|strace|tcpdump|nc|curl|rsync|tmux|screen|locate|updatedb|whereis|cal|history|stat|lscpu|lsblk|nproc|pkill|pgrep)\b/m },
]

const errors = []
const warnings = []

if (!fs.existsSync(DB_PATH)) {
  console.error(`[ERROR] 缺少课程索引: ${DB_PATH}`)
  process.exit(1)
}

let db
try {
  db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'))
} catch (err) {
  console.error(`[ERROR] courses_db.json JSON 解析失败: ${err.message}`)
  process.exit(1)
}

if (!Array.isArray(db) || db.length === 0) {
  errors.push('courses_db.json 必须是非空数组')
}

const seenCourseIds = new Set()
const seenScenarioIds = new Set()
const modeCount = { 'hands-on': 0, partial: 0, reading: 0 }
let totalSteps = 0
let totalExecBlocks = 0
let stepsWithVerify = 0
let stepsWithInsight = 0
let totalMicroQuizzes = 0
let stepsWithAsciiDiagram = 0

// 从 courses_db.json 动态构建内部场景 ID 泄露检测正则（长度降序防短前缀抢匹配）
const allRegisteredScenarioIds = []
for (const course of db) {
  if (!Array.isArray(course?.scenarios)) continue
  for (const sc of course.scenarios) {
    if (sc?.id) allRegisteredScenarioIds.push(sc.id)
  }
}
const escapedIds = [...new Set(allRegisteredScenarioIds)]
  .sort((a, b) => b.length - a.length)
  .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
const LEAKED_SCENARIO_ID_RE =
  escapedIds.length > 0 ? new RegExp(`\\b(${escapedIds.join('|')})\\b`, 'g') : null

const mdParser = new Marked({ gfm: true, breaks: false })

function findBrokenBoldInMarkdown(md) {
  // 先剥离 {{exec}} 与围栏代码块，再用真实 marked 渲染后剥离 <pre>/<code>/<summary> 检查残余未闭合 **
  const withoutFences = md
    .replace(/```[\s\S]*?```(?:\{\{exec\}\})?/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
  const html = mdParser.parse(withoutFences)
  const plain = html
    .replace(/<pre\b[\s\S]*?<\/pre>/gi, '')
    .replace(/<code\b[\s\S]*?<\/code>/gi, '')
    .replace(/<[^>]+>/g, ' ')
  const matches = []
  const re = /\*\*[^*\r\n]{1,120}\*\*/g
  let m
  while ((m = re.exec(plain)) !== null) {
    matches.push(m[0])
  }
  return matches
}

function extractExecBlocks(md) {
  const blocks = []
  const fenceRe = /```[a-zA-Z0-9_-]*\r?\n((?:(?!```)[\s\S])*?)```\{\{exec\}\}/g
  let m
  while ((m = fenceRe.exec(md)) !== null) {
    blocks.push(m[1].trim())
  }
  const inlineRe = /`([^`\r\n]+)`\{\{exec\}\}/g
  while ((m = inlineRe.exec(md)) !== null) {
    blocks.push(m[1].trim())
  }
  return blocks
}

function stripCodeBlocks(md) {
  return md
    .replace(/```[\s\S]*?```(?:\{\{exec\}\})?/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\r\n]+`(?:\{\{exec\}\})?/g, '')
    .replace(/<code>[\s\S]*?<\/code>/gi, '')
}

for (const course of db) {
  if (!course.id || !course.title) {
    errors.push(`课程缺少 id 或 title: ${JSON.stringify(course)}`)
    continue
  }
  if (seenCourseIds.has(course.id)) {
    errors.push(`重复的课程 id: ${course.id}`)
  }
  seenCourseIds.add(course.id)

  if (!VALID_DIFFICULTIES.has(course.difficulty)) {
    errors.push(`课程 ${course.id} 的 difficulty 非法: ${course.difficulty}`)
  }
  if (!Array.isArray(course.scenarios) || course.scenarios.length === 0) {
    errors.push(`课程 ${course.id} 缺少 scenarios 数组`)
    continue
  }

  for (const scenario of course.scenarios) {
    if (!scenario.id || !scenario.title) {
      errors.push(`课程 ${course.id} 下存在缺少 id/title 的场景`)
      continue
    }
    if (!isSafeScenarioId(scenario.id)) {
      errors.push(`课程 ${course.id} 下场景 id 非法（仅允许 [a-zA-Z0-9_-]+）: ${scenario.id}`)
      continue
    }
    if (seenScenarioIds.has(scenario.id)) {
      errors.push(`重复的场景 id: ${scenario.id}`)
    }
    seenScenarioIds.add(scenario.id)

    if (!VALID_MODES.has(scenario.mode)) {
      errors.push(`场景 ${scenario.id} 的 mode 非法: ${scenario.mode}`)
    } else {
      modeCount[scenario.mode]++
    }
    if (!scenario.description || !String(scenario.description).trim()) {
      warnings.push(`[元数据规范] 场景 ${scenario.id} 缺少 description`)
    }
    if (!Array.isArray(scenario.tags) || scenario.tags.length === 0) {
      warnings.push(`[元数据规范] 场景 ${scenario.id} 缺少非空 tags 数组`)
    }
    if (typeof scenario.estimatedMinutes !== 'number' || scenario.estimatedMinutes <= 0) {
      warnings.push(`[元数据规范] 场景 ${scenario.id} 缺少合法的 estimatedMinutes`)
    }

    const scenarioDir = path.join(COURSES_DIR, scenario.id)
    const indexPath = path.join(scenarioDir, 'index.json')
    if (!fs.existsSync(indexPath)) {
      errors.push(`场景 ${scenario.id} 缺少 index.json`)
      continue
    }

    let idx
    try {
      idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    } catch (err) {
      errors.push(`场景 ${scenario.id}/index.json 解析失败: ${err.message}`)
      continue
    }

    // 检查外部 setupScript / intro.background 路径安全、非空与 POSIX / BusyBox 兼容性
    for (const [field, relPath] of [
      ['details.setupScript', idx.details?.setupScript],
      ['details.intro.background', idx.details?.intro?.background],
    ]) {
      if (!relPath) continue
      if (!isSafeRelativeAssetPath(relPath)) {
        errors.push(`场景 ${scenario.id} 的 ${field} 路径非法: ${relPath}`)
        continue
      }
      const extPath = path.join(scenarioDir, relPath)
      if (!fs.existsSync(extPath)) {
        errors.push(`场景 ${scenario.id} 引用的初始化脚本不存在: ${relPath}`)
        continue
      }
      const extContent = fs.readFileSync(extPath, 'utf8')
      if (!extContent.trim()) {
        errors.push(`场景 ${scenario.id} 引用的初始化脚本内容为空: ${relPath}`)
        continue
      }
      checkSetupCompatibility(`${scenario.id} ${field} (${relPath})`, extContent)
    }

    // 检查 details.setup 的 POSIX / BusyBox ash 兼容性（禁止 bashism）
    if (typeof idx.details?.setup === 'string' && idx.details.setup.trim()) {
      checkSetupCompatibility(`${scenario.id} details.setup`, idx.details.setup)
    }

    const steps = []
    if (idx.details?.intro?.text) steps.push({ title: idx.details.intro.title || '导读', ...idx.details.intro })
    if (Array.isArray(idx.details?.steps)) steps.push(...idx.details.steps)
    if (idx.details?.finish?.text) steps.push({ title: idx.details.finish.title || '总结', ...idx.details.finish })

    if (steps.length === 0) {
      errors.push(`场景 ${scenario.id} 没有任何步骤`)
      continue
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      totalSteps++
      if (step.verify || step.check) stepsWithVerify++

      for (const [field, relPath] of [
        ['step.verify', step.verify],
        ['check.verifyScript', step.check?.verifyScript],
      ]) {
        if (!relPath) continue
        if (!isSafeRelativeAssetPath(relPath)) {
          errors.push(`场景 ${scenario.id} 第 ${i + 1} 步 ${field} 路径非法: ${relPath}`)
          continue
        }
        const scriptPath = path.join(scenarioDir, relPath)
        if (!fs.existsSync(scriptPath)) {
          errors.push(`场景 ${scenario.id} 第 ${i + 1} 步引用的校验脚本不存在 (${field}): ${relPath}`)
          continue
        }
        const rawScript = fs.readFileSync(scriptPath, 'utf8')
        const stripped = rawScript.replace(/^#!.*\r?\n/, '').trim()
        if (!stripped) {
          errors.push(`场景 ${scenario.id} 第 ${i + 1} 步引用的校验脚本内容为空 (${field}): ${relPath}`)
          continue
        }
        checkVerifyCompatibility(`${scenario.id} 第 ${i + 1} 步 ${field} (${relPath})`, stripped)
      }
      if (step.check?.shell) {
        checkVerifyCompatibility(`${scenario.id} 第 ${i + 1} 步 check.shell`, step.check.shell)
      }
      if (Array.isArray(step.check?.commandPatterns)) {
        for (const pat of step.check.commandPatterns) {
          try {
            new RegExp(pat)
          } catch (reErr) {
            errors.push(`场景 ${scenario.id} 第 ${i + 1} 步 commandPatterns 正则无效 (${pat}): ${reErr.message}`)
          }
        }
      }

      if (!step.text) {
        errors.push(`场景 ${scenario.id} 第 ${i + 1} 步缺少 text 字段`)
        continue
      }
      if (!isSafeRelativeAssetPath(step.text)) {
        errors.push(`场景 ${scenario.id} 第 ${i + 1} 步 text 路径非法: ${step.text}`)
        continue
      }
      const mdPath = path.join(scenarioDir, step.text)
      if (!fs.existsSync(mdPath)) {
        errors.push(`场景 ${scenario.id} 缺少 Markdown 文件: ${step.text}`)
        continue
      }
      const content = fs.readFileSync(mdPath, 'utf8')
      if (!content.trim()) {
        errors.push(`场景 ${scenario.id}/${step.text} 内容为空`)
        continue
      }

      const firstNonEmpty = content.split(/\r?\n/).find((l) => l.trim().length > 0) || ''
      if (/^#\s+/.test(firstNonEmpty)) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 顶部存在重复一级标题: ${firstNonEmpty}`)
      }

      const proseOnly = stripCodeBlocks(content)
      if (/<br\s*\/?>/i.test(proseOnly)) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 正文含 <br> 标签`)
      }
      if (/\bTODO\b/.test(proseOnly)) {
        warnings.push(`[内容规范] ${scenario.id}/${step.text} 正文含未完成 TODO 标记`)
      }
      if (/\$\$|\\(?:log|times|approx|text)\b|\$O\(|\$[^$\s][^$\n]*[\^_\\][^$\n]*\$/.test(proseOnly)) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 正文含未渲染的裸 LaTeX 数学语法`)
      }
      if (!/^##\s+/m.test(proseOnly) && /^###\s+/m.test(proseOnly)) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 跳过二级标题 ## 直接使用 ###`)
      }
      if (/⌨️\s*请在右侧终端/.test(proseOnly)) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 含冗余的 "⌨️ 请在右侧终端" 前缀`)
      }
      const leakedIds = LEAKED_SCENARIO_ID_RE
        ? [...proseOnly.matchAll(LEAKED_SCENARIO_ID_RE)].map((m) => m[1])
        : []
      if (leakedIds.length > 0) {
        warnings.push(`[文案规范] ${scenario.id}/${step.text} 正文泄露内部关卡 ID: ${[...new Set(leakedIds)].join(', ')}`)
      }
      const brokenBold = findBrokenBoldInMarkdown(content)
      if (brokenBold.length > 0) {
        warnings.push(`[排版规范] ${scenario.id}/${step.text} 存在 CommonMark 粗体解析断裂（裸露 **）: ${brokenBold.slice(0, 3).join(' | ')}`)
      }
      for (const sm of content.matchAll(/<summary>([\s\S]*?)<\/summary>/g)) {
        const inner = sm[1]
        if (/`|\*\*[^*\r\n]+\*\*/.test(inner)) {
          warnings.push(`[排版规范] ${scenario.id}/${step.text} 的 <summary> 含未解析 Markdown 语法，请改用 <code> / <strong>`)
        }
        if (/点击(?:展开|查看)解析/.test(inner)) {
          warnings.push(`[排版规范] ${scenario.id}/${step.text} 的 <summary> 含冗余的「点击展开解析」后缀（CSS 已自带胶囊提示）`)
        }
        const withoutAllowedTags = inner.replace(/<\/?(?:code|strong|em)\s*>/gi, '')
        if (/[<>]/.test(withoutAllowedTags) || /&(?!(?:lt|gt|amp|quot|#\d+|#x[0-9a-fA-F]+);)/.test(withoutAllowedTags)) {
          warnings.push(`[排版规范] ${scenario.id}/${step.text} 的 <summary> 含未转义 HTML 特殊字符 (< / > / &)`)
        }
      }
      if (content.includes('核心直觉')) stepsWithInsight++
      totalMicroQuizzes += (content.match(/<details\s+class="micro-quiz">/g) || []).length
      if (/[├└│┌┐─→↓▶]/.test(content)) stepsWithAsciiDiagram++

      const execBlocks = extractExecBlocks(content)
      totalExecBlocks += execBlocks.length

      if (scenario.mode === 'reading') {
        if (execBlocks.length > 0) {
          warnings.push(`[阅读课含 exec] ${scenario.id}/${step.text} 存在 ${execBlocks.length} 个 {{exec}} 块，应改为普通代码块`)
        }
        if (i === 0 && !content.includes('📖')) {
          warnings.push(`[阅读课规范] ${scenario.id}/${step.text} 首步骤缺少 "> 📖 **阅读与对照模式**" 说明`)
        }
      }

      if (scenario.mode === 'hands-on' || scenario.mode === 'partial') {
        for (const cmd of execBlocks) {
          for (const rule of INCOMPATIBLE_EXEC_PATTERNS) {
            if (rule.regex.test(cmd)) {
              warnings.push(`[BusyBox 兼容] ${scenario.id}/${step.text} 中的 {{exec}} 命中 ${rule.name}: ${cmd.split('\n')[0]}`)
            }
          }
        }
      }
    }
  }
}

// 检查孤儿目录
const actualDirs = fs
  .readdirSync(COURSES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)

for (const dir of actualDirs) {
  if (!seenScenarioIds.has(dir)) {
    errors.push(`发现未被 courses_db.json 引用的孤儿目录: public/courses/${dir}`)
  }
}

console.log('=== LinuxLab 课程完整性校验报告 ===')
console.log(`课程分组: ${db.length}`)
console.log(`总场景数: ${seenScenarioIds.size} (可实操 ${modeCount['hands-on']} / 部分可实操 ${modeCount.partial} / 阅读课 ${modeCount.reading})`)
console.log(`总步骤数: ${totalSteps} (带自动校验 ${stepsWithVerify} 步)`)
console.log(`{{exec}} 命令块: ${totalExecBlocks}`)
console.log(`内容指标: 核心直觉 ${stepsWithInsight} 篇 | 微思考题 ${totalMicroQuizzes} 道 | ASCII 图解 ${stepsWithAsciiDiagram} 篇`)
console.log(`错误: ${errors.length} | 警告: ${warnings.length}`)

if (warnings.length > 0) {
  console.log('\n--- 警告详情（前 40 条）---')
  for (const w of warnings.slice(0, 40)) console.log('  ⚠', w)
  if (warnings.length > 40) console.log(`  ... 另有 ${warnings.length - 40} 条警告`)
}

if (errors.length > 0) {
  console.error('\n--- 错误详情 ---')
  for (const e of errors) console.error('  ✗', e)
}

if (errors.length > 0 || warnings.length > 0) {
  process.exit(1)
}
