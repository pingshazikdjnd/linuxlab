> ⚠️ **环境适配说明**：当前学习虚拟机采用 Buildroot + BusyBox 1.21.1 + Linux 2.6.34（32 MB 内存）。本机 `free` 仅支持 `-b/-k/-m/-g`（不支持 GNU `free -h`），且 Linux 2.6.34 的 `/proc/meminfo` 尚未引入 3.14+ 的 `MemAvailable` 字段。下方实操完全适配本机，并附带生产环境 GNU/Linux 对照。

## 凌晨告警现场：可用内存只剩 2%，到底是不是内存泄漏？

凌晨 02:30，监控群突然刷屏：**`[P1] prod-api-03 物理空闲内存 free 仅剩 2.1%！`**。新手往往瞬间拉响 P0 警报甚至准备重启节点，但资深 SRE 登录后的第一动作却是看一眼 **Page Cache** 与 **`MemAvailable`**——因为九成情况下，这只是一次虚惊一场。

Linux 内存管理的核心哲学是“**闲置的物理内存等于浪费**”——内核会把空闲物理页积极地用于缓存磁盘文件与元数据，以换取数量级的 I/O 加速。在动手查命令之前，先用三句大白话翻译 Linux 内存账本里最常碰到的三个词：

- **匿名页**（Anon / RSS）＝ 程序自己申请、背后**没有对应磁盘文件**的业务内存（如进程堆、栈与业务对象）；没开 Swap 时内核不敢随便丢弃。
- **页缓存**（Page Cache / `Cached`）＝ 内核拿暂时空闲的内存帮**磁盘热点文件**做高速缓存；业务真要内存时，随时可以瞬间腾出来。
- **内核小对象池**（Slab）＝ 内核自己管目录、文件索引与网络连接用的“**小对象货架**”（可回收的目录项缓存叫 `SReclaimable`，不可回收的驱动/套接字占用叫 `SUnreclaim`）。

拆解内核真实内存账本，盯紧下面这四块核心区域即可：

| 内存区域 | 内核本质 | 内存紧张时能否立即回收 |
| --- | --- | --- |
| **匿名页**（Anon / RSS） | 进程堆、栈、`malloc` 申请的业务数据 | **不能直接丢弃**；无 Swap 时只能靠 OOM Killer 杀进程 |
| **Page Cache**（`Cached`） | 文件系统页缓存（已读/待写的文件内容） | **可快速回收**；干净页直接释放，脏页（`Dirty`）刷盘后释放 |
| **Buffers**（`Buffers`） | 块设备元数据与原始磁盘块缓冲（如 inode/目录项块） | **可快速回收**；与 Page Cache 共同构成可回收缓存池 |
| **Slab 可回收部分**（`SReclaimable`） | 内核 `dentry`（目录项）和 `inode` 缓存对象 | **可按需回收**；大量小文件扫描后常占数 GB |

## 实操一：使用 `free -m` 快速摸底

先在右侧终端查看本机以 MiB 为单位的内存快照：

```bash
free -m
```{{exec}}

示例输出（本机 BusyBox `free -m`）：

~~~text
             total         used         free       shared      buffers
Mem:            29           12           17            0            1
-/+ buffers:                 11           18
Swap:            0            0            0
~~~

**预期输出与观察要点**：
- 输出包含 `Mem:`（以及 `-/+ buffers:` 与 `Swap:`）行，常见列为 `total`、`used`、`free`、`shared`、`buffers`。
- 本虚拟机总内存约 28~31 MiB（部分被内核静态保留），若要看更精确的 KiB 数值，也可运行不带参数的 `free`。
- **关键提醒**：BusyBox `free` 的 `used` 包含了部分内核缓存，**切勿把 `free` 列偏小直接等同于内存泄漏**。

> 💡 **GNU/Linux 生产环境对照**：现代 CentOS/Rocky/Ubuntu（`procps-ng`）请直接使用 `free -h`，它会自动换算为 `Gi`/`Mi`，并单独给出最核心的 **`available`** 列与合并后的 **`buff/cache`** 列。比如下面这台 62 GiB 生产机，`free` 仅剩 `1.3Gi`（约 2.1%），但真正可用的 **`available` 高达 `48Gi`**，完全健康：

~~~text
               total        used        free      shared  buff/cache   available
Mem:            62Gi        12Gi       1.3Gi       512Mi        49Gi        48Gi
Swap:             0B          0B          0B
~~~

## 实操二：深入 `/proc/meminfo` 拆解内核真实账本

`free` 只是把 `/proc/meminfo` 的数据做了二次汇总。线上出现“所有进程 RSS 加起来远小于已用内存”的疑难杂症（如 Slab 暴涨、`tmpfs` 占满、内核页表泄漏）时，必须直接读 `/proc/meminfo`：

```bash
grep -E "MemTotal|MemFree|Buffers|Cached|SwapTotal|SwapFree|Dirty|Slab|SReclaimable|SUnreclaim" /proc/meminfo
```{{exec}}

示例输出（本机 Linux 2.6.34 `/proc/meminfo`）：

