/**
 * 准备 public/v86/ 下的离线运行时资源（默认保留本地已有 BIOS，追加 --force 可重新下载）。
 *
 * 用法：
 *   pnpm run prepare:v86
 *   pnpm run prepare:v86 -- --force
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const v86Dir = path.resolve(ROOT, 'public/v86')
const require = createRequire(path.join(ROOT, 'package.json'))
const forceDownload = process.argv.includes('--force')

fs.mkdirSync(v86Dir, { recursive: true })

function resolveV86BuildDir() {
  try {
    const pkgPath = require.resolve('v86/package.json')
    return path.join(path.dirname(pkgPath), 'build')
  } catch {
    return path.resolve(ROOT, 'node_modules/v86/build')
  }
}

const npmBuildDir = resolveV86BuildDir()

function copyFromPkg(name) {
  const src = path.join(npmBuildDir, name)
  if (!fs.existsSync(src)) {
    console.error(`[缺失] 未找到 ${src}，请先运行 pnpm install`)
    return false
  }
  try {
    fs.copyFileSync(src, path.join(v86Dir, name))
    const destSize = fs.statSync(path.join(v86Dir, name)).size
    if (destSize <= 0) {
      console.error(`[失败] 复制 ${name} 后文件为空`)
      return false
    }
    console.log(`[复制] ${name} <- ${path.relative(ROOT, src)}`)
    return true
  } catch (err) {
    console.error(`[失败] 复制 ${name}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

async function downloadAtomically(url, dest) {
  const tmpDest = `${dest}.tmp`
  let fd = null
  try {
    const res = await fetch(url, {
      headers: { 'Accept-Encoding': 'identity' },
      signal: AbortSignal.timeout(30000),
      redirect: 'follow',
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`)
    }
    const contentEncoding = res.headers.get('content-encoding')
    const contentLengthHeader = !contentEncoding ? res.headers.get('content-length') : null
    const expectedLength =
      contentLengthHeader !== null && contentLengthHeader.trim() !== ''
        ? Number(contentLengthHeader)
        : null
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0) {
      throw new Error('下载结果为空文件')
    }
    if (expectedLength !== null && Number.isFinite(expectedLength) && buf.length !== expectedLength) {
      throw new Error(`下载不完整: 预期 ${expectedLength} bytes，实际 ${buf.length} bytes`)
    }
    fd = fs.openSync(tmpDest, 'w')
    fs.writeSync(fd, buf, 0, buf.length)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmpDest, dest)
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close error
      }
      fd = null
    }
    if (fs.existsSync(tmpDest)) {
      try {
        fs.unlinkSync(tmpDest)
      } catch {
        // ignore unlink error
      }
    }
    throw err
  }
}

const BIOS_BASE = 'https://raw.githubusercontent.com/copy/v86/master/bios/'
const pkgFiles = ['libv86.js', 'v86.wasm']
const biosFiles = ['seabios.bin', 'vgabios.bin']
const failedAssets = []

for (const name of pkgFiles) {
  if (!copyFromPkg(name)) {
    failedAssets.push(name)
  }
}

for (const name of biosFiles) {
  const dest = path.join(v86Dir, name)
  if (!forceDownload && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`[保留] ${name} 已存在（${fs.statSync(dest).size} bytes），跳过下载（传 --force 可覆盖）`)
    continue
  }
  try {
    console.log(`[下载] ${name} ...`)
    await downloadAtomically(BIOS_BASE + name, dest)
    console.log(`[完成] ${name} (${fs.statSync(dest).size} bytes)`)
  } catch (e) {
    failedAssets.push(name)
    console.error(`[失败] ${name}: ${e instanceof Error ? e.message : String(e)}`)
    console.error('        可手动从 https://github.com/copy/v86/tree/master/bios 下载后放入 public/v86/')
  }
}

if (failedAssets.length > 0) {
  console.error(`\n[错误] 以下必备 v86 资源未准备就绪: ${failedAssets.join(', ')}`)
  process.exit(1)
}

const iso = path.join(v86Dir, 'linux.iso')
if (!fs.existsSync(iso)) {
  console.warn('\n[警告] 缺少 public/v86/linux.iso —— 该镜像需自备，虚拟机冷启动依赖它。')
}
const snapshot = path.join(v86Dir, 'vm.state-v1.bin.zst')
if (!fs.existsSync(snapshot)) {
  console.warn('[提示] 缺少快照文件 public/v86/vm.state-v1.bin.zst，可运行 pnpm run gen:snapshot 生成。')
}
console.log('\n资源准备完成。')
