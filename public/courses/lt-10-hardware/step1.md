> ⚠️ **环境适配说明**：当前精简虚拟机未安装 `util-linux` 中的 `lscpu`，但 Linux 内核原生暴露了最权威的 **`/proc` 伪文件系统**与 `uname`。本步直接从内核源头实操盘点 CPU 架构与指令集特性，并在下方对照完整发行版的 `lscpu` 与 NUMA 排障要点。

## `/proc` 的本质：零依赖、直达内核的“实时硬件面板”

无论是极简容器、救援模式（Initramfs）、嵌入式路由器还是百核裸金属服务器，哪怕 `lscpu`、`lsblk`、`dmidecode` 全都没装，`/proc` 永远都在。

`/proc` 是一个**纯内存伪文件系统（Pseudo-filesystem）**：里面的文件并不占用任何磁盘块（你看到的“大小 0 字节”正是它的标志）。每次你执行 `cat /proc/cpuinfo`，Linux 内核都会在微秒级实时读取硬件数据结构并动态拼装成文本返回——它是所有上层硬件查看工具的**唯一真相源（Single Source of Truth）**。

## 实操一：确认内核版本与 CPU 指令集架构（`uname -a`）

接手陌生机器的第一步，先摸清内核大版本与指令集架构（区分 `x86_64`、`i686` 32 位还是 `aarch64` ARM64，避免下错二进制包直接报 `Exec format error`）：

```bash
uname -a
```{{exec}}

**预期输出与观察要点**：
- 输出形如：`Linux (none) 2.6.34.14 #... i686 GNU/Linux`（精简镜像未配置 hostname 时会显示 `(none)`）。
  - **内核版本（`2.6.34`）**：决定系统支持哪些特性（如 eBPF 需 4.x+、cgroup v2 需 5.x+、`MemAvailable` 需 3.14+）。
  - **硬件架构（`i686`）**：说明当前 v86 浏览器模拟器运行在 **32 位 x86 架构**；生产服务器主流为 `x86_64`（Intel/AMD 64 位）或 `aarch64`（AWS Graviton / 鲲鹏等 ARM64）。

## 实操二：深度解读 `/proc/cpuinfo`（型号、核数与硬件加速标志）

在右侧终端完整读取 `/proc/cpuinfo`，并提取关键摘要字段：

```bash
cat /proc/cpuinfo
```{{exec}}

**预期输出与观察要点**：
- 输出一段完整的键值列表，涵盖处理器编号、厂商、主频、缓存与数十个硬件指令集标志（单核虚拟机仅有一段 `processor : 0`，而在 64 核生产机上会重复输出 64 段）。

在多核大机上若不想被上千行刷屏，用 `grep -E` 提炼最关键的 6 个维度：

```bash
grep -E "processor|vendor_id|model name|cpu MHz|cache size|flags" /proc/cpuinfo
```{{exec}}

**预期输出与观察要点**：
- **`processor : 0`**：逻辑 CPU 编号（从 `0` 开始）。本虚拟机只有 `0`，即 1 颗逻辑 CPU。
- **`vendor_id` / `model name`**：CPU 厂商（`GenuineIntel` / `AuthenticAMD`）与处理器型号。
- **`cpu MHz` / `cache size`**：当前运行主频与末级缓存大小。
- **`flags`（硬件指令集特性标志，排障与调优必查！）**：
  - `lm`（Long Mode）：支持 64 位指令集；
  - `vmx`（Intel VT-x）/ `svm`（AMD-V）：是否开启硬件虚拟化（搭建 KVM 宿主机或嵌套虚拟化必查）；
  - `aes`（AES-NI）：硬件级 TLS/HTTPS 加解密加速（Nginx/OpenSSL 吞吐差距可达数倍）；
  - `avx` / `avx2` / `avx512f`：向量指令集（运行 AI 推理、ClickHouse、MongoDB 5+ 的硬性门槛，缺失会导致程序直接抛出 `Illegal instruction (SIGILL)` 崩溃！）；
  - `hypervisor`：只要出现该标志，说明当前机器是一台**虚拟机**而非纯物理裸金属。

### 厘清三个最易混淆的 CPU 计数概念

在生产多路服务器上，如何从 `/proc/cpuinfo` 精准区分物理插槽、物理核与超线程？
- **物理 CPU 颗数（Sockets）**：看去重后的 `physical id` 个数；
- **每颗物理 CPU 的物理核心数（Cores per Socket）**：看 `cpu cores` 数值；
- **每颗物理 CPU 的逻辑线程数（Siblings）**：看 `siblings` 数值——若 `siblings == 2 * cpu cores`，说明开启了 **超线程（Hyper-Threading / SMT）**；
- **系统总逻辑 CPU 数**：统计 `processor` 行总数（即 `grep -c ^processor /proc/cpuinfo`）。

> 💡 **GNU/Linux 生产环境对照**：现代发行版请直接使用 **`lscpu`**，它自动把 `/proc/cpuinfo` 和 `/sys/devices/system/cpu/` 汇总成一目了然的架构视图，并额外展示 **L1/L2/L3 缓存层级** 与 **NUMA 节点拓扑（`NUMA node0 CPU(s): 0-15`, `node1 CPU(s): 16-31`）**：
> ```bash
> lscpu
> ```
> **SRE 高级性能提示（NUMA 陷阱）**：在双路/四路物理机上，如果 MySQL 或 Redis 进程在 Node 0 的 CPU 上运行、却跨总线访问 Node 1 的内存，延迟会明显上升甚至触发异常 Swap（`zone_reclaim_mode`）。数据库/高频交易服务通常需要用 `numactl --hardware` 检查拓扑并合理绑核或配置内存交错策略（`--interleave=all`）。
