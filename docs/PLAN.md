# 历史规划文档（已归档参考）

> **归档说明**：本文档记录了项目 v1 → v2 重构早期的实测基线与分阶段构想。其中阶段 1（快照）、阶段 2（无刷新切关重置）、阶段 3（全量 62 关文案与自动校验）及阶段 5（构建与部署优化）已在当前 TypeScript v2.0 架构中全面重构落地；最新规范请以根目录 [README.md](../README.md) 与 [AGENTS.md](../AGENTS.md) 为准。

---

# 完整实施方案

> 目标：把「课程内容与虚拟机环境不匹配」和「每次打开等 7 秒」两个核心问题一次解决，
> 让平台达到「新手能跟着做、打开就能用」的状态。
>
> 本方案基于实测数据，不是估算。所有关键数字都标注了来源。

---

## 0. 现状基线（实测）

| 指标 | 当前值 | 说明 |
|---|---|---|
| 打开到终端可交互 | **7,400 ms** | 冷启动：WASM 编译 + SeaBIOS + 内核自解压 + init |
| 首次下载量 | 7.90 MB | `libv86.js` + `v86.wasm` + BIOS + `linux.iso` |
| 二次打开下载量 | ≈ 0 MB | 304 Not Modified |
| 镜像 | Buildroot 2013.08 + BusyBox 1.21.1 + Linux 2.6.34 | 5.4 MB ISO |
| 课程规模 | 13 课程 / 62 场景 / 113 md / 186 个 `{{exec}}` | — |
| 命令可跑率 | **44.6%** 直接可跑 / 15.6% 选项受限 / **32.8% 命令不存在** | 186 条实测分类 |

### 已经验证的优化（实测通过）

| 方案 | 到可交互 | 下载量 |
|---|---|---|
| 现状冷启动 | 7,400 ms | 5.4 MB |
| **zstd 快照（首次）** | **627 ms** | 8.88 MB |
| **zstd 快照（缓存命中）** | **548 ms** | ~0 MB |

快照额外验证：
- ✅ shell 环境变量 `SNAPSHOT_READY=1` 恢复成功（真实进程内存恢复）
- ✅ 恢复后可写文件
- ✅ 命令回显 51 ms

**技术要点**：v86 构造函数用 `initial_state: { url }`（不是 `state`），
快照与 `memory_size`、镜像、v86 版本强绑定，必须版本化。

---

## 1. 总体路线

```
阶段 1  快照接入            → 打开 0.6 秒          [1-2 小时]
阶段 2  场景切换提速        → 切关 0.5 秒、环境重置  [半天]
阶段 3  课程内容适配        → 186 条命令 100% 有交代 [1-2 天]
阶段 4  镜像升级（可选）    → 可跑率 44.6% → ~78%   [1-3 天]
阶段 5  部署优化            → 缓存、压缩、文档      [半天]
```

阶段 1–2 只改前端，零构建风险；阶段 3 纯文本；阶段 4 需要 Linux 构建环境。

---

## 阶段 1：快照接入

### 1.1 生成脚本 `scripts/gen-snapshot.mjs`

**职责**：启动一次 VM → 等登录 → 保存 state → zstd 压缩 → 写入 `public/v86/`。

```bash
node scripts/gen-snapshot.mjs \
  --iso public/v86/linux.iso \
  --memory 32 \
  --out public/v86/vm.state-v1.bin.zst
```

关键逻辑：
1. 临时页面加载 `libv86.js` + `linux.iso`，`autostart: true`
2. 监听 `serial0-output-byte`，匹配 `/login:\s*$/`
3. 发送 `root\n` → 等 2 秒 → `clear\n` → `export SNAPSHOT_READY=1\n`
4. `emu.save_state()` → ArrayBuffer（32MB 内存约 27.92 MiB）
5. `zlib.zstdCompressSync()` → 约 8.88 MiB
6. 写文件