~~~text
MemTotal:          29824 kB
MemFree:           17420 kB
Buffers:            1024 kB
Cached:             6144 kB
SwapTotal:             0 kB
SwapFree:              0 kB
Dirty:                 0 kB
Slab:               2840 kB
SReclaimable:       1216 kB
SUnreclaim:         1624 kB
~~~

**预期输出与观察要点**：
- 你会看到约 8~10 行以 `kB` 为单位的实时内核计数器：
  - `MemTotal`：内核可见的可用物理内存总量。
  - `MemFree`：彻底空闲、尚未用于任何用途的物理页。
  - `Buffers` + `Cached` + `SReclaimable`：内核随时可回收的“蓄水池”。
  - `Dirty`：已写入页缓存但尚未落盘的脏数据。若线上 `Dirty` 持续飙高，说明磁盘 I/O 已成瓶颈，可能引发写阻塞。
  - `SUnreclaim`：内核不可回收的 Slab（若持续单调上涨，往往指向内核驱动或网络套接字内存泄漏）。
- **Linux 2.6.34 特别说明**：由于本机内核版本为 2.6.34，结果中**没有** `MemAvailable` 字段（该字段由 Linux 3.14 引入）。此时工程估算公式为：`可用内存 ≈ MemFree + Buffers + Cached + SReclaimable`。

> 💡 **GNU/Linux 生产环境对照**：Linux 3.14+ 的 `/proc/meminfo` 会直接输出 **`MemAvailable`**。它比简单相加更精确——内核会扣除用于紧急分配的低水位线（`low watermark`），且只统计真正容易回收的 Active/Inactive File LRU 页与可回收 Slab，不会把锁定在 `tmpfs` / 共享内存（`Shmem`）中的不可回收页错算成可用空间。

## 综合排障决策图与内核防线

把刚才实操看过的 `free` 与 `/proc/meminfo` 指标串起来，就是一线 SRE 凌晨处理内存告警的标准决策树：

~~~text
[ 告警：监控显示 MemFree 极低 / 业务延迟抖动 / 进程闪退 ]
                           │
                           ▼
            查 free -h 的 available（或估算可回收池）
           ┌───────────────┴───────────────┐
           ▼                               ▼
   available 充裕 (>20%)            available 持续逼近 0 (<5%)
   (虚惊：内核在积极做缓存)                    │
   └── 无需重启、严禁 drop_caches             ▼
                                 查 /proc/meminfo 细项账本
                ┌──────────────────────────┼──────────────────────────┐
                ▼                          ▼                          ▼
     进程 Anon RSS 持续暴涨        Cached 高但 available 低     SUnreclaim 持续单调上涨
     (业务内存泄漏 / 流量突增)      (查 Shmem: /dev/shm 占满)   (内核 Slab / 驱动 / Socket 泄漏)
                │
                ▼
     内核自救防线逐级触发：
     [低水位] kswapd 后台异步回收 ──▶ [min 水位] Direct Reclaim 同步阻塞(%sys 飙升)
                                                    │
                                                    ▼ (彻底无页可回收)
                                         OOM Killer 发送 SIGKILL（查 dmesg 破案）
~~~

当业务进程持续申请内存、可用页逼近内核水位线时，Linux 会依次触发**后台异步回收**（`kswapd`）→ **同步直接回收**（Direct Reclaim，导致 `%sys` 飙升、P99 延迟毛刺）→ **OOM Killer 斩杀**（内核按进程内存占比与 `/proc/<pid>/oom_score_adj`（`-1000` 到 `1000`，`-1000` 为豁免）计算 `oom_score`，向得分最高者发 `SIGKILL` 并在 `dmesg` 留下案发现场）。

> ❌ **线上反模式：定时 `crontab` 执行 `echo 3 > /proc/sys/vm/drop_caches`**
> 许多老旧运维脚本会因为看到 `free` 偏低就定时清缓存。这会把热点文件与索引全部踢出内存，导致随后几分钟数据库与 Web 服务发生**磁盘读放大雪崩**，响应时间瞬间翻倍。除非做存储基准压测或排查特定内核缓存问题，生产环境**严禁定期清缓存**！

<details class="micro-quiz">
<summary>🤔 现场微思考：一台 64 GiB 生产机 <code>free -h</code> 显示 <code>used</code> 仅 14 GiB、<code>buff/cache</code> 高达 48 GiB，但 <code>available</code> 却只剩 2 GiB 且频繁触发 OOM，最可能漏查了 <code>/proc/meminfo</code> 里的哪一项？</summary>

最常见元凶是 **`Shmem`**（共享内存 / `tmpfs`）或 **`SUnreclaim`**（不可回收内核 Slab）。Linux 会把挂载在 `/dev/shm`、`/run` 等 `tmpfs` 内存盘上的文件以及 POSIX/SysV 共享内存统一计入 `Cached`，但它们承载的是进程真实数据，内核**无法直接丢弃回收**，因此不计入 `MemAvailable`。排障时立即核对 `df -h -t tmpfs` 与 `grep -E "Shmem|SUnreclaim" /proc/meminfo` 即可真相大白。

</details>

> 🧠 **核心直觉**：内存告急只看 `MemAvailable` 而非 `MemFree`；一旦发现 `Cached` 很高但 `available` 见底，第一时间追查 `Shmem`（`tmpfs`）与 `SUnreclaim` 不可回收内核账本。
