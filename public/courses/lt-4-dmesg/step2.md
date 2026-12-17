> ⚠️ **环境适配说明**：由于 BusyBox `dmesg` 不支持 `-T`，本步使用 `dmesg | grep -iE` 演示核心故障关键词筛选，并在下方给出完整 GNU/Linux 的 `dmesg -T` / `journalctl -k` 生产用法及时间戳换算技巧。

## 实操：按子系统与异常关键词筛选内核事件

一台运行数月的生产服务器，`dmesg` 里往往塞满上千行启动和设备信息。救火时绝不能肉眼翻屏，必须用扩展正则 `grep -iE`（`-i` 忽略大小写，`-E` 支持 `|` 多关键词或匹配）精准过滤关注的子系统：

```bash
dmesg | grep -iE "memory|eth|ata|cpu|err" | head -n 20
```{{exec}}

**预期输出与观察要点**：
- 命令会抽取出所有涉及内存初始化（`Memory:`）、CPU 识别（`CPU0:`）、磁盘控制器（`ata`）或网卡（`eth`）与错误的内核行。
- 你可以根据故障方向随时替换关键词组合：
  - **进程离奇死亡**：`dmesg | grep -iE "oom|killed process|segfault"`
  - **磁盘与文件系统故障**：`dmesg | grep -iE "i/o error|ext4-fs|xfs|blk_update_request|read-only"`
  - **网络与连接追踪溢出**：`dmesg | grep -iE "link is down|nf_conntrack|syn flooding|drop"`

## 线上最经典的内核“案发现场”：解剖 OOM Killer 日志

如果凌晨业务进程凭空消失且无应用报错，在生产机执行 `dmesg -T | grep -iE "oom|killed process" -A 2 -B 2`，通常能抓到如下铁证：

```text
[Tue Dec 17 03:14:22 2026] Out of memory: Kill process 18422 (java) score 842 or sacrifice child
[Tue Dec 17 03:14:22 2026] Killed process 18422 (java) total-vm:8421040kB, anon-rss:6912400kB, file-rss:12840kB, shmem-rss:0kB
[Tue Dec 17 03:14:22 2026] oom_reaper: reaped process 18422 (java), now anon-rss:0kB, file-rss:0kB, shmem-rss:0kB
```

**逐字段破案要点**：
- **`Kill process 18422 (java) score 842`**：OOM Killer 按内存占比（千分比基准 + `oom_score_adj`）打分选中了 PID 18422；
- **`total-vm` vs `anon-rss`**：`total-vm` 只是虚拟地址空间（参考意义小），真正压垮物理内存的是 **`anon-rss: 6912400kB`（约 6.6 GB 匿名常驻内存）**；
- **`oom-killer` 触发源**：往上看前几行 `invoked oom-killer: gfp_mask=..., order=0`——注意！触发 OOM 的进程（申请最后一根稻草的进程）和最终被杀的进程（内存占得最多的“大胖子”）**经常不是同一个进程**！如果是容器环境，还要检查是不是命中了 **cgroup memory limit**（`Memory cgroup out of memory`），而不是宿主机物理内存耗尽。

## 其他五大高危内核报警指纹

| 关键词特征 | 真实故障根因 | 首选应急方向 |
| --- | --- | --- |
| `segfault at 00000000 ... error 4` | C/C++/JNI 程序空指针解引用或内存越界 | 结合 `coredump` 与 `gdb` / `addr2line` 查崩溃栈 |
| `EXT4-fs error ... Remounting filesystem read-only` | 底层磁盘坏道、RAID 掉盘或存储链路抖动 | 切勿强行重启写盘，先备份关键数据并核查 SMART / 存储阵 |
| `nf_conntrack: table full, dropping packet` | 高并发短连接打满内核连接追踪表 | 临时调大 `net.netfilter.nf_conntrack_max` 或对白名单流量配 `NOTRACK` |
| `BUG: soft lockup - CPU#3 stuck for 22s!` | 某内核线程长时间霸占 CPU 未让出调度器 | 常见于内核 Bug、虚拟化宿主机 CPU 严重超卖（Steal 飙高）或驱动死循环 |
| `TCP: Possible SYN flooding on port 80` | 半连接队列（`somaxconn` / `tcp_max_syn_backlog`）被打满 | 排查是遭遇 SYN Flood 攻击，还是业务 `accept()` 过慢导致队列积压 |

> 💡 **GNU/Linux 生产环境对照**：现代发行版（util-linux >= 2.22）排查内核事件请优先使用以下增强选项：
> ```bash
> dmesg -T | tail -n 30                      # 将开机秒数换算为人类可读的本地日期时间
> dmesg -wT                                  # 像 tail -f 一样实时监听新产生的内核日志
> dmesg -T -l err,crit,alert,emerg           # 仅显示错误及以上级别的高危事件
> journalctl -k --since "2 hours ago"        # 读取持久化内核日志（支持查上次重启前 -b -1 的现场！）
> ```

> ⚠️ **时间戳精度细节**：`dmesg -T` 的本地时间是用「开机时间 + 内核单调时钟」推算的，如果机器发生过休眠（suspend）或大幅 NTP 校时，`-T` 换算出的时间可能有几秒到几分钟偏差；而在不支持 `-T` 的嵌入式或 BusyBox 环境下，可以用 `当前时间戳 - /proc/uptime 第一列 + dmesg 秒数` 手动换算精确案发时刻。
