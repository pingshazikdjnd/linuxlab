> ⚠️ **环境适配说明**：BusyBox 1.21.1 的 `dmesg` 支持读取完整内核环形缓冲区，但**不支持 GNU `util-linux` 的 `-T`（人类可读时间）、`-w`（持续跟踪）和 `-l`（按级别过滤）选项**。本步先通过 `dmesg | head` 与 `dmesg | tail` 掌握内核日志结构，下一步进行关键词过滤并与生产 GNU 写法对照。

## 应用层日志查不到真相时，请向内核要答案

生产排障常遇到“无头悬案”：Java/Go/Python 服务突然消失，但业务日志里连一行 Exception 都没来得及打印；或者某个目录突然变成只读（`Read-only file system`）。

这类“硬崩溃”的裁判与目击者往往是 **Linux 内核自身**。内核通过 `printk()` 将硬件探测、驱动异常、内存 OOM 斩杀、段错误（Segfault）、文件系统损坏与网络丢包告警，实时写入一块位于物理内存中的定长队列——**内核环形缓冲区（Kernel Ring Buffer，源码中即 `__log_buf`）**，而 `dmesg` 就是读取这块内存的窗口。

### 环形缓冲区（Ring Buffer）的三大核心特性

1. **开机极早期即生效**：在根文件系统 `/` 尚未挂载、`rsyslog`/`journald` 还没启动前，BIOS 交权给内核的第一微秒起，所有启动日志就已经写进 Ring Buffer 了。
2. **定长循环覆盖（FIFO 覆盖风险）**：缓冲区大小由内核编译参数 `CONFIG_LOG_BUF_SHIFT` 或启动参数 `log_buf_len=` 决定（常见 256 KB ~ 16 MB）。一旦发生日志风暴（例如磁盘坏道每秒狂刷几百条 I/O error，或防火墙开启了大量 `LOG` 规则），**新日志会无情覆盖掉最早的开机硬件识别日志**！
3. **纯内存驻留，断电即失**：`dmesg` 读取的是内存缓冲区，主机重启后即清空。因此生产系统都会运行 `rsyslog` 或 `systemd-journald` 监听 `/proc/kmsg`（或 `/dev/kmsg`），将内核日志持久化落盘到 `/var/log/kern.log`、`/var/log/messages` 或 journal 二进制日志中。

## 实操一：查看系统启动最早期的内核自检记录

用 `dmesg | head -n 20` 查看内核刚引导时的前 20 条记录：

```bash
dmesg | head -n 20
```{{exec}}

**预期输出与观察要点**：
- 最左侧形如 `[    0.000000]` 的方括号数字是**自内核启动以来的单调秒数（Boot-relative Timestamp）**。
- 你会看到：
  - 内核版本与编译环境（`Linux version 2.6.34 ...`）；
  - BIOS 汇报的物理内存布局（`BIOS-provided physical RAM map`、`e820` 内存段）；
  - 启动命令行参数（`Kernel command line:`）。

## 实操二：查看最近写入缓冲区的内核事件

线上刚发生服务闪退或外设插拔时，最新线索一定在缓冲区末尾，使用 `dmesg | tail -n 20` 抓取尾部日志：

```bash
dmesg | tail -n 20
```{{exec}}

**预期输出与观察要点**：
- 这里展示引导后期的块设备挂载、网卡/串口初始化以及运行期间最新产生的内核消息。
- **排障习惯**：真实服务器重启后或遇到硬件异常时，先看 `tail` 定位刚刚发生了什么，再看 `head` 确认内核启动参数与硬件识别是否正常。

> 💡 **内核日志的 8 个严重级别（Log Level 0–7）**：每条 `printk` 消息都带有优先级，从高到低为 `0 emerg`（系统崩溃）、`1 alert`、`2 crit`、`3 err`、`4 warn`、`5 notice`、`6 info`、`7 debug`。在完整 GNU/Linux 中，可直接用 `dmesg -l err,crit,alert,emerg` 一键剔除海量 `info` 噪音，直奔致命错误。
