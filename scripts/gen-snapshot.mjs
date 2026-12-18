/**
 * 生成虚拟机快照（v86 state），用于把启动时间从 ~7s 降到 <1s。
 *
 * 用法：
 *   node scripts/gen-snapshot.mjs
 *   node scripts/gen-snapshot.mjs --memory 32 --out public/v86/vm.state-v1.bin.zst
 *
 * 原理：
 *   1. 内置一个静态服务器服务 public/
 *   2. Puppeteer 打开临时页面，用 linux.iso 冷启动 VM
 *   3. 等 getty 出现 login:，自动以 root 登录并清屏
 *   4. save_state() 拿到内存快照，用 zstd 压缩后写入 public/v86/
 *
 * 重要：
 *   - 快照与 memory_size、ISO、v86 版本强绑定。任何一项变化都必须重新生成，并换版本号。
 *   - 生成时必须与前端使用相同的 memory_size（默认 32MB）。
 *   - 若前端改用 ?fresh=1 冷启动，本快照不参与。
 */
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const puppeteer = require('puppeteer')

// ---------- 参数 ----------
const args = process.argv.slice(2)
const getArg = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const MEMORY_MB = Number(getArg('memory', '32'))
const OUT = path.resolve(ROOT, getArg('out', 'public/v86/vm.state-v1.bin.zst'))
const ISO = path.resolve(ROOT, getArg('iso', 'public/v86/linux.iso'))
const PORT = Number(getArg('port', '4318'))

if (!fs.existsSync(ISO)) {
  console.error(`[错误] 找不到 ISO: ${ISO}`)
  process.exit(1)
}

// ---------- 静态服务器 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zst': 'application/octet-stream',
  '.iso': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><div id="screen"></div>
<script src="/v86/libv86.js"></script>
<script>
window.__ready = false
window.__emu = null
window.__buf = ''
window.__gen = async (memoryMB) => {
  const emu = new V86({
    wasm_path: '/v86/v86.wasm',
    memory_size: memoryMB * 1024 * 1024,
    vga_memory_size: 2 * 1024 * 1024,
    screen_container: document.getElementById('screen'),
    bios: { url: '/v86/seabios.bin' },
    vga_bios: { url: '/v86/vgabios.bin' },
    cdrom: { url: '/__iso.iso' },
    autostart: true,
    disable_keyboard: true, disable_mouse: true, disable_speaker: true,
  })
  window.__emu = emu
  emu.add_listener('serial0-output-byte', b => { window.__buf += String.fromCharCode(b) })
  await new Promise((resolve, reject) => {
    const t0 = Date.now()
    let settled = false
    const finish = (err) => {
      if (settled) return
      settled = true
      clearInterval(iv)
      if (err) reject(err)
      else resolve()
    }
    emu.add_listener('download-error', (e) => {
      const detail = e && typeof e === 'object' ? (e.file_name || e.url || JSON.stringify(e)) : String(e || '')
      finish(new Error('资源加载失败: ' + (detail || 'download-error')))
    })
    const iv = setInterval(() => {
      const clean = window.__buf.replace(/\\x1b\\[[0-9;]*[A-Za-z]/g, '')
      if (/login:\\s*$/.test(clean)) { finish() }
      if (Date.now() - t0 > 90000) { finish(new Error('等待 login 超时')) }
    }, 100)
  })
  // 自动登录 root
  for (const c of 'root\\n') emu.serial0_send(c)
  await new Promise(r => setTimeout(r, 2000))
  // 清屏 + 留一个环境变量，作为"快照是登录态"的标记
  for (const c of 'clear\\n') emu.serial0_send(c)
  await new Promise(r => setTimeout(r, 800))
  for (const c of 'export SNAPSHOT_READY=1\\n') emu.serial0_send(c)
  await new Promise(r => setTimeout(r, 800))
  return window.__buf.replace(/\\x1b\\[[0-9;]*[A-Za-z]/g, '').slice(-200)
}
window.__save = async () => {
  const state = await window.__emu.save_state()
  const bytes = new Uint8Array(state)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}
window.__ready = true
</script></body></html>`

const publicRoot = path.resolve(ROOT, 'public')
const server = http.createServer((req, res) => {
  let urlPath
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0])
  } catch {
    res.writeHead(400)
    res.end('Bad Request')
    return
  }
  if (!urlPath.startsWith('/')) {
    res.writeHead(400)
    res.end('Bad Request')
    return
  }
  if (urlPath === '/__gen.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] })
    res.end(PAGE_HTML)
    return
  }
  if (urlPath === '/__iso.iso') {
    fs.readFile(ISO, (err, data) => {
      if (err) { res.writeHead(404); res.end('iso not found'); return }
      res.writeHead(200, { 'Content-Type': MIME['.iso'] })
      res.end(data)
    })
    return
  }
  const resolved = path.resolve(publicRoot, '.' + urlPath)
  const rel = path.relative(publicRoot, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403); res.end('Forbidden'); return
  }
  fs.readFile(resolved, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(resolved)] || 'application/octet-stream' })
    res.end(data)
  })
})

await new Promise(r => server.listen(PORT, '127.0.0.1', r))
console.log(`[1/4] 静态服务器就绪: http://127.0.0.1:${PORT}`)
console.log(`      内存 ${MEMORY_MB} MB, ISO: ${path.relative(ROOT, ISO)}`)

// ---------- 启动 VM 并生成 ----------
let browser = null
let exitCode = 0
try {
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] })
  const page = await browser.newPage()
  page.on('console', m => { if (m.type() === 'error') console.error('  [页面错误]', m.text().slice(0, 160)) })
  await page.goto(`http://127.0.0.1:${PORT}/__gen.html`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__ready === true, { timeout: 30000 })

  console.log('[2/4] 冷启动 VM 并等待 login ...')
  const tail = await page.evaluate((m) => window.__gen(m), MEMORY_MB)
  console.log('      登录后终端尾部:', JSON.stringify(tail.slice(-100)))

  console.log('[3/4] 保存内存快照 ...')
  const b64 = await page.evaluate(() => window.__save())
  const raw = Buffer.from(b64, 'base64')
  const zst = zlib.zstdCompressSync(raw)
  console.log(`      原始 ${(raw.length / 1048576).toFixed(2)} MiB → zstd ${(zst.length / 1048576).toFixed(2)} MiB`)

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const tmpOut = `${OUT}.tmp`
  fs.writeFileSync(tmpOut, zst)
  fs.renameSync(tmpOut, OUT)
  console.log(`[4/4] 已写入: ${path.relative(ROOT, OUT)}`)
  console.log('\n完成。请同步更新 src/config/vmProfiles.ts 中的 snapshotPath: "v86/' + path.basename(OUT) + '"')
  console.log('注意：文件名中的版本号在换镜像/改内存/升级 v86 时必须递增。')
} catch (e) {
  console.error('[失败]', e.message)
  exitCode = 1
} finally {
  await browser?.close()
  server.close()
}
process.exit(exitCode)