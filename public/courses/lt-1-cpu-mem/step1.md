> ⚠️ **环境适配说明**：当前学习虚拟机采用 Buildroot + BusyBox 1.21.1 + Linux 2.6.34（32 MB 内存）。本机 `free` 仅支持 `-b/-k/-m/-g`（不支持 GNU `free -h`），且 Linux 2.6.34 的 `/proc/meminfo` 尚未引入 3.14+ 的 `MemAvailable` 字段。下方实操完全适配本机，并附带生产环境 GNU/Linux 对照。

## 为什么「可用内存只剩几百 MB」往往是虚惊一场？

线上救火最经典的误判之一，就是新人盯着监控面板里的 `free`（完全未分配的空闲页）只剩 2% 就拉响 P0 警报。事实上，Linux 内存管理的核心哲学是 **“闲置的物理内存等于浪费”**——内核会把空闲物理页积极地用于缓存磁盘数据，以换取数量级的 I/O 加速。

判断机器是否真正面临内存压力，必须拆开三块核心账本：

| 内存区域 | 内核本质 | 内存紧张时能否立即回收 |
| --- | --- | --- |
| **匿名页（Anon / RSS）** | 进程堆、栈、`malloc` 申请的业务数据 | **不能直接丢弃**；无 Swap 时只能靠 OOM Killer 杀进程 |
| **Page Cache（`Cached`）** | 文件系统页缓存（已读/待写的文件内容） | **可快速回收**；干净页直接释放，脏页（`Dirty`）刷盘后释放 |
| **Buffers（`Buffers`）** | 块设备元数据与原始磁盘块缓冲（如 inode/目录项块） | **可快速回收**；与 Page Cache 共同构成可回收缓存池 |
| **Slab 可回收部分（`SReclaimable`）** | 内核 `dentry`（目录项）和 `inode` 缓存对象 | **可按需回收**；大量小文件扫描后常占数 GB |

## 实操一：使用 `free -m` 快速摸底

先在右侧终端查看本机以 MiB 为单位的内存快照：

```bash
free -m
```{{exec}}

**预期输出与观察要点**：
- 输出包含 `Mem:`（与可能存在的 `Swap:`）行，常见列为 `total`、`used`、`free`、`shared`、`buffers`。
- 本虚拟机总内存约 28~31 MiB（部分被内核静态保留），若要看更精确的 KiB 数值，也可运行不带参数的 `free`。
- **关键提醒**：BusyBox `free` 的 `used` 包含了部分内核缓存，**切勿把 `free` 列偏小直接等同于内存泄漏**。

> 💡 **GNU/Linux 生产环境对照**：现代 CentOS/Rocky/Ubuntu（`procps-ng`）请直接使用 `free -h`，它会自动换算为 `Gi`/`Mi`，并单独给出最核心的 **`available`** 列与合并后的 **`buff/cache`** 列。排障时盯紧 `available` 占 `total` 的比例，而不是 `free`。

## 实操二：深入 `/proc/meminfo` 拆解内核真实账本

`free` 只是把 `/proc/meminfo` 的数据做了二次汇总。线上出现“所有进程 RSS 加起来远小于已用内存”的疑难杂症（如 Slab 暴涨、tmpfs 占满、内核页表泄漏）时，必须直接读 `/proc/meminfo`：

```bash
grep -E "MemTotal|MemFree|Buffers|Cached|SwapTotal|SwapFree|Dirty|Slab|SReclaimable|SUnreclaim" /proc/meminfo
```{{exec}}

**预期输出与观察要点**：
- 你会看到约 8~10 行以 `kB` 为单位的实时内核计数器：
  - `MemTotal`：内核可见的可用物理内存总量。
  - `MemFree`：彻底空闲、尚未用于任何用途的物理页。
  - `Buffers` + `Cached` + `SReclaimable`：内核随时可回收的“蓄水池”。
  - `Dirty`：已写入页缓存但尚未落盘的脏数据。若线上 `Dirty` 持续飙高，说明磁盘 I/O 已成瓶颈，可能引发写阻塞。
  - `SUnreclaim`：内核不可回收的 Slab（若持续单调上涨，往往指向内核驱动或网络套接字内存泄漏）。
- **Linux 2.6.34 特别说明**：由于本机内核版本为 2.6.34，结果中**没有** `MemAvailable` 字段（该字段由 Linux 3.14 引入）。此时工程估算公式为：`可用内存 ≈ MemFree + Buffers + Cached + SReclaimable`。

> 💡 **GNU/Linux 生产环境对照**：Linux 3.14+ 的 `/proc/meminfo` 会直接输出 **`MemAvailable`**。它比简单相加更精确——内核会扣除用于紧急分配的低水位线（`low watermark`），且只统计真正容易回收的 Active/Inactive File LRU 页与可回收 Slab，不会把锁定在 `tmpfs` / 共享内存（`Shmem`）中的不可回收页错算成可用空间。

## 内核防线：Page Cache 回收与 OOM Killer 机制

当业务进程持续申请内存、可用页逼近内核水位线时，Linux 会按以下链路自救：

1. **后台异步回收（`kswapd`）**：当空闲页跌破 `low` 水位，`kswapd` 内核线程被唤醒，静默回收干净的 Page Cache 和 `SReclaimable`，并将脏页回写磁盘。
2. **直接内存回收（Direct Reclaim）**：若分配速率超过 `kswapd` 回收速度、跌破 `min` 水位，业务进程自身在 `malloc`/缺页异常时会被**同步阻塞**去帮内核回收页面——此时线上表现为 **CPU 的 `%sys` 飙升、接口 P99 延迟毛刺**。
3. **触发 OOM Killer**：彻底无页可回收且无 Swap 可换出时，内核调用 `out_of_memory()`，依据每个进程的 `oom_score`（受内存占比和 `/proc/<pid>/oom_score_adj` 权重控制，范围 `-1000` 到 `1000`，`-1000` 为豁免）选出“得分最高”的进程发送不可捕获的 `SIGKILL`，并在内核日志（`dmesg`）留下案发现场。

> ❌ **线上反模式：定时 `crontab` 执行 `echo 3 > /proc/sys/vm/drop_caches`**
> 许多老旧运维脚本会因为看到 `free` 偏低就定时清缓存。这会把热点文件与索引全部踢出内存，导致随后几分钟数据库与 Web 服务发生**磁盘读放大雪崩**，响应时间瞬间翻倍。除非做存储基准压测或排查特定内核缓存问题，生产环境**严禁定期清缓存**！

> ✅ **SRE 排查速查**：在现代生产环境，如果发现 `Cached` 很高但 `MemAvailable` 很低，优先检查 `Shmem`（`tmpfs` `/dev/shm` 或大段 POSIX 共享内存会被计入 `Cached`，但**不可回收**！）和 `SUnreclaim`。