**约束**：
- 内存大小必须与前端配置一致，否则快照失效
- 换 ISO / 升 v86 必须重新生成并换版本号
- 脚本本身依赖 `puppeteer`（已在 devDependencies）

### 1.2 `src/main.js` 改造

**改动点 A — 配置（第 259-264 行）**

```js
// 现在
memory_size: 32 * 1024 * 1024,
vga_memory_size: 2 * 1024 * 1024,
bios: { url: '/v86/seabios.bin' },
vga_bios: { url: '/v86/vgabios.bin' },
cdrom: { url: '/v86/linux.iso' },

// 改为（快照模式）
memory_size: 32 * 1024 * 1024,
vga_memory_size: 2 * 1024 * 1024,
initial_state: { url: '/v86/vm.state-v1.bin.zst' },
```

**改动点 B — 就绪状态**

```js
emulator.add_listener('emulator-ready', () => {
  setStatus('Terminal Connected', '#4ade80')
})
```

**改动点 C — 删除失效的自动登录块**

快照里 shell 已登录，`login:` 监听永远不会触发。删除：
- `bootBuffer` / `hasLoggedIn`
- `/login:\s*$/` 匹配分支
- 登录后的 `root\n` 与 `clear\n` 发送逻辑

**改动点 D — 冷启动兜底**

```js
const useSnapshot = !new URLSearchParams(location.search).has('fresh')
const baseConfig = {
  wasm_path: '/v86/v86.wasm',
  memory_size: 32 * 1024 * 1024,
  vga_memory_size: 2 * 1024 * 1024,
  screen_container: hiddenScreen,
  autostart: true,
  disable_keyboard: true, disable_mouse: true, disable_speaker: true,
}
const config = useSnapshot
  ? { ...baseConfig, initial_state: { url: '/v86/vm.state-v1.bin.zst' } }
  : {
      ...baseConfig,
      bios: { url: '/v86/seabios.bin' },
      vga_bios: { url: '/v86/vgabios.bin' },
      cdrom: { url: '/v86/linux.iso' },
    }
```

访问 `?fresh=1` 强制冷启动（快照损坏时救援）。

### 1.3 验收

- [ ] 打开实战页，终端可交互 **< 1 秒**
- [ ] `pwd`、`ls`、`echo` 正常回显
- [ ] 状态点变绿、文案为 `Terminal Connected`
- [ ] `?fresh=1` 能退回冷启动
- [ ] `npm run build` 通过
- [ ] 离线（拦截外网）仍可用

---

## 阶段 2：场景切换提速

### 2.1 问题

现在每次切课程/场景都 `window.location.reload()`（`main.js` 5 处），
页面重载 + VM 冷启动。用快照后重载仍然要重新下载/解压 state。

### 2.2 方案

**保留一个 emulator 实例，切换场景时 `restore_state` 重置。**

```js
// 模块级
let emulator = null
let savedState = null   // 首次加载后保留 ArrayBuffer（27.92 MiB）

async function resetVm() {
  if (!emulator || !savedState) return
  emulator.stop()
  await emulator.restore_state(savedState)
  emulator.run()
}
```

**路由改造**：把 5 处 `location.reload()` 换成视图切换 + `renderXxx()`，
切场景时调用 `resetVm()`。

**收益**：
- 切关 **< 500 ms**（restore 实测约 48 ms + 课程 md 加载）
- 环境自动重置，解决"上一关 `rm -rf` 污染下一关"
- 不再整页刷新，滚动位置/主题不丢

### 2.3 风险

- `restore_state` 要求构造参数一致 —— 必须复用同一个 emulator 实例
- 内存占用：`savedState` 常驻 27.92 MiB（可接受；也可改为切关时重新 fetch，缓存命中约 100 ms）
- xterm 需要 `term.reset()` 清理旧内容

### 2.4 验收

