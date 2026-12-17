import { describe, expect, it } from 'vitest'
import { extractExecCommands, renderStepMarkdown } from '../src/core/course/markdownRenderer'

describe('renderStepMarkdown', () => {
  it('renders fenced and inline {{exec}} blocks safely with HTML escaping', () => {
    const md = [
      '说明行内命令 `pwd`{{exec}}。',
      '',
      '```bash',
      'strace -p <PID> && echo "a&b"',
      '```{{exec}}',
    ].join('\r\n')

    const res = renderStepMarkdown(md, { allowQuickSend: true, isReadingMode: false })
    expect(res.execCommands).toEqual(['strace -p <PID> && echo "a&b"', 'pwd'])
    expect(res.html).toContain('exec-card')
    expect(res.html).toContain('&lt;PID&gt;')
    expect(res.html).toContain('a&amp;b')
    expect(res.html).toContain('data-action="run-cmd"')
  })

  it('omits run button when quickSend is disabled or reading mode is active', () => {
    const md = '```bash\nls -la\n```{{exec}}'
    const practice = renderStepMarkdown(md, { allowQuickSend: false })
    expect(practice.html).not.toContain('data-action="run-cmd"')

    const reading = renderStepMarkdown(md, { allowQuickSend: true, isReadingMode: true })
    expect(reading.html).not.toContain('data-action="run-cmd"')
  })

  it('sanitizes dangerous script/svg/javascript URLs while preserving code content like online=1', () => {
    const md = [
      '> ⚠️ 注意 BusyBox 差异',
      '',
      '<script>alert(1)</script><svg/onload=alert(2)><a href="javascript:alert(3)">bad</a>',
      '',
      '<details><summary>展开</summary>内容</details>',
      '',
      '```bash',
      'echo "online=1 only=true"',
      '```{{exec}}',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: false })
    expect(res.html).toContain('callout-warn')
    expect(res.html).toContain('<details>')
    expect(res.html).not.toContain('<script')
    expect(res.html).not.toContain('<svg')
    expect(res.html).not.toContain('onload=')
    expect(res.html).not.toContain('javascript:')
    expect(res.html).toContain('online=1 only=true')
  })

  it('preserves $$ and $& verbatim inside exec and fenced code blocks', () => {
    const md = [
      '```bash',
      'ls -ld /proc/$$/cwd && echo "$&"',
      '```{{exec}}',
      '',
      '```bash',
      'cat /proc/$$/status',
      '```',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: true })
    expect(res.html).toContain('/proc/$$/cwd')
    expect(res.html).toContain('$&amp;')
    expect(res.html).toContain('/proc/$$/status')
    expect(res.html).not.toContain('/proc/$/cwd')
  })

  it('extracts exec commands accurately', () => {
    const cmds = extractExecCommands('```bash\nmkdir -p a/b\n```{{exec}}\n\n`ls -la`{{exec}}')
    expect(cmds).toEqual(['mkdir -p a/b', 'ls -la'])
  })

  it('does not swallow preceding normal fenced code blocks before an {{exec}} block', () => {
    const md = [
      '```text',
      '/root',
      '```',
      '',
      '正常正文段落',
      '',
      '```bash',
      'ls -la',
      '```{{exec}}',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: false })
    expect(res.execCommands).toEqual(['ls -la'])
    expect(res.html).toContain('code-block')
    expect(res.html).toContain('正常正文段落')
    expect(res.html).toContain('exec-card')
  })

  it('prevents placeholder collisions across consecutive blocks, strips unclosed math, and blocks protocol-relative URLs', () => {
    const md = [
      '<math><a href="//evil.example/x">phish</a>',
      '',
      '<details><summary>ok</summary>safe</details>',
      '',
      '```bash',
      'echo "@@LLB_BLOCK_2@@"',
      '```',
      '',
      '```bash',
      'echo "second"',
      '```{{exec}}',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: false })
    expect(res.html).toContain('<details>')
    expect(res.html).not.toContain('<math')
    expect(res.html).not.toContain('//evil.example')
    expect(res.html).toContain('@@LLB_BLOCK_2@@')
    expect(res.html).toContain('echo &quot;second&quot;')
  })
})
