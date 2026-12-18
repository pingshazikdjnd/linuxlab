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
    expect(res.html).toContain('&quot;second&quot;')
    const doc = new DOMParser().parseFromString(`<body>${res.html}</body>`, 'text/html')
    expect(doc.querySelector('.exec-card-code code')?.textContent).toBe('echo "second"')
  })

  it('wraps markdown tables in .table-scroll and applies lightweight syntax tokens', () => {
    const md = [
      '| 参数 | 含义 |',
      '| :--- | :--- |',
      '| `-la` | 列出隐藏文件 |',
      '',
      '```bash',
      '# 列出详情',
      'ls -la /root',
      '```{{exec}}',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: true })
    expect(res.html).toContain('<div class="table-scroll"><table>')
    expect(res.html).toContain('tok-comment')
    expect(res.html).toContain('tok-flag')
    const doc = new DOMParser().parseFromString(`<body>${res.html}</body>`, 'text/html')
    expect(doc.querySelector('.exec-card-code code')?.textContent).toBe('# 列出详情\nls -la /root')
  })

  it('renders insight callouts and interactive micro-quiz details blocks cleanly', () => {
    const md = [
      '> 🧠 **核心直觉**：目录也是文件，执行权限 `x` 决定能否进入目录。',
      '',
      '<details class="micro-quiz">',
      '<summary>🤔 现场微思考：为何删文件需要父目录写权限？</summary>',
      '',
      '删除文件本质上是修改父目录的数据块（移除 **dentry** 条目），而非改写目标文件本身。',
      '',
      '</details>',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: false })
    expect(res.html).toContain('callout-insight')
    expect(res.html).toContain('<details class="micro-quiz">')
    expect(res.html).toContain('<strong>dentry</strong>')
  })

  it('preserves paired <p> tags when inline {{exec}} appears at paragraph start or end and blocks backslash protocol-relative URLs', () => {
    const md = [
      '`pwd`{{exec}} 用于查看当前目录。',
      '',
      '也可以试试 `ls -la`{{exec}}',
      '',
      '<a href="/\\evil.example/a">slash</a> <a href="\\\\evil.example/b">bs</a>',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: true })
    expect(res.html).toContain('<p><button type="button" class="exec-inline"')
    expect(res.html).toContain('查看当前目录。</p>')
    expect(res.html).toContain('<p>也可以试试 <button type="button" class="exec-inline"')
    expect(res.html).toContain('</button></p>')
    expect(res.html).not.toContain('evil.example')
  })

  it('does not parse inline {{exec}} examples inside plain fenced code blocks (backticks or tildes)', () => {
    const md = [
      '```markdown',
      '示例写法：`ls -la`{{exec}}',
      '```',
      '',
      '~~~text',
      '另一个示例：`cat /etc/passwd`{{exec}}',
      '~~~',
      '',
      '真正可执行的行内命令：`pwd`{{exec}}',
    ].join('\n')

    const res = renderStepMarkdown(md, { allowQuickSend: true })
    expect(res.execCommands).toEqual(['pwd'])
    expect(extractExecCommands(md)).toEqual(['pwd'])

    const doc = new DOMParser().parseFromString(`<body>${res.html}</body>`, 'text/html')
    const preCodes = Array.from(doc.querySelectorAll('.code-block pre code'))
    expect(preCodes).toHaveLength(2)
    for (const codeEl of preCodes) {
      expect(codeEl.querySelector('button')).toBeNull()
    }
    expect(preCodes[0].textContent).toContain('`ls -la`{{exec}}')
    expect(preCodes[1].textContent).toContain('`cat /etc/passwd`{{exec}}')
    expect(doc.querySelectorAll('button.exec-inline')).toHaveLength(1)
  })

  it('ignores {{exec}} examples inside list-indented plain fences and 4-backtick nested fences', () => {
    const md = [
      '- 列表中的示例：',
      '  ```markdown',
      '  不要执行：`ls -la`{{exec}}',
      '  ```',
      '',
      '````md',
      '```bash',
      'ls -la',
      '```{{exec}}',
      '````',
    ].join('\n')

    expect(extractExecCommands(md)).toEqual([])
    const res = renderStepMarkdown(md, { allowQuickSend: true })
    expect(res.execCommands).toEqual([])

    const doc = new DOMParser().parseFromString(`<body>${res.html}</body>`, 'text/html')
    const preCodes = Array.from(doc.querySelectorAll('.code-block pre code'))
    expect(preCodes).toHaveLength(2)
    for (const codeEl of preCodes) {
      expect(codeEl.querySelector('button')).toBeNull()
    }
    expect(preCodes[0].textContent).toContain('`ls -la`{{exec}}')
    expect(preCodes[1].textContent).toContain('```bash\nls -la\n```{{exec}}')
  })
})
