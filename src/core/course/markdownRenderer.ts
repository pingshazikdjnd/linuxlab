import { Marked } from 'marked'
import { encodeDataAttr, escapeHtml } from '../../utils/html'
import { highlightCode } from './syntaxHighlight'

export interface RenderMarkdownOptions {
  allowQuickSend: boolean
  isReadingMode?: boolean
}

export interface RenderedStepContent {
  html: string
  execCommands: string[]
}

const EXEC_FENCE_RE = /```([a-zA-Z0-9_-]*)\r?\n((?:(?!```)[\s\S])*?)```\{\{exec\}\}/g
const EXEC_INLINE_RE = /`([^`\r\n]+)`\{\{exec\}\}/g

function maskPlainCodeFences(
  markdown: string,
  nonce: string,
): { masked: string; restore: (text: string) => string } {
  const rawFences = new Map<string, string>()
  const lines = markdown.split('\n')
  const out: string[] = []
  let seq = 0

  let openChar: '`' | '~' | null = null
  let openLen = 0
  let fenceLines: string[] = []

  const flushPlainFence = () => {
    const key = `@@LLB_RAWFENCE_${nonce}_${++seq}@@`
    rawFences.set(key, fenceLines.join('\n'))
    out.push(key)
    openChar = null
    openLen = 0
    fenceLines = []
  }

  for (const line of lines) {
    if (openChar === null) {
      const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
      if (openMatch) {
        const marker = openMatch[1]
        const info = openMatch[2]
        const ch = marker[0] as '`' | '~'
        // CommonMark: 反引号围栏的 info string 中不允许包含反引号
        if (!(ch === '`' && info.includes('`'))) {
          openChar = ch
          openLen = marker.length
          fenceLines = [line]
          continue
        }
      }
      out.push(line)
      continue
    }

    fenceLines.push(line)
    const closeRe =
      openChar === '`'
        ? new RegExp(`^ {0,3}(\`{${openLen},})(.*)$`)
        : new RegExp(`^ {0,3}(~{${openLen},})(.*)$`)
    const closeMatch = line.match(closeRe)
    if (closeMatch) {
      const closeMarker = closeMatch[1]
      const tail = closeMatch[2]
      if (/^[ \t]*$/.test(tail)) {
        flushPlainFence()
        continue
      }
      if (
        openChar === '`' &&
        openLen === 3 &&
        closeMarker.length === 3 &&
        /^\{\{exec\}\}[ \t]*$/.test(tail)
      ) {
        out.push(...fenceLines)
        openChar = null
        openLen = 0
        fenceLines = []
        continue
      }
    }
  }

  if (openChar !== null && fenceLines.length > 0) {
    flushPlainFence()
  }

  const masked = out.join('\n')
  const restore = (text: string): string => {
    if (rawFences.size === 0) return text
    const restoreRe = new RegExp(`@@LLB_RAWFENCE_${nonce}_\\d+@@`, 'g')
    return text.replace(restoreRe, (key) => rawFences.get(key) ?? key)
  }

  return { masked, restore }
}

const ALLOWED_TAGS = new Set([
  'A',
  'B',
  'BLOCKQUOTE',
  'BR',
  'CODE',
  'DEL',
  'DETAILS',
  'DIV',
  'EM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'I',
  'KBD',
  'LI',
  'OL',
  'P',
  'PRE',
  'S',
  'SPAN',
  'STRONG',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TH',
  'THEAD',
  'TR',
  'UL',
])

const DROP_WITH_CONTENT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'MATH',
  'TEMPLATE',
  'NOSCRIPT',
])

const ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  '*': new Set(['class', 'title']),
  A: new Set(['href', 'target', 'rel']),
  DETAILS: new Set(['open']),
  TD: new Set(['align', 'colspan', 'rowspan']),
  TH: new Set(['align', 'colspan', 'rowspan']),
}

function isSafeUrl(raw: string): boolean {
  const normalized = raw.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  if (!normalized) return true
  const slashNormalized = normalized.replace(/\\/g, '/')
  if (slashNormalized.startsWith('//')) return false
  if (
    normalized.startsWith('http://') ||
    normalized.startsWith('https://') ||
    normalized.startsWith('mailto:') ||
    normalized.startsWith('#') ||
    normalized.startsWith('/') ||
    normalized.startsWith('./') ||
    normalized.startsWith('../')
  ) {
    return true
  }
  return !normalized.includes(':')
}

