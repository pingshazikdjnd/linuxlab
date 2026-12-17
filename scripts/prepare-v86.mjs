/**
 * 准备 public/v86/ 下的离线运行时资源（默认保留本地已有 BIOS，追加 --force 可重新下载）。
 *
 * 用法：
 *   pnpm run prepare:v86
 *   pnpm run prepare:v86 -- --force
 */
import fs from 'node:fs'
import path from 'node:path'
import https from 'node:https'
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
    console.error(`[跳过] 未找到 ${src}，请先运行 pnpm install`)
    return
  }
  fs.copyFileSync(src, path.join(v86Dir, name))
  console.log(`[复制] ${name} <- ${path.relative(ROOT, src)}`)
}

function downloadAtomically(url, dest) {
  const tmpDest = `${dest}.tmp`
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      if (fs.existsSync(tmpDest)) {
        try {
          fs.unlinkSync(tmpDest)
        } catch {
          // ignore
        }
      }
    }
    const request = (u, redirects = 0) => {
      https
        .get(u, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume()
            if (redirects > 5) {
              cleanup()
              return reject(new Error('重定向次数过多'))
            }
            return request(res.headers.location, redirects + 1)
          }
          if (res.statusCode !== 200) {
            res.resume()
            cleanup()
            return reject(new Error(`HTTP ${res.statusCode}`))
          }
          const file = fs.createWriteStream(tmpDest)
          res.pipe(file)
          file.on('finish', () => {
            file.close(() => {
              try {
                fs.renameSync(tmpDest, dest)
                resolve()
              } catch (err) {
                cleanup()
                reject(err)
              }
            })
          })
          file.on('error', (err) => {
            cleanup()
            reject(err)
          })
        })
        .on('error', (err) => {
          cleanup()
          reject(err)
        })
    }
    request(url)
  })
}

const BIOS_BASE = 'https://raw.githubusercontent.com/copy/v86/master/bios/'
const biosFiles = ['seabios.bin', 'vgabios.bin']

copyFromPkg('libv86.js')
copyFromPkg('v86.wasm')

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
    console.error(`[失败] ${name}: ${e.message}`)
    console.error('        可手动从 https://github.com/copy/v86/tree/master/bios 下载后放入 public/v86/')
  }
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
