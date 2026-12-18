# LinuxLab v2 现代虚拟机镜像升级方案

> **状态**：规划归档（暂未实施）  
> **适用范围**：后续将 LinuxLab 底层虚拟机从 2013 版 Buildroot + BusyBox 升级至现代轻量 32 位 Linux 环境（支持 `bash`、`git`、`vim`、`iproute2`、`strace` 等工具）时的架构设计、v86 磁盘协议、存储控制与实施蓝图。

---

## 1. 背景与现状基线

### 1.1 当前镜像实测体量（`public/v86/`，按 `1 MiB = 1024 × 1024 B` 计）

| 文件 | 实测字节 / 大小 | 作用 |
| --- | ---: | --- |
| `linux.iso` | 5,666,816 B (**5.40 MiB**) | Buildroot 2013.08.1 + BusyBox 1.21.1 + Linux 2.6.34（initramfs 全量载入内存） |
| `vm.state-v1.bin.zst` | 9,311,771 B (**8.88 MiB**) | 32 MB 内存快照（zstd 压缩） |
| `v86.wasm` + `libv86.js` + BIOS | 2,620,067 B (**2.50 MiB**) | v86 0.5.432 模拟器与固件（升级镜像不增加此项） |
| **合计** | **17,598,654 B (16.78 MiB)** | 其中镜像 + 快照 = **14.28 MiB** |

### 1.2 现有瓶颈与课程构成

1. **工具链过旧与裁剪严重**：缺少 `git`、`bash`、`vim`、`stat`、`ss`、`strace`、`cat -n`、`find -delete`、`tar -z`、`free -h`、`sort -h` 等，导致 **模块 5（Git 全部 8 关 / 10 步）** 与部分进阶/排障课只能停留在阅读模式，另有 **14 关 `partial`** 必须绕写 BusyBox 兼容命令。
   - 现行 62 关的 28 关 `reading` 分布：基础模块 2 关 + 进阶模块 9 关 + 排障模块 4 关 + Git 模块 8 关 + 模块 6（Kubernetes 与容器网络拓展阅读）5 关 = 28 关。
2. **根分区容量极小**：当前 `/`（ext2）总容量仅 3.7 MB、空闲不足 800 KB，限制了实操环境的测试数据规模。
3. **initramfs 双份存储问题**：当前 `linux.iso` 启动时把完整根文件系统解压进 32 MB RAM，再由 `save_state()` 把内存拍成 `vm.state-v1.bin.zst`，导致系统文件在仓库中实际存了两份（`linux.iso` 一份 + `vm.state` 一份）。

---

## 2. 核心架构选型：单文件只读 SquashFS + 内存 OverlayFS

> **宿主机零侵入说明**：本方案中的「单文件虚拟盘（`hda`）」只是 `public/v86/` 目录下的普通二进制文件，**不会**在 Windows「此电脑」中挂载任何虚拟盘符或安装驱动；所谓挂载仅发生在浏览器 WebAssembly 内存沙盒中。

### 2.1 四种存储形态对比

| 维度 | `ISO + initramfs`（现状） | `9p` 散文件目录 | 可写 `ext4` 单文件 `hda` | **只读 `SquashFS` 单文件 `hda` + 内存 `OverlayFS`（推荐）** |
| --- | --- | --- | --- | --- |
| `public/v86/` 文件整洁度 | 干净（2 文件） | 极差（数百至数千散文件） | 干净（2 文件） | **干净（2 文件：`linux-v2.img` + `vm.state-v2.bin.zst`）** |
| Windows NTFS / SSD 写入放大 | 低（顺序大文件） | **高**（构建/拷贝/缓存/杀毒频繁触发大量小随机写与 4 KB 簇浪费） | 低（顺序大文件） | **低**（构建与浏览器首屏缓存均为大块顺序读写；运行时全在内存，宿主机零写入） |
| 快照是否重复存根文件系统 | **是（体积翻倍）** | 否 | 否 | **否（需配合 §2.2 自定义稀疏只读 `loadable` 或 `AsyncXHRBuffer`）** |
| 切关 `restore_state()` 安全性 | 安全（全在 RAM） | 视实现而定 | **危险**（内存页缓存回滚但磁盘脏块未回滚，易损毁文件系统） | **100% 安全无损**（根盘永久只读，所有写入落在内存 `tmpfs` 层，恢复快照瞬间原子回滚） |
| 镜像压缩率 | 中 | 无统一压缩 | 差（未压缩文件系统含空块） | **极高**（SquashFS `zstd` 压缩比约 3:1，且模拟 CPU 解压极快） |

