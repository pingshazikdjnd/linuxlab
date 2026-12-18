> ⚠️ **环境适配说明**：BusyBox 1.21.1 的 `dmesg` 可读取完整内核环形缓冲区，但**不支持 GNU `util-linux` 的 `-T`（可读时间）、`-w`（实时跟踪）和 `-l`（级别过滤）**。本步先通过 `dmesg | head` 与 `dmesg | tail` 掌握内核日志底座，下一步深入关键词筛选与 OOM 破案。

## 凌晨无头悬案：核心服务凭空消失，应用日志却一片空白？

凌晨 03:15，监控提示订单服务的 Java 进程存活探针归零。你翻遍应用日志和 `gc.log`，却连半行 `OutOfMemoryError` 或 `Exception` 都没看到——进程就像人间蒸发了一样。或者更糟，数据库日志突然狂刷 `Read-only file system`，业务全线拒写。

这类连应用层都来不及写遗言的“硬崩溃”，唯一目击者兼裁判就是 **Linux 内核自身**。从 BIOS 移交控制权的第一微秒起，内核通过 `printk()` 把硬件探测、驱动报错、OOM 斩杀、段错误（Segfault）与磁盘坏道实时写入一块驻留在物理内存中的定长队列——**内核环形缓冲区（Kernel Ring Buffer，`__log_buf`）**：

~~~text
[ 内核各子系统事件源 ]
  ├─ 内存管理 (OOM Killer 斩杀 / 页分配失败)
  ├─ 块设备与文件系统 (磁盘坏道 I/O error / EXT4 只读重挂)
  ├─ 网络协议栈 (网卡 Link Down / nf_conntrack 满表 / SYN flood)
  └─ CPU / 调度器 / 驱动 (Segfault / Soft Lockup / PCIe AER)
                           │
                           ▼  printk(优先级 0..7) 实时写入
           ┌───────────────────────────────────────┐
           │   内核内存环形缓冲区 (__log_buf)        │  ◀─ 定长 FIFO：日志风暴会覆盖早期启动记录
           │   纯内存驻留，开机 0.000s 生效，断电即失  │
           └──────────────┬───────────────┬────────┘
                          │               │
      即时排障读取 ◀───────┘               └───────▶ 持久化落盘（防重启丢证）
    dmesg (dev/kmsg)                         /proc/kmsg ──▶ rsyslog / systemd-journald
    (先 tail 查刚刚发生，再 head 查硬件参数)             ──▶ /var/log/kern.log & journal (-b -1)
~~~

吃透环形缓冲区的三个工程特性，才能避免线上取证踩坑：
1. **开机极早期即生效**：早在根文件系统 `/` 挂载、日志守护进程启动之前，内核已把 CPU、内存段与启动参数全数记入 `__log_buf`。
2. **定长循环覆盖（FIFO 丢证风险）**：缓冲区大小由 `CONFIG_LOG_BUF_SHIFT` 或启动参数 `log_buf_len=` 决定（常见 256 KB–16 MB）。一旦遇到磁盘坏道疯狂刷 I/O 错或防火墙大量 `LOG` 规则，**海量新日志会迅速覆盖掉开机硬件识别甚至数小时前的关键报警**。
3. **纯内存驻留，重启即空**：如果机器已经异常重启，`dmesg` 里只能看到本次开机后的记录；查重启前的“案发现场”，必须依靠持久化的 `journalctl -k -b -1` 或 `/var/log/kern.log`（`/var/log/messages`）。

## 实操一：查看开机最早期的硬件与参数自检（`dmesg | head`）

先用 `dmesg | head -n 20` 抓取内核刚引导时的前 20 行自检记录：

```bash
dmesg | head -n 20
```{{exec}}

**预期输出与观察要点**：
- 左侧形如 `[    0.000000]` 的数字是**自内核启动以来的单调秒数（Boot-relative Timestamp）**。
- 重点核查三项启动基线：
  - 内核版本与编译信息（`Linux version 2.6.34 ...`）；
  - BIOS 汇报的物理内存分布图（`BIOS-provided physical RAM map` / `e820`）；
  - 引导启动参数（`Kernel command line:`，排查线上内存限制、隔离核 `isolcpus` 或关闭 Swap/SELinux 参数是否真正生效的权威出处）。

## 实操二：抓取最新写入的内核事件（`dmesg | tail`）

服务刚闪退、网卡刚闪断或新盘刚插上时，第一线索一定在缓冲区末尾。用 `dmesg | tail -n 20` 迅速查看最新动态：

```bash
dmesg | tail -n 20
```{{exec}}

**预期输出与观察要点**：
- 展示引导后期的块设备挂载、网卡/串口初始化及运行期间刚产生的内核消息。
- **SRE 排障顺序**：永远先 `tail` 看“刚刚发生了什么”，确认没有新鲜 OOM/I/O 报错后，再回头 `head` 核对硬件识别与内核启动参数。

> 💡 **内核日志 8 个严重级别（Log Level 0–7）**：每条 `printk` 消息都自带严重等级，从致命到调试依次为 `0 emerg`、`1 alert`、`2 crit`、`3 err`、`4 warn`、`5 notice`、`6 info`、`7 debug`。在完整 GNU/Linux 生产机上，可直接执行 `dmesg -T -l err,crit,alert,emerg` 一键滤掉海量 `info` 噪音，直奔致命错误。

> 🧠 **核心直觉**：应用日志留白不等于系统无事——`dmesg` 是内核的实时黑匣子，排障先 `tail` 捉现行，追查重启前历史靠持久化 `journalctl -k -b -1`。