- [ ] 首页 → 课程 → 实战 → 返回 → 切换场景，全程无整页刷新
- [ ] 切关后终端是干净的 `/root%`
- [ ] 上一关创建的文件不残留
- [ ] 快速连点不同场景不会错乱

---

## 阶段 3：课程内容适配

### 3.1 目标

**186 条 `{{exec}}` 命令 100% 有明确交代**：要么能跑出预期结果，要么明确标注"本机不支持，请阅读"。

### 3.2 分类处理

| 类别 | 数量 | 处理方式 |
|---|---|---|
| 直接可跑 | 83 | 保持，补"预期输出" |
| 选项受限 | 29 | 改 BusyBox 写法（`tar -cf - \| gzip`、`-size +10240k`、`ls -la`） |
| 命令缺失 | 61 | 能替代的替代，不能替代的标注阅读 |
| 未归类 | 13 | 逐条人工确认 |

### 3.3 替代对照（已在 README 建立）

| 缺失 | 替代 |
|---|---|
| `sudo -u` | `su user -c '...'` |
| `useradd` | `adduser -D user` |
| `nano` / `vim` | `vi` |
| `locate` | `find / -name '*x*' 2>/dev/null` |
| `whereis` | `which` / `find` |
| `history` | `cat ~/.ash_history` |
| `cal` | `date`（或标阅读） |
| `systemctl` / `journalctl` | 标阅读（环境无 systemd） |
| `ss` | `netstat -tuln` |
| `lscpu` / `lsblk` | `cat /proc/cpuinfo` / `/proc/partitions` |
| `curl` | `wget`（无外网时标阅读） |
| `git` | 阶段 4 解决；在此之前标"自备环境练习" |

### 3.4 课程索引增强

在 `courses_db.json` 每个 scenario 增加：

```json
{
  "id": "lf-7-sudo",
  "title": "7. 提权魔法",
  "description": "...",
  "mode": "partial"   // "hands-on" | "partial" | "reading"
}
```

首页/详情页根据 `mode` 显示徽章：`可实操` / `部分可实操` / `阅读课`。

### 3.5 新手引导

1. 新增「学习路径」区块：零基础 → 基础前 6 关 → 进阶；原理型关卡标"进阶阅读"
2. 每关顶部加：`前置要求` + `学完能做什么`
3. 企业实践/反模式改为可折叠「延伸阅读」

### 3.6 验收

- [ ] 随机抽 20 条 `{{exec}}`，敲下去没有"第三种情况"（成功 / 明确提示）
- [ ] 62 个场景逐个过，标 `hands-on` 的都能完成
- [ ] 首页能看到每个课程的可实操比例

---

## 阶段 4：镜像升级（可选，但能解决 Git）

### 4.1 目标

把可跑率从 44.6% 提到约 78%，重点是 **Git 8 关**和所有"选项受限"项。

### 4.2 构建方案（经核验修正）

| 项 | 选择 | 理由 |
|---|---|---|
| Buildroot | **2025.02 LTS+** | 2024.02 已于 2025-03 EOL |
| 架构 | `BR2_x86_i686` | v86 只支持 32 位；i686 比 i486 快 |
| 根文件系统 | `BR2_TARGET_ROOTFS_INITRAMFS=y` | 编进内核，RAM 中可写，避开 ISO 只读 |
| 串口登录 | `GETTY=y` + `PORT="ttyS0"` + `ENABLE_ROOT_LOGIN=y` + `PASSWD=""` | 不加就没有 `login:`，前端永远卡住 |
| BusyBox | `SHOW_OTHERS=y` + config fragment 关冲突 applet | 否则 GNU 工具被 `ln -fs` 覆盖 |
| shell | `BR2_SYSTEM_BIN_SH_BASH=y` | `history`/`!!`/`.bashrc` 需要 bash |

**必装包（最小集，约 25–35 MB）**：
```
coreutils, tar, gzip, findutils, diffutils,
procps-ng, util-linux(+binaries+cal),
bash, git
```