### 2.2 v86 0.5.432 `hda` 快照序列化约束（关键避坑）

核对仓库当前锁定版本 `v86@0.5.432`（`libv86`）源码，实施 `hda` + 快照必须严格遵守以下 4 条底层铁律：

1. **禁止直接传 `hda: { buffer }`（`SyncBuffer`）拍快照**：`IDEInterface.get_state()` 会调用 `SyncBuffer.get_state()` 将**整张磁盘镜像（12–16 MiB）再次完整打进快照**；因 SquashFS 已高压缩，zstd 二次压缩收益趋近于 0，会导致 `vm.state-v2.bin.zst` 膨胀至 19–26 MiB 击穿 25 MiB 单文件上限，且每次 `restore_state()` 都会重新 `.slice()` 整盘。
2. **`SyncBuffer` 与 `AsyncXHRBuffer` 快照格式二进制不兼容**：`SyncBuffer` 序列化 `[byteLength, Uint8Array]`，而 `AsyncXHRBuffer` 序列化稀疏脏块列表 `[ [ [blockIdx, Uint8Array(256)], ... ] ]`。`gen-snapshot.mjs` 与前端 `vmEngine.ts` 必须使用完全一致的 `hda` 磁盘状态协议，严禁混用。
3. **快照恢复分支必须继续传入 `hda`**：不能照搬 v1 省略 `cdrom` 的做法。若 `new V86({ initial_state })` 未传入 `hda`，`IDEController` 不会实例化主 IDE 通道（`this.primary`）且 PCI BAR 为空，`restore_state()` 会静默跳过磁盘恢复，Linux 6.6 读取 SquashFS 块即挂死。
4. **推荐使用自定义只读 `loadable`（零 HTTP Range 依赖 + 零快照重复）**：
   - **主选方案（推荐）**：前端单次 `fetch` `linux-v2.img` 为常驻只读 `Uint8Array`，包装为 v86 原生支持的 `loadable` 对象（实现 `byteLength`、`load()`、`get(offset, len, fn)`、`set(offset, data, fn)` 及 `get_state()`/`set_state()`），其 `get_state()` 严格按 `AsyncXHRBuffer` 格式仅序列化写脏块（对只读盘即空数组 `[[]]`，仅占数字节）。该方案同时具备：① 快照零重复存储、② 100% 纯离线兼容任意静态托管（无 HTTP `206 Range` 要求、不怕 CDN 压缩）、③ `restore_state()` 切关重置零网络回源。
   - **备选方案（真按需分块）**：前后端均统一使用 `hda: { url, async: true, size, fixed_chunk_size }`，同时要求 `gen-snapshot.mjs` 内置静态服务完整实现 HTTP `206 Partial Content` + `Content-Range`，并在生产 Web 服务器对 `.img` 严格禁用 gzip/brotli（注意 `AsyncXHRBuffer.set_state()` 会清空 `block_cache`，切关重置后可能触发重复 Range 请求）。

### 2.3 能力边界（明确不强塞的项目）

- **Kubernetes 与容器网络拓展阅读模块（5 关，无独立 Docker 模块）**：v86 为浏览器内软件模拟的 **32 位 x86 CPU**，无 64 位内核与硬件虚拟化，不适合运行容器引擎与 K8s，该模块维持专注阅读模式。
- **systemd**：在模拟 32 位 CPU 上启动慢、内存开销高，不内置，仍以深度阅读剖析其机制；镜像内采用轻量 BusyBox `init` 保证极速冷启动。

---

## 3. 目标镜像规格与体积预算

### 3.1 推荐档位（档位 1：轻量现代版）

- **内核与基础库**：**自编译精简 32 位 Linux 6.6 LTS 内核** + **musl libc** 用户态（基于 Alpine 3.21 x86 rootfs 裁剪或 Buildroot 2025.02；注意 Alpine 官方 `linux-lts`/`linux-virt` 通用内核体积过大，不直接复用）。
- **虚拟内存**：`64 MB`（VGA 仍保持 `2 MB`）。
- **内置工具清单**：
  - 满血 **BusyBox 1.36+**（开启 `stat`、`cat -n`、`find -delete`、`tar -z/-j`、`free -h`、`sort -h`、`pgrep`/`pkill`、`nc` 等完整 applet）
  - **GNU `bash` 5.2**（支持数组、完整 `history`、`[[ ... ]]`、花括号展开）
  - **精简 `git` 2.4x**（移除 `perl`、`git-gui`、`gitk`、多语言包与 man 文档，仅保留本地与核心 CLI 子命令，离线实操无需 `curl`/TLS 或仅保留最小静态依赖）
  - **`vim`**（tiny/minimal 构建）
  - **`iproute2`**（`ip`、`ss`）
  - **`procps-ng`**（标准 `ps`、`top`、`free`、`sysctl`）
  - **`strace`**、**`file`**