function sanitizeDomTree(root: ParentNode): void {
  const nodes = Array.from(root.childNodes)
  for (const node of nodes) {
    if (node.nodeType === 8) {
      // 移除 HTML 注释节点
      node.parentNode?.removeChild(node)
      continue
    }
    if (node.nodeType !== 1) continue
    const el = node as Element
    const tag = el.tagName.toUpperCase()

    if (DROP_WITH_CONTENT_TAGS.has(tag)) {
      el.remove()
      continue
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // 保留安全纯文本后移除未知标签
      const parent = el.parentNode
      if (parent) {
        sanitizeDomTree(el)
        while (el.firstChild) parent.insertBefore(el.firstChild, el)
        parent.removeChild(el)
      }
      continue
    }

    const globalAllowed = ALLOWED_ATTRS['*']
    const tagAllowed = ALLOWED_ATTRS[tag]
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name)
        continue
      }
      const allowed = globalAllowed.has(name) || Boolean(tagAllowed?.has(name))
      if (!allowed) {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'href') {
        if (!isSafeUrl(attr.value)) {
          el.setAttribute('href', '#')
        }
      }
    }

    if (tag === 'A' && el.getAttribute('target') === '_blank') {
      el.setAttribute('rel', 'noopener noreferrer')
    }

    sanitizeDomTree(el)
  }
}

