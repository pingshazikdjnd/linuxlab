> ⚠️ **环境适配说明**：本虚拟机未安装 GNU `nproc`，请改用 `grep -c ^processor /proc/cpuinfo` 获取逻辑核数；BusyBox `top` 默认刷新间隔为 5 秒且交互快捷键较精简，实操中推荐使用 `top -b -n 1` 获取非阻塞快照。

## 告警现场：Load Average 飙到 48，CPU 使用率却只有 12%？

早高峰刚过，值班电话响起：**`[P0] order-db-01 1 分钟 Load Average 冲到 48.6，订单接口大面积超时！`**。但打开监控一看，CPU 总使用率只有 `12%`。很多人第一反应是“监控坏了”或“赶紧扩容 CPU 核数”——这正是因为误把 **Load Average 等同于 CPU 使用率**。

在 Linux 内核调度器中，Load Average 统计的是单位时间内处于以下**两种状态**的进程/线程总数（按指数衰减移动平均计算）：
1. **`R`（TASK_RUNNING）**：正在 CPU 上执行，或在运行队列（Run Queue）中排队等 CPU 时间片的任务。
2. **`D`（TASK_UNINTERRUPTIBLE）**：不可中断睡眠状态——最常见的是**正在等待慢速磁盘 I/O 或故障 NFS 网络存储返回**。

拿到高负载告警时，按以下决策树 60 秒即可完成精准分流：

~~~text
[ 告警：uptime 显示 Load Average / 逻辑核心数 > 1.0 ]
                           │
                           ▼
        执行 top -b -n 1 拆解 CPU 时间片占比与进程 STAT
     ┌─────────────────────┼─────────────────────┬────────────────────┐
     ▼                     ▼                     ▼                    ▼
 %us (用户态) 飙高     %sys / %sirq 飙高     %wa (io) 飙高 +      宿主机整体空闲
 (CPU 算力瓶颈)       (内核态 / 中断瓶颈)    大量 STAT = D 进程    但容器内延迟飙升
     │                     │                     │                    │
     ▼                     ▼                     ▼                    ▼
 死循环 / Full GC /    锁竞争 / 频繁切换 /    磁盘 IOPS 打满 /     cgroups CFS 配额
 正则回溯 / 加解密     网卡小包软中断风暴      NFS 挂死 / 慢盘       被限流 (throttled)
     │                     │                     │                    │
     ▼                     ▼                     ▼                    ▼
 按 H 切线程视图       查 /proc/interrupts    查 iostat -xz 1 /    查 cpu.stat 中的
 配合 perf/jstack      与 vmstat cs 上下文    dmesg 磁盘报错       nr_throttled 计数
~~~

## 实操一：读取负载趋势与 CPU 逻辑核心数

脱离核心数谈 Load Average 毫无意义：单核机器 Load = `2.0` 已经超载一倍，而 64 核服务器 Load = `2.0` 几乎处于空转。先查看当前系统的 Load Average 与逻辑核数：

```bash
uptime
grep -c ^processor /proc/cpuinfo
```{{exec}}

**预期输出与观察要点**：
- `uptime` 输出类似：`15:12:03 up 5 min,  load average: 0.00, 0.01, 0.00`。
  - 重点看三个数字的**趋势方向**：若 `1min > 5min > 15min`，说明负载正在急剧恶化；若 `1min < 15min`，说明高峰正在回落。
- `grep -c ^processor /proc/cpuinfo` 输出 `1`，表示当前浏览器内 v86 虚拟机分配了 **1 颗逻辑 CPU**。
- **经验阈值（按核数归一化）**：
  - `Load / 核心数 < 0.7`：健康裕量充足。
  - `Load / 核心数 ≈ 1.0`：已无余量，请求开始排队，需立刻关注趋势。
  - `Load / 核心数 > 2.0`：严重过载，用户侧通常已感知明显超时。