**按需追加**：`nano`, `vim(+runtime)`, `sudo`, `shadow`,
`iproute2`, `strace`, `openssh(+client)`, `rsync`

**不装**：`tcpdump`, `netcat`, `wget`, `curl`（无外网，装了也用不了）、`lsof`（BusyBox 已有）

### 4.3 产出

1. 新 `linux.bin`（内核 + initramfs）
2. 用阶段 1 脚本生成新快照（256MB 内存，约 8–15 MB）
3. 前端改 `memory_size: 256MB` + 新快照 URL

### 4.4 前置条件

构建自定义 Buildroot 镜像需要可用的 Linux 构建环境（如 Linux 主机、WSL2 或 Docker 容器，预留 10–20 GB 磁盘空间及 `gcc`/`make`/`bison`/`flex` 等编译工具链）。

### 4.5 验收

- [ ] `git --version`、`bash --version`、`tar -czf`、`find -size +1M`、`ls --all` 全部正常
- [ ] `history`、`!!`、`.bashrc` 正常
- [ ] 新快照启动 < 1.5 秒
- [ ] Git 8 关完整走通

---

## 阶段 5：部署优化

| 项 | 做法 |
|---|---|
| 长缓存 | `public/v86/` 设 `Cache-Control: public, max-age=31536000, immutable`，文件名带版本 |
| 传输压缩 | 静态资源开 Brotli/Gzip（state 已 zstd，不重复压） |
| 分块加载 | `linux.iso` 改 `async: true`（大镜像时必要） |
| 加载进度 | 用 `download-progress` 事件替换"约需 3~5 秒"的静态文案 |
| 文档 | README 补：快照生成流程、何时需要重新生成、`?fresh=1` 救援 |

---

## 5. 明确不做

| 项 | 原因 |
|---|---|
| systemd / journalctl 实操 | 需要 systemd + cgroups，镜像体积和启动代价大，课程价值低 |
| iptables / SELinux 实操 | 内核模块 + 策略，成本远高于收益 |
| Kubernetes / 网络类课程实操 | 需要集群/外网 relay，单镜像不可能 |
| 完整 Debian/Ubuntu | v86 单核 32 位模拟，启动和运行都太慢 |

这些课程保持"阅读模式"，并在索引里标注。

---

## 6. 风险与回退

| 风险 | 影响 | 回退 |
|---|---|---|
| 快照损坏/不兼容 | 打不开 | `?fresh=1` 冷启动；删除 state 文件即自动回退 |
| 改 `memory_size` 忘记重生成 | 打不开 | 版本化命名 + 生成脚本校验内存 |
| v86 升级导致 state 格式变化 | 打不开 | 文件名带 v 号；升级时重生成 |
| 场景切换改造引入 bug | 交互异常 | 保留整页 reload 作为降级开关 |
| 阶段 4 构建失败 | 无法升级 | 不影响阶段 1–3 的成果 |

---

## 7. 时间与依赖

| 阶段 | 预估 | 依赖 |
|---|---|---|
| 1 快照接入 | 1–2 小时 | 无 |
| 2 场景切换 | 半天 | 阶段 1 |
| 3 课程适配 | 1–2 天 | 无（可与 2 并行） |
| 4 镜像升级 | 1–3 天 | Linux 构建环境 |
| 5 部署优化 | 半天 | 阶段 1 |

**最小可用版本（MVP）= 阶段 1 + 阶段 3 的核心部分**，约 2 天。

---

## 8. 总验收清单

- [ ] 打开实战页 < 1 秒可敲命令
- [ ] 切换场景 < 1 秒，环境干净
- [ ] 186 条 `{{exec}}` 全部有明确交代
- [ ] 62 个场景标注了 `hands-on` / `partial` / `reading`
- [ ] 首页显示学习路径和可实操比例
- [ ] `npm run build` 通过
- [ ] 离线可用（无外网请求）
- [ ] README 完整说明快照生成与救援流程