function sanitizeHtml(html: string): string {
  // 预处理闭合与未闭合的 <svg>/<math>，防止其进入 HTML5 foreign-content 模式吞并后续 <details>
  const preCleaned = html
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .replace(/<svg\b[^>]*>/gi, '')
    .replace(/<math\b[\s\S]*?<\/math>/gi, '')
    .replace(/<math\b[^>]*>/gi, '')

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(`<body>${preCleaned}</body>`, 'text/html')
    sanitizeDomTree(doc.body)
    return doc.body.innerHTML
  }
  return preCleaned
    .replace(/<(script|iframe|svg|math|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
}

function enhanceCallouts(html: string): string {
  return html.replace(/<blockquote>\s*<p>([\s\S]*?)<\/p>/g, (full, inner: string) => {
    const trimmed = inner.trimStart()
    if (trimmed.startsWith('⚠️') || trimmed.startsWith('⚠')) {
      return `<blockquote class="callout callout-warn"><p>${inner}</p>`
    }
    if (trimmed.startsWith('💡') || trimmed.startsWith('✅')) {
      return `<blockquote class="callout callout-tip"><p>${inner}</p>`
    }
    if (trimmed.startsWith('❌')) {
      return `<blockquote class="callout callout-danger"><p>${inner}</p>`
    }
    if (trimmed.startsWith('🧠')) {
      return `<blockquote class="callout callout-insight"><p>${inner}</p>`
    }
    if (trimmed.startsWith('📖') || trimmed.startsWith('ℹ️') || trimmed.startsWith('ℹ')) {
      return `<blockquote class="callout callout-info"><p>${inner}</p>`
    }
    return full
  })
}

function wrapTables(html: string): string {
  return html.replace(/<table\b[\s\S]*?<\/table>/gi, (tableHtml) => {
    return `<div class="table-scroll">${tableHtml}</div>`
  })
}

export function extractExecCommands(markdown: string): string[] {
  const cmds: string[] = []
  const nonce = Math.random().toString(36).slice(2, 10)
  const { masked } = maskPlainCodeFences(markdown.replace(/\r\n/g, '\n'), nonce)
  let m: RegExpExecArray | null
  const fenceRe = new RegExp(EXEC_FENCE_RE.source, 'g')
  while ((m = fenceRe.exec(masked)) !== null) {
    const text = m[2].trim()
    if (text) cmds.push(text)
  }
  const inlineRe = new RegExp(EXEC_INLINE_RE.source, 'g')
  while ((m = inlineRe.exec(masked)) !== null) {
    const text = m[1].trim()
    if (text) cmds.push(text)
  }
  return cmds
}

export function renderStepMarkdown(
  markdown: string,
  options: RenderMarkdownOptions,
): RenderedStepContent {
  const execCommands: string[] = []
  const placeholders = new Map<string, string>()
  const nonce = Math.random().toString(36).slice(2, 10)
  let placeholderSeq = 0

  const createPlaceholder = (html: string, kind: 'B' | 'I' = 'B'): string => {
    const key = `@@LLB_${kind}_${nonce}_${++placeholderSeq}@@`
    placeholders.set(key, html)
    return key
  }

  const normalized = markdown.replace(/\r\n/g, '\n')
  const { masked, restore } = maskPlainCodeFences(normalized, nonce)
  let processed = masked

  // 1. 替换多行 {{exec}} 代码块（内容经 escapeHtml + encodeDataAttr 构造，安全隔离）
  processed = processed.replace(EXEC_FENCE_RE, (_match, lang: string, rawCode: string) => {
    const code = rawCode.trim()
    execCommands.push(code)
    const encoded = encodeDataAttr(code)
    const badgeText = options.isReadingMode ? '参考命令（阅读对照）' : '在右侧终端敲入并观察'
    const runBtn =
      options.allowQuickSend && !options.isReadingMode
        ? `<button type="button" class="cmd-action-btn cmd-run-btn" data-action="run-cmd" data-cmd="${encoded}" title="一键发送到终端执行">▶ 执行</button>`
        : ''

    const effectiveLang = lang || 'bash'
    const card = `<div class="exec-card" data-lang="${escapeHtml(effectiveLang)}">
      <div class="exec-card-header">
        <span class="exec-card-label"><span class="exec-prompt-glyph">$</span> ${badgeText}</span>
        <div class="exec-card-actions">
          <button type="button" class="cmd-action-btn" data-action="copy-cmd" data-cmd="${encoded}" title="复制命令">复制</button>
          ${runBtn}
        </div>
      </div>
      <pre class="exec-card-code"><code>${highlightCode(code, effectiveLang)}</code></pre>
    </div>`

    return `\n\n${createPlaceholder(card)}\n\n`
  })

  // 2. 替换行内 `cmd`{{exec}}
  processed = processed.replace(EXEC_INLINE_RE, (_match, rawCode: string) => {
    const code = rawCode.trim()
    execCommands.push(code)
    const encoded = encodeDataAttr(code)
    const action = options.allowQuickSend && !options.isReadingMode ? 'run-cmd' : 'copy-cmd'
    const title =
      options.allowQuickSend && !options.isReadingMode ? '点击直接发送到终端执行' : '点击复制命令'
    const inlineHtml = `<button type="button" class="exec-inline" data-action="${action}" data-cmd="${encoded}" title="${title}"><code>${escapeHtml(code)}</code></button>`
    return createPlaceholder(inlineHtml, 'I')
  })

  // 还原普通围栏代码块交给 markedInstance 正常渲染
  processed = restore(processed)

  // 3. 使用独立 Marked 实例将普通代码块也转为安全占位符，避免被正文 DOM 清洗误伤 data-action / 代码正文
  const markedInstance = new Marked({
    gfm: true,
    breaks: false,
  })

  markedInstance.use({
    renderer: {
      code({ text, lang }: { text: string; lang?: string }) {
        const cleanCode = text.replace(/\n$/, '')
        const encoded = encodeDataAttr(cleanCode)
        const rawLang = (lang || '').trim()
        const langLabel = rawLang ? escapeHtml(rawLang) : 'shell'
        const blockHtml = `<div class="code-block" data-lang="${escapeHtml(rawLang || 'shell')}">
          <div class="code-block-header">
            <span class="code-lang">${langLabel}</span>
            <button type="button" class="cmd-action-btn" data-action="copy-cmd" data-cmd="${encoded}">复制</button>
          </div>
          <pre><code>${highlightCode(cleanCode, rawLang || 'shell')}</code></pre>
        </div>`
        return createPlaceholder(blockHtml)
      },
    },
  })

  let rendered = markedInstance.parse(processed) as string

  // 4. 先对 Markdown 正文做白名单 DOM 清洗 + 表格滚动包裹 + Callout 增强，再以单次全局正则还原带随机 nonce 的占位符
  //    仅对成对 <p>...</p> 包裹的块级占位符（B）剥离外层段落标签，保留行内占位符（I）所在段落完整结构
  rendered = wrapTables(enhanceCallouts(sanitizeHtml(rendered)))
  if (placeholders.size > 0) {
    const restoreRe = new RegExp(
      `<p>(@@LLB_B_${nonce}_\\d+@@)<\\/p>|(@@LLB_[BI]_${nonce}_\\d+@@)`,
      'g',
    )
    rendered = rendered.replace(restoreRe, (full, blockKey?: string, anyKey?: string) => {
      const key = blockKey ?? anyKey
      return (key && placeholders.get(key)) ?? full
    })
  }

  return {
    html: rendered,
    execCommands,
  }
}
