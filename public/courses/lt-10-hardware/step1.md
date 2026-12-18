> ⚠️ **环境适配说明**：当前精简虚拟机未安装 `lscpu`，但 Linux 内核原生暴露了零依赖的 **`/proc` 伪文件系统**与 `uname`。本步直接从内核源头实操盘点 CPU 架构与指令集特性，并在下方对照生产环境 `lscpu` 与 NUMA 排障要点。

## 凌晨上线现场：同一份镜像在新节点一启动就报 `Illegal instruction` 崩溃？

凌晨 02:30，集群扩容了两台老旧机型节点，刚调度上去的 ClickHouse / MongoDB / AI 推理容器还没吐出一行日志，就直接抛出 **`Illegal instruction (SIGILL)`** 闪退；或者在救援模式、极简容器里，连 `lscpu`、`lsblk`、`dmidecode` 全都没装，如何一眼摸清底层的真实物理硬件？

答案永远藏在 Linux 内核原生暴露的 **`/proc` 与 `/sys` 伪文件系统**里——它们纯驻内存、不占任何磁盘块，每次读取都由内核微秒级实时拼装底层硬件数据结构，是所有上层硬件工具的**唯一真相源（Single Source of Truth）**：

~~~text
[ 物理/虚拟硬件底座：CPU 插槽/核心/指令集 | NUMA 节点 | 内存/Swap | PCIe 网卡/RAID | 块设备磁盘 ]
                                              │  内核驱动实时映射
                    ┌─────────────────────────┴─────────────────────────┐
                    ▼                                                   ▼
       /proc 伪文件系统 (进程与系统核心面板)                 /sys (sysfs 设备拓扑树)
       ├─ /proc/cpuinfo    ──▶ 型号/核数/超线程/flags       ├─ /sys/devices/system/cpu/  (缓存/SMT/频率)
       ├─ /proc/meminfo    ──▶ 物理内存/可回收池/Swap       ├─ /sys/devices/system/node/ (NUMA 拓扑)
       ├─ /proc/partitions ──▶ 内核识别到的块设备与分区     └─ /sys/block/<dev>/queue/rotational (SSD/HDD)
       └─ /proc/mounts     ──▶ VFS 实时挂载表与 rw/ro 状态
                    │                                                   │
                    └─────────────────────────┬─────────────────────────┘
                                              ▼  生产发行版上层聚合工具（只做美观汇总）
                       lscpu / numactl --hardware  |  lsblk / blkid  |  dmidecode / lspci
~~~

## 实操一：确认内核版本与 CPU 指令集架构（`uname -a`）

接手陌生服务器或救援环境的第一动作，先核对内核大版本与指令集架构（分清 `x86_64`、`i686` 32 位还是 `aarch64` ARM64，避免下错二进制包直接报 `Exec format error`）：

```bash
uname -a
```{{exec}}

**预期输出与观察要点**：
- 输出形如 `Linux (none) 2.6.34.14 #... i686 GNU/Linux`（精简镜像未配主机名时显示 `(none)`）：
  - **内核版本（`2.6.34`）**：直接决定支持哪些现代内核能力（如 `MemAvailable` 需 3.14+、eBPF 需 4.x+、cgroup v2 需 5.x+）；
  - **硬件架构（`i686`）**：当前 v86 浏览器模拟器运行在 **32 位 x86 架构**；生产服务器主流为 `x86_64` 或 `aarch64`（AWS Graviton / 鲲鹏等 ARM64）。

## 实操二：深度解读 `/proc/cpuinfo`（核数、虚拟化与指令集 `flags`）

先完整读取 `/proc/cpuinfo`，感受内核暴露的原始硬件明细：

```bash
cat /proc/cpuinfo
```{{exec}}

**预期输出与观察要点**：
- 本单核虚拟机仅有一段 `processor : 0`；而在 64 核生产机上会连续输出 64 段共上千行。

生产多核大机上绝不要肉眼翻屏，直接用 `grep -E` 提炼最核心的 6 个维度：

```bash
grep -E "processor|vendor_id|model name|cpu MHz|cache size|flags" /proc/cpuinfo
```{{exec}}

**预期输出与观察要点**：
- **`processor : 0`**：逻辑 CPU 编号（从 `0` 起计）。本机只有 `0`，即 1 颗逻辑 CPU。
- **`vendor_id` / `model name`**：厂商（`GenuineIntel` / `AuthenticAMD`）与具体型号。
- **`cpu MHz` / `cache size`**：当前运行主频（可辅助排查省电模式降频）与缓存大小。
- **`flags`（排障与选型必查的指令集护照！）**：
  - `lm`（Long Mode）：支持 64 位指令集；
  - `vmx`（Intel VT-x）/ `svm`（AMD-V）：是否开启硬件虚拟化（搭 KVM 或嵌套虚拟化必查）；
  - `aes`（AES-NI）：硬件级 TLS/HTTPS 加解密加速（有无此标志，Nginx/OpenSSL 吞吐差距可达数倍）；
  - `avx` / `avx2` / `avx512f`：向量指令集——ClickHouse、MongoDB 5+、现代 AI 推理框架的硬门槛，老 CPU 缺失即会触发开头提到的 **`Illegal instruction (SIGILL)`** 秒崩！
  - `hypervisor`：只要出现该标志，即可实锤当前节点是一台**虚拟机**而非纯物理裸金属。

### 厘清多路服务器最易混淆的三个 CPU 计数

| 概念 | `/proc/cpuinfo` 判定依据 | 工程意义 |
| --- | --- | --- |
| **物理插槽数（Sockets）** | 去重后的 `physical id` 数量 | 主板上插了几颗物理 CPU（常见双路/四路） |
| **单颗物理核数（Cores）** | `cpu cores` 数值 | 真实物理算力核心数 |
| **超线程判断（SMT）** | 对比 `siblings` 与 `cpu cores` | 若 `siblings == 2 * cpu cores`，说明开启了超线程（HT） |
| **总逻辑 CPU 数** | `grep -c ^processor /proc/cpuinfo` | 操作系统调度器可见的总线程数（压测与 Load 基准） |

> 💡 **GNU/Linux 生产环境对照**：现代发行版直接运行 **`lscpu`**，自动汇总 `/proc/cpuinfo` 与 `/sys/devices/system/cpu/` 并直接给出 **L1/L2/L3 缓存层级**与 **NUMA 拓扑（`NUMA node0 CPU(s): 0-15`, `node1 CPU(s): 16-31`）**：
> ~~~bash
> lscpu
> ~~~
> **SRE 进阶排障（NUMA 跨节点陷阱）**：在双路/四路物理机上，若 MySQL 或 Redis 跑在 Node 0 的 CPU 上却跨总线读写 Node 1 内存，延迟会显著劣化，甚至在系统总内存还剩一半时触发“局部内存耗尽 Swap 抖动”。高性能数据库通常需用 `numactl --hardware` 核查拓扑，并视场景绑核或启用内存交错分配（`numactl --interleave=all`）。

> 🧠 **核心直觉**：哪怕精简容器里没有任何诊断工具，`/proc` 与 `/sys` 永远是直达内核的唯一硬件真相源；新机跑崩查 `uname -a` 与 `flags`，多路大机调优必看 NUMA 拓扑。
