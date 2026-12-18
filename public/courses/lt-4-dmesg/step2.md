> ⚠️ **环境适配说明**：BusyBox `dmesg` 不支持 `-T`，本步用 `dmesg | grep -iE` 实操多关键词故障筛选，随后逐字段解剖生产最经典的 OOM Killer 与硬件 I/O 报错案发现场。

## 破案黄金 3 分钟：海量内核日志怎么一眼揪出元凶？

运行了数百天的生产节点，`dmesg` 里往往堆着数千行启动与热插拔流水。救火时绝不能靠肉眼滚屏，按下面这张内核报警破案决策树，用 `grep -iE` 一步命中核心指纹：

~~~text
[ 线上突发硬崩溃：服务无日志消失 / 写入报 Read-only / 连接丢包 / 节点卡顿 ]
                                    │
                                    ▼  生产首条命令：dmesg -T -l err,crit,alert,emerg
           ┌────────────────────────┼────────────────────────┬────────────────────────┐
           ▼                        ▼                        ▼                        ▼
   oom / killed process     i/o error / ext4-fs      nf_conntrack / syn       segfault / soft lockup
   (OOM Killer 斩杀)        (磁盘/存储链路故障)        (网络队列/追踪表溢出)      (内存越界/核被霸占)
           │                        │                        │                        │
           ▼                        ▼                        ▼                        ▼
  1. 区分触发者 vs 被杀者    1. 查 /proc/mounts 是否   1. 查 conntrack 上限     1. Segfault 查 coredump
  2. 看 anon-rss 实锤体量       已被降级为 ro         2. 查半连接队列          2. Soft lockup 查宿主机
  3. 查是否命中 cgroup 限额  2. 严禁盲目强重启写盘       somaxconn 积压            CPU Steal 或驱动 Bug
~~~

## 实操：用扩展正则按子系统筛选内核线索

使用 `grep -iE`（`-i` 忽略大小写，`-E` 支持 `|` 多关键词或匹配）一次性提取内存、CPU、磁盘、网卡及错误事件：

```bash
dmesg | grep -iE "memory|eth|ata|cpu|err" | head -n 20
```{{exec}}

**预期输出与观察要点**：
- 输出仅保留涉及内存初始化（`Memory:`）、CPU 识别（`CPU0:`）、磁盘控制器（`ata`）、网卡（`eth`）或错误关键词的内核行，信息信噪比瞬间拉满。
- 真实救火时直接套用以下三组高频组合拳：
  - **进程离奇死亡**：`dmesg | grep -iE "oom|killed process|segfault"`
  - **磁盘与文件系统故障**：`dmesg | grep -iE "i/o error|ext4-fs|xfs|blk_update_request|read-only"`
  - **网络与连接追踪溢出**：`dmesg | grep -iE "link is down|nf_conntrack|syn flooding|drop"`

## 解剖一线最经典的内核案发现场：OOM Killer 日志

凌晨 Java 服务无日志闪退，在生产机敲下 `dmesg -T | grep -iE "oom|killed process" -A 2 -B 2`，通常就能抓到如下铁证：

~~~text
[Tue Dec 17 03:14:22 2026] worker-agent invoked oom-killer: gfp_mask=0x100cca(GFP_HIGHUSER_MOVABLE), order=0
[Tue Dec 17 03:14:22 2026] Out of memory: Kill process 18422 (java) score 842 or sacrifice child
[Tue Dec 17 03:14:22 2026] Killed process 18422 (java) total-vm:8421040kB, anon-rss:6912400kB, file-rss:12840kB, shmem-rss:0kB
[Tue Dec 17 03:14:22 2026] oom_reaper: reaped process 18422 (java), now anon-rss:0kB, file-rss:0kB, shmem-rss:0kB
~~~