- **预期体量与净增量**（配合 §2.2 只读 `loadable`，替换现有 `linux.iso` + `vm.state-v1.bin.zst`）：

| 资产 | 现行 v1 | 升级后 v2（估算） | 净变化 |
| --- | ---: | ---: | ---: |
| 镜像文件 | `linux.iso` (5.40 MiB) | `linux-v2.img` (**12–16 MiB**) | +6.6 ~ +10.6 MiB |
| 内存快照 | `vm.state-v1.bin.zst` (8.88 MiB) | `vm.state-v2.bin.zst` (**7–10 MiB**) | -1.9 ~ +1.1 MiB |
| **镜像 + 快照合计** | **14.28 MiB** | **19–26 MiB** | **+4.7 ~ +11.7 MiB** |
| **单文件上限合规** | ✅ < 25 MiB | ✅ 单文件均 ≤ 16 MiB（兼容 Cloudflare Pages 25 MiB 单文件上限） | — |

### 3.2 可选高配档位（档位 2：满血 GNU Alpine 版，仅作备选）

- 在档位 1 基础上增加完整 GNU `coreutils` / `findutils` / `gawk` / `tmux` / `curl` / `openssh`（128 MB RAM）：镜像约 **30–45 MiB**，快照 **12–20 MiB**，净增加 **+28 ~ +50 MiB**；若加 Python 3 再增 **+15 ~ +25 MiB**。
- **注意**：一旦单文件超过 25 MiB，需改用分块加载、GitHub Releases 外置下载脚本或对象存储，不再适合直接提交到普通 Git 仓库或 Cloudflare Pages。

---

## 4. 镜像制作流水线（在 Linux 构建机 / VPS 执行）

建议直接在 Linux 环境中完成制作（如已配置的 `vps`），避免 Windows 下交叉编译与 loop 设备限制。

### 4.1 必备内核配置与分区启动布局（单文件 `linux-v2.img`）

- **必备内置内核选项（`y`，非模块）**：
  - 磁盘与总线（匹配 v86 模拟的 Intel PIIX3 IDE `8086:7010`）：`CONFIG_PCI=y`、`CONFIG_SCSI=y`、`CONFIG_BLK_DEV_SD=y`、`CONFIG_ATA=y`、`CONFIG_ATA_SFF=y`、`CONFIG_ATA_BMDMA=y`、`CONFIG_ATA_PIIX=y`
  - 文件系统与压缩：`CONFIG_EXT4_FS=y`（含 ext2 兼容）、`CONFIG_SQUASHFS=y`、`CONFIG_SQUASHFS_ZSTD=y`、`CONFIG_OVERLAY_FS=y`、`CONFIG_TMPFS=y`、`CONFIG_DEVTMPFS=y`、`CONFIG_DEVTMPFS_MOUNT=y`
  - 串口与虚拟终端：`CONFIG_SERIAL_8250=y`、`CONFIG_SERIAL_8250_CONSOLE=y`、`CONFIG_UNIX98_PTYS=y`
  - 裁剪项：关闭显卡 DRM、声卡、无线、蓝牙、USB、IPv6 冗余模块以将 `bzImage` 压至 ~3.5 MiB。
- **内核启动参数**：`console=ttyS0,115200n8 mitigations=off quiet`（32 位模拟 CPU 上 `mitigations=off` 可显著减少 Spectre/Meltdown 缓解带来的 JIT 性能损耗）。
- **磁盘对齐约束**：`linux-v2.img` 总字节数必须严格按 **512 B 扇区对齐**（`v86` 要求 `byteLength % 512 === 0`）。
- **关于直启 `bzimage` 的注意事项**：v86 原生 `bzimage` + 独立 `initrd` 配置会将 `initrd` 硬编码载入 64 MiB 地址处，在 `memory_size = 64 MB` 下会越界；本方案通过 MBR + `extlinux` 引导（或使用 `CONFIG_INITRAMFS_SOURCE` 将 initramfs 内嵌至 `bzImage`）可完全规避此坑。

