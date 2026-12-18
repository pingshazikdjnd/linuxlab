import { escapeHtml } from '../../utils/html'

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console'])
const CONFIG_LANGS = new Set(['ini', 'conf', 'cfg', 'toml', 'yaml', 'yml'])
const SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'in',
  'do',
  'done',
  'while',
  'until',
  'case',
  'esac',
  'export',
  'local',
  'readonly',
  'unset',
  'alias',
  'unalias',
  'return',
  'exit',
  'function',
])

function span(cls: string, raw: string): string {
  return `<span class="${cls}">${escapeHtml(raw)}</span>`
}

function highlightShellLine(line: string): string {
  const len = line.length
  let i = 0
  let out = ''

  while (i < len) {
    const ch = line[i]
    const prev = i > 0 ? line[i - 1] : ''

    // 行首或空白后的注释
    if (ch === '#' && (i === 0 || /\s/.test(prev))) {
      out += span('tok-comment', line.slice(i))
      break
    }

    // 单引号 / 双引号字符串（保留原样转义，不破坏内部变量文本）
    if (ch === "'" || ch === '"') {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (quote === '"' && line[j] === '\\' && j + 1 < len) {
          j += 2
          continue
        }
        if (line[j] === quote) {
          j += 1
          break
        }
        j += 1
      }
      out += span('tok-string', line.slice(i, j))
      i = j
      continue
    }

    // 管道、逻辑连接、重定向与分号操作符
    const two = line.slice(i, i + 2)
    const four = line.slice(i, i + 4)
    if (four === '2>&1' || four === '1>&2') {
      out += span('tok-op', four)
      i += 4
      continue
    }
    if (two === '&&' || two === '||' || two === '>>' || two === '<<' || two === '2>') {
      out += span('tok-op', two)
      i += 2
      continue
    }
    if (ch === '|' || ch === ';') {
      out += span('tok-op', ch)
      i += 1
      continue
    }
    if (
      (ch === '>' || ch === '<') &&
      (i === 0 || /\s/.test(prev)) &&
      (i + 1 >= len || /\s/.test(line[i + 1]))
    ) {
      out += span('tok-op', ch)
      i += 1
      continue
    }

    // Shell 独立变量（跳过路径中间如 /proc/$$/cwd，保持路径完整可读）
    if (ch === '$' && (i === 0 || /[\s(=,;:]/.test(prev))) {
      const rest = line.slice(i)
      const varMatch = rest.match(/^\$(?:\{[A-Za-z0-9_@#?*!-]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@#?*!-])/)
      if (varMatch) {
        out += span('tok-var', varMatch[0])
        i += varMatch[0].length
        continue
      }
    }

    // 命令参数选项（-a / -la / --all / --sort-by=...）
    if (ch === '-' && (i === 0 || /\s/.test(prev))) {
      const rest = line.slice(i)
      const flagMatch = rest.match(/^--?[A-Za-z0-9][A-Za-z0-9_-]*/)
      if (flagMatch) {
        out += span('tok-flag', flagMatch[0])
        i += flagMatch[0].length
        continue
      }
    }

    // Shell 关键字
    if (/[A-Za-z_]/.test(ch) && (i === 0 || /[\s;|&(]/.test(prev))) {
      const rest = line.slice(i)
      const wordMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/)
      if (wordMatch) {
        const word = wordMatch[0]
        const next = line[i + word.length] ?? ''
        if (SHELL_KEYWORDS.has(word) && (!next || /[\s;|&)]/.test(next))) {
          out += span('tok-kw', word)
          i += word.length
          continue
        }
        out += escapeHtml(word)
        i += word.length
        continue
      }
    }

    out += escapeHtml(ch)
    i += 1
  }

  return out
}

function highlightConfigLine(line: string): string {
  const trimmed = line.trimStart()
  if (!trimmed) return escapeHtml(line)

  if (trimmed.startsWith('#') || trimmed.startsWith(';')) {
    return span('tok-comment', line)
  }

  if (/^\[[^\]]+\]\s*$/.test(trimmed)) {
    return span('tok-kw', line)
  }

  // INI / key = value 或 YAML key: value
  const kvMatch = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/)
  if (kvMatch) {
    const [, indent, key, sep, val] = kvMatch
    let valHtml = escapeHtml(val)
    const trimmedVal = val.trim()
    if (
      (trimmedVal.startsWith('"') && trimmedVal.endsWith('"')) ||
      (trimmedVal.startsWith("'") && trimmedVal.endsWith("'"))
    ) {
      valHtml = span('tok-string', val)
    } else if (/^(?:true|false|yes|no|on|off|null|\d+(?:\.\d+)?)$/i.test(trimmedVal)) {
      valHtml = span('tok-var', val)
    }
    return `${escapeHtml(indent)}${span('tok-flag', key)}${span('tok-op', sep)}${valHtml}`
  }

  return escapeHtml(line)
}

function highlightDiffLine(line: string): string {
  if (line.startsWith('@@')) return span('tok-diff-hunk', line)
  if (line.startsWith('+++') || line.startsWith('---')) return span('tok-kw', line)
  if (line.startsWith('+')) return span('tok-diff-add', line)
  if (line.startsWith('-')) return span('tok-diff-del', line)
  return escapeHtml(line)
}

/**
 * 零依赖轻量语法着色器：
 * - 所有字符严格经 escapeHtml 转义，杜绝注入；
 * - 渲染后 DOM 的 textContent 与原始代码 100% 一致；
 * - text / log 等纯输出与 ASCII 图保持素净原色，不引入视觉噪点。
 */
export function highlightCode(code: string, lang?: string): string {
  const normalizedLang = (lang || '').trim().toLowerCase()
  if (!normalizedLang || SHELL_LANGS.has(normalizedLang)) {
    return code.split('\n').map(highlightShellLine).join('\n')
  }
  if (CONFIG_LANGS.has(normalizedLang)) {
    return code.split('\n').map(highlightConfigLine).join('\n')
  }
  if (normalizedLang === 'diff' || normalizedLang === 'patch') {
    return code.split('\n').map(highlightDiffLine).join('\n')
  }
  return escapeHtml(code)
}