**SRE 逐行破案四要点**：
1. **分清“导火索”与“替罪羊”**：第一行 `worker-agent invoked oom-killer` 只是申请最后一页内存压垮骆驼的导火索；真正吃掉物理内存并被按得分斩杀的是第二行的 `18422 (java)`——两者经常**不是同一个进程**！
2. **`score 842` 的来源**：OOM Killer 按进程占用物理内存千分比加上 `/proc/<pid>/oom_score_adj`（`-1000` 可豁免）算出总分，对最高分直接发 `SIGKILL`（不可捕获，因此应用来不及打任何日志）。
3. **盯紧 `anon-rss` 而非 `total-vm`**：`total-vm` 只是虚拟地址空间预留，真正耗尽物理内存的是 `anon-rss: 6912400kB`（约 6.6 GiB 匿名常驻内存）。
4. **容器环境必查 cgroup 限额**：若日志前缀出现 `Memory cgroup out of memory`，说明宿主机内存其实还充裕，只是该容器触发了自身的 `memory.limit_in_bytes` 上限。

## 其他五大高危内核报警指纹速查

| 关键词特征 | 真实故障根因 | 首选应急动作 |
| --- | --- | --- |
| `segfault at 00000000 ... error 4` | C/C++/JNI 程序空指针解引用或内存越界 | 结合 `coredump` 与 `gdb` / `addr2line` 还原崩溃调用栈 |
| `EXT4-fs error ... Remounting filesystem read-only` | 底层磁盘坏道、RAID 掉盘或存储链路抖动 | 切勿强行重启或在线写盘，先摘流备份并核查 SMART / 存储阵 |
| `nf_conntrack: table full, dropping packet` | 高并发短连接打满内核连接追踪表 | 调大 `net.netfilter.nf_conntrack_max` 或对白名单业务配 `NOTRACK` |
| `BUG: soft lockup - CPU#3 stuck for 22s!` | 某内核线程长时间霸占 CPU 未让出调度器 | 排查宿主机 CPU 超卖（`%st` 飙高）、内核 Bug 或驱动死循环 |
| `TCP: Possible SYN flooding on port 80` | 半连接队列（`tcp_max_syn_backlog` / `somaxconn`）被打满 | 区分是 SYN Flood 攻击，还是业务 `accept()` 阻塞引发队列积压 |

> 💡 **GNU/Linux 生产环境对照**：现代发行版（util-linux >= 2.22）优先使用以下高信噪比命令：
> ~~~bash
> dmesg -T | tail -n 30                # 自动把启动秒数换算为可读本地时间
> dmesg -wT                            # 类似 tail -f 实时追踪最新内核事件
> dmesg -T -l err,crit,alert,emerg     # 仅保留错误及以上级别的高危报警
> journalctl -k --since "2 hours ago"  # 查持久化内核日志（配合 -b -1 可回溯上次重启前现场！）
> ~~~

> ⚠️ **时间戳偏差提醒**：`dmesg -T` 的日期是按「开机时间 + 单调时钟」推算的，若主机发生过休眠或大幅 NTP 校时，可能存在数秒至数分钟漂移；在无 `-T` 的精简/嵌入式环境中，可用「当前 Unix 秒数 − `/proc/uptime` 第一列 + `dmesg` 秒数」手动换算案发时刻。

<details class="micro-quiz">
<summary>🤔 现场微思考：生产机突然告警核心 Java 服务重启，查 <code>dmesg -T</code> 看到 <code>cron invoked oom-killer</code>，紧接着下一行是 <code>Killed process 29104 (java) anon-rss:14820000kB</code>。这是 <code>cron</code> 内存泄漏导致的吗？</summary>

不是。`cron` 只是在系统可用物理内存彻底见底的那一毫秒，碰巧申请了一页内存从而触发了内核内存分配失败（压垮骆驼的最后一根稻草）。内核唤醒 OOM Killer 全局打分后，选中了实际占据约 14.1 GiB 匿名常驻内存的 `java` 进程执行 `SIGKILL` 斩杀。排障必须追查 `java` 的堆/堆外内存膨胀或宿主机内存超配，而不是去怪 `cron`。

</details>

> 🧠 **核心直觉**：读懂 `dmesg` 破案只需盯紧三类致命指纹——OOM 看 `anon-rss` 与 cgroup、存储看 `I/O error` 与 `ro` 降级、网络看 `nf_conntrack` 与队列溢出。