```text
linux-v2.img (单文件 MBR 原始磁盘镜像，512B 扇区对齐，约 13–16 MiB)
├── Partition 1 (ext2, ~4–5 MiB, bootable):
│   ├── boot/extlinux/extlinux.conf  (console=ttyS0,115200n8 mitigations=off quiet)
│   ├── boot/bzImage                 (自编译裁剪 32 位 Linux 6.6 内核，~3.5 MiB)
│   └── boot/initrd.cpio.gz          (~0.8 MiB 微型 initramfs，仅做挂载与 switch_root)
└── Partition 2 (SquashFS, ~9–11 MiB, 锁定 zstd 压缩，避免 xz 在模拟 CPU 上高解压开销):
    └── 裁剪后的 Alpine 3.21 x86 / Buildroot 根文件系统
```

### 4.2 微型 `initrd` 与串口自动登录要点

1. 挂载 `proc`、`sysfs`、`devtmpfs`（`/dev`）。
2. **等待异步 IDE 探测就绪**：`ata_piix` + `sd_mod` 枚举磁盘为异步过程，需短轮询等待 `/dev/sda2` 块设备节点出现（如每 50 ms 检查一次，上限 5 s），切忌直接硬挂载导致冷启动偶发竞态。
3. 以只读方式挂载 `/dev/sda2`（SquashFS）到 `/mnt/ro`。
4. 挂载 `tmpfs`（限制大小如 `size=24M`，留足运行内存）到 `/mnt/rw`，创建 `upper/` 与 `work/`。
5. 挂载 OverlayFS，并将虚拟文件系统交接至新根后执行 `switch_root`：
   ```sh
   mount -t overlay overlay \
     -o lowerdir=/mnt/ro,upperdir=/mnt/rw/upper,workdir=/mnt/rw/work \
     /mnt/root
   mount --move /dev /mnt/root/dev
   mount --move /proc /mnt/root/proc
   mount --move /sys /mnt/root/sys
   exec switch_root /mnt/root /sbin/init
   ```
6. **串口 `ttyS0` 免密登录（前端协议必选项）**：目标 rootfs 的 `/etc/inittab` 必须启用 `ttyS0` 上的 `getty`（如 `ttyS0::respawn:/sbin/getty -L ttyS0 115200 vt100`），且 `root` 保持空密码登录，以确保冷启动输出 `login:` 后能匹配 `vmEngine.ts` 与 `gen-snapshot.mjs` 的 `/login:\s*$/` → `root\n` 协议。

### 4.3 拍快照前的镜像优化要点（压小 `vm.state-v2.bin.zst`）

1. 系统初始化脚本默认执行 `ip link set lo up`（确保 `localhost` / `127.0.0.1` 开箱可用，无需每关 `setup` 补丁）。
2. 配置合理主机名（如 `linuxlab`，替代当前的 `(none)`）与默认 UTF-8 Locale（如 `C.UTF-8`）。
3. 配置默认 `git config --global` 基础项（如 `init.defaultBranch main`）或留给课程 `setup` 初始化。
4. `gen-snapshot.mjs` 登录并预热完基础提示符后，通过**确定性哨兵**执行并等待清缓存完成：
   ```sh
   sync && echo 3 > /proc/sys/vm/drop_caches && printf '__LLB_CLEAN_DONE__\n'
   ```
   确认收到 `__LLB_CLEAN_DONE__` 后再调用 `save_state()`，可将 zstd 快照体积额外压低 20%–35%（同时将 `save_state()` 回传改为分块二进制传输或本地 HTTP `POST` 回写，避免 64 MB 内存快照转全量 Base64 字符串占用过多浏览器堆内存）。

---

## 5. 前端与仓库改造清单

由于现行架构已在 `src/config/vmProfiles.ts` 预留多 Profile 接口，升级需协同改造以下 8 处：

1. **[`src/core/vm/types.ts`](../src/core/vm/types.ts)**
   - 在 `V86Config` 类型定义中补充 `hda`（支持自定义 `loadable` 与 `async` URL 配置），保证 TypeScript 严格模式编译通过。
2. **[`src/config/vmProfiles.ts`](../src/config/vmProfiles.ts)**
   - 将 `VmProfile.cdromPath` 改为可选，新增 `hdaPath?: string` 与 `hdaMode?: 'loadable' | 'async-range'`。
   - 新增 Profile `alpine-modern-v2`（`memoryMB: 64`、`shell: 'bash'`、`hdaPath: 'v86/linux-v2.img'`、`snapshotPath: 'v86/vm.state-v2.bin.zst'`、`capabilities` 补齐 `bash`/`git`/`vim`/`ss`/`strace`/`stat` 等），并将 `DEFAULT_VM_PROFILE_ID` 切换至该 Profile。
