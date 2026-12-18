import { describe, expect, it } from 'vitest'
import { highlightCode } from '../src/core/course/syntaxHighlight'

function extractText(html: string): string {
  const doc = new DOMParser().parseFromString(`<pre><code>${html}</code></pre>`, 'text/html')
  return doc.querySelector('code')?.textContent ?? ''
}

describe('highlightCode', () => {
  it('highlights shell comments, flags, strings, vars, keywords, and operators while preserving exact text', () => {
    const src = [
      '# 统计前 5 个高频 IP',
      'for f in /var/log/*.log; do',
      '  grep -inE "error|warn" "$f" | awk -F \':\' \'{print $1}\' 2>&1 > /tmp/out.txt',
      'done',
      'ls -ld /proc/$$/cwd && echo "$HOME"',
    ].join('\n')

    const html = highlightCode(src, 'bash')
    expect(html).toContain('tok-comment')
    expect(html).toContain('tok-kw')
    expect(html).toContain('tok-flag')
    expect(html).toContain('tok-string')
    expect(html).toContain('tok-op')
    expect(html).toContain('/proc/$$/cwd')
    expect(extractText(html)).toBe(src)
  })

  it('escapes HTML payloads safely without executing markup', () => {
    const src = 'echo "<script>alert(1)</script>" && cat < /tmp/a&b'
    const html = highlightCode(src, 'bash')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(extractText(html)).toBe(src)
  })

  it('highlights ini/yaml config and diff blocks while keeping plain text uncolored', () => {
    const ini = '[user]\n# corp\nemail = "dev@corp.internal"\ngpgsign = true'
    const iniHtml = highlightCode(ini, 'ini')
    expect(iniHtml).toContain('tok-kw')
    expect(iniHtml).toContain('tok-comment')
    expect(iniHtml).toContain('tok-flag')
    expect(iniHtml).toContain('tok-string')
    expect(iniHtml).toContain('tok-var')
    expect(extractText(iniHtml)).toBe(ini)

    const diff = '--- a/app.conf\n+++ b/app.conf\n@@ -1,2 +1,2 @@\n-port=8080\n+port=9090'
    const diffHtml = highlightCode(diff, 'diff')
    expect(diffHtml).toContain('tok-diff-hunk')
    expect(diffHtml).toContain('tok-diff-add')
    expect(diffHtml).toContain('tok-diff-del')
    expect(extractText(diffHtml)).toBe(diff)

    const plain = 'root  ──▶  /root  <ok>'
    const plainHtml = highlightCode(plain, 'text')
    expect(plainHtml).not.toContain('<span')
    expect(extractText(plainHtml)).toBe(plain)
  })
})