> 💡 **GNU/Linux 生产环境对照**：标准发行版可直接运行 `nproc` 输出当前可用逻辑核数（且会尊重 `taskset` / cgroups CPU 亲和性限制），或运行 `lscpu` 查看物理槽位、物理核与超线程详情。

## 实操二：用 `top` 揪出消耗资源的元凶进程

定位到高负载后，下一步必须用 `top` 拆解 CPU 时间片去向（`%us`、`%sys`、`%wa`、`%idle`）并锁定具体的高消耗进程。在脚本排障或快速采样时，推荐使用批处理模式 `-b -n 1` 打印一帧快照并立刻返回命令行：

```bash
top -b -n 1 | head -n 15
```{{exec}}

**预期输出与观察要点**：
- **第 1 行（`Mem:`）**：显示 `used`、`free`、`shrd`、`buff`、`cached` 概览。
- **第 2 行（`CPU:`）**：拆解 CPU 时间分布：
  - `usr`：业务程序代码消耗；
  - `sys`：系统调用与内核态开销（飙高常见于频繁上下文切换、锁竞争、Direct Reclaim）；
  - `nic`：被 `nice` 调低优先级的进程；
  - `idle`：完全空闲比例；
  - `io`（GNU `top` 中叫 `wa`）：CPU 空等磁盘 I/O 的比例；
  - `irq` / `sirq`（硬中断 / 软中断）：高并发网络发包或小包攻击时 `sirq` 会暴涨。
- **第 3 行（`Load average:`）**：与 `uptime` 一致，并附带当前进程总数。
- **进程列表**：包含 `PID`、`PPID`、`USER`、`STAT`、`VSZ`、`%VSZ`、`%CPU`、`COMMAND`。若 `STAT` 列出现大量 `D` 状态进程，立刻转向排查磁盘与存储！

> 💡 **交互式 `top` 与 GNU 生产快捷键**：你也可以直接输入 `top` 进入动态刷新界面（**观察完毕务必按 `q` 退出**，否则终端会一直停留在界面内）。在生产环境 GNU `top` 中，四个救火必背快捷键：
> - 按 `1`：展开所有逻辑 CPU 核心，排查**单核打满（如单线程瓶颈或网卡中断全绑在 CPU0）**；
> - 按 `P`：按 `%CPU` 降序；按 `M`：按 `%MEM` 降序；
> - 按 `H`：切换到**线程视图**，揪出 Java/Go/C++ 进程里吃满单核的具体线程 TID（配合 `jstack` / `perf` 定位代码行）。

> ⚠️ **容器化排障陷阱**：在 Docker / Kubernetes 容器内直接执行 `uptime` 或读取 `/proc/cpuinfo`，看到的往往是**宿主机**的整体 Load 和总核数！若容器设置了 `limits.cpu: 2`，即使宿主机 64 核负载很低，容器自身也可能因 CPU CFS 配额耗尽（`nr_throttled` 飙升）而严重卡顿。

<details class="micro-quiz">
<summary>🤔 现场微思考：一台 8 核服务器的 Load Average 飙到 36，但 <code>top</code> 显示 <code>%us</code> 仅 8%、<code>%wa</code> 高达 75%，且有 30 多个进程处于 <code>D</code> 状态。此时紧急把云服务器升配到 16 核能救活业务吗？</summary>

**完全无效，甚至会耽误黄金止血时间！** `%wa` 飙高叠加大量 `D`（不可中断睡眠）进程，说明瓶颈卡在**底层磁盘 I/O 队列或故障 NFS 挂载点**，CPU 算力其实大量空转。此时应立刻用 `iostat -xz 1` 查看磁盘 `%util` 与 `await`，检查是否出现磁盘坏道、突发日志刷盘或远端存储僵死，而不是盲目加核。

</details>

> 🧠 **核心直觉**：Load Average 衡量的不是 CPU 忙碌度，而是 `R + D` 排队总深度——先用逻辑核数归一化看严重程度，再看 `%us` 还是 `%wa` 定生死。