3. **[`src/core/vm/vmEngine.ts`](../src/core/vm/vmEngine.ts)**
   - 实现只读内存 `createReadonlyHdaLoadable(bytes)`（或与 `gen-snapshot.mjs` 共用的稀疏状态协议），在**快照恢复与冷启动两个分支均传入 `hda`**（不可省略）。
   - 验证 `restore_state()` 重复重置期间只读 `hda` 与内存快照的稳定性；维持单次快照解码、140 ms / 80 ms UART 稳定窗口与 `runExclusive` 串行队列约束。
4. **[`src/ui/components/cheatSheetDrawer.ts`](../src/ui/components/cheatSheetDrawer.ts) 与 [`src/config/cheatSheet.ts`](../src/config/cheatSheet.ts)**
   - 将速查抽屉副标题改为从 `vmEngine.getProfile()` 动态读取（消除硬编码 `Buildroot 2013 + BusyBox 1.21 + ash`）；同步更新速查表，新增 Git 速查分类并更新工具差异说明。
5. **[`scripts/gen-snapshot.mjs`](../scripts/gen-snapshot.mjs)**
   - 增加 `--hda <path>` 参数（与 `--iso` 互斥），复用与前端一致的 `hda` 磁盘协议（自定义只读 `loadable` 或开启 HTTP `206 Range`），以确定性哨兵执行 `drop_caches` 并产出 `public/v86/vm.state-v2.bin.zst`。
6. **[`scripts/prepare-v86.mjs`](../scripts/prepare-v86.mjs)**
   - 更新静态资源自检清单，适配 `linux-v2.img` 与 `vm.state-v2.bin.zst`。
7. **[`README.md`](../README.md)**
   - 更新 Nginx 静态部署示例中的压缩与缓存规则，将 `location ~* /v86/.*\.(zst|wasm|bin|iso)$` 扩展为包含 `img`，严禁对 `.img` 开启 gzip/brotli。
8. **课程与校验器升级**
   - **[`public/courses/courses_db.json`](../public/courses/courses_db.json) 与模块 5（Git 全部 8 关）**：将 `mode` 从 `reading` 升级为 `hands-on`，编写各关真实仓库 `setup`（初始化本地仓库、分支、冲突场景等）、可执行的 `{{exec}}` 命令块与真实状态 `check` 验收表达式；排障模块中的 `lt-5-strace`、`lt-7-tcpdump` 等亦可评估转为 `hands-on`/`partial`。
   - 原有 **14 关 `partial`** 场景可逐步精简过时的 BusyBox 绕行说明，转为标准 GNU/Linux 写法。
   - **[`scripts/validate-courses.mjs`](../scripts/validate-courses.mjs)**：根据目标 Profile 更新兼容黑名单，放行 `git`、`stat`、`ss`、`strace`、`cat -n`、`find -delete`、`tar -z`、`free -h`、`sort -h` 等已内置工具，仍禁止 `docker`/`kubectl`/`systemctl`。

---

## 6. 验收标准与风险控制

升级落地并提交前，必须满足以下硬指标：

1. **体量达标**：`linux-v2.img` + `vm.state-v2.bin.zst` 合计不超过 **28 MiB**，且单个文件严格 `< 25 MiB`（符合静态托管平台单文件上限）。
2. **启动与切关速度**：快照恢复首屏可交互 `< 1.2 秒`，切关重置 + `setup` 平均 `< 1.5 秒`。
3. **无损重置压测**：在真机中连续执行写入、删除、Git 提交并切关重置 **20 次**，验证 `OverlayFS` 回滚彻底、零文件系统报错、零上一关残留、无额外网络 Range 请求风暴。
4. **全链路自动化校验通过**：
   - `pnpm run typecheck`（0 错误）
   - `pnpm run test`（全部单元测试通过，补齐 `hda` Profile 与新 `vmBridge` 用例）
   - `pnpm run validate:courses`（0 错误、0 警告）
   - `pnpm run build`（生产打包通过）
   - 无头浏览器 + 真实 v86 E2E 全量抽检（覆盖全部升级后的 Git 8 关实操与 Linux 核心关，控制台 0 报错、0 404）。
5. **Git 仓库体积纪律**：镜像调试阶段切勿把多版临时 `.img`/`.zst` 提交进 Git 历史；仅在最终定型并通过全量验收后提交单次正式版本（或若后续频繁迭代镜像，改为 GitHub Releases + `prepare:v86` 下载模式）。
