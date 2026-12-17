> ⚠️ **本机兼容提示（适配实操）**：当前实验虚拟机为 Buildroot + BusyBox 1.21.1，精简版 `ps` 会忽略 `-ef`、`aux` 等 GNU/BSD 选项，仅固定输出 `PID USER COMMAND` 三列。实操部分请使用本机原生 `ps` 与 `/proc` 文件系统，下方同时提供完整发行版（procps-ng）的标准 `ps -ef` / `ps aux` 对照。

在 Linux 内核中，每一个正在运行的程序（以及内核线程）都对应一个 `task_struct` 结构体，串联在双向链表结构的**进程表（Process Table）**中。`ps`（Process Status）本身并不向内核发起专用的“查询进程系统调用”，而是通过虚拟文件系统 **`/proc`** 扫描所有以数字命名的目录（`/proc/<PID>/stat`、`/proc/<PID>/status`、`/proc/<PID>/cmdline`），把那一瞬间的内核内存态拍成一张静态快照。

## 1. 查看系统进程全景快照

执行 `ps` 列出当前系统中的所有内核线程与用户态进程：

```bash
ps
```{{exec}}

**预期输出 / 观察要点**：

~~~text
PID   USER     COMMAND
    1 root     [swapper]
    2 root     [kthreadd]
    3 root     [ksoftirqd/0]
...
   15 root     {linuxrc} init
   20 root     -sh
   24 root     ps
~~~

- **方括号包裹的进程名（如 `[kthreadd]`、`[kswapd0]`）**：代表**内核线程（Kernel Thread）**，它们运行在内核态且没有独立用户空间内存（`mm_struct` 为 `NULL`），`/proc/<PID>/cmdline` 为空。
- **PID 1 与 PID 2**：PID 1 是用户态初始化祖先进程（生产发行版上通常是 `/sbin/init` 或 `/usr/lib/systemd/systemd`），负责收养孤儿进程；PID 2（`[kthreadd]`）则是所有内核线程的父进程。
- **`-sh` 前导短横线**：表示当前 Shell 是一个**登录 Shell（Login Shell）**，启动时会读取 `/etc/profile`。

## 2. 精准过滤与“隐藏 grep 自身”技巧

在有数千个进程的线上节点上直接运行 `ps` 会瞬间刷屏，必须通过管道过滤目标进程。注意普通 `ps | grep sh` 会把 `grep sh` 进程本身也匹配出来；使用字符集技巧 `grep '[s]h'` 可在零额外进程开销下排除自身：

```bash
ps | grep '[s]h'
```{{exec}}

**预期输出 / 观察要点**：
输出中只会出现 `-sh`、`- /bin/sh` 等真正包含 `sh` 的进程，而不会出现 `grep [s]h` 这一行——因为 `grep` 自身的命令行是字面量 `[s]h`，并不匹配正则 `[s]h` 所代表的字符 `sh`。

## 3. 深入内核真相：直接读取 `/proc/<PID>`

当 BusyBox `ps` 缺少 `PPID`、`State`、`VmRSS` 等列，或线上遭遇进程名被恶意篡改（`argv[0]` 伪装）时，直接读取 `/proc/<PID>` 才是最高可靠性的取证方式。这里用 `$$` 代表当前 Shell 自己的 PID：

```bash
cat /proc/$$/status | head -n 12
```{{exec}}

**预期输出 / 观察要点**：

~~~text
Name:	sh
State:	S (sleeping)
Tgid:	20
Pid:	20
PPid:	15
TracerPid:	0
Uid:	0	0	0	0
Gid:	0	0	0	0
~~~

关键字段解码：
- **`State`（进程状态）**：`R`（可运行/正在运行）、`S`（可中断睡眠，等待事件）、`D`（不可中断睡眠，多为等待磁盘/NFS I/O，**此时连 `kill -9` 也无法立即杀死**）、`T`（已停止/被调试）、`Z`（僵尸进程，已退出但父进程未调用 `wait()` 回收其 `task_struct`）。
- **`Tgid` 与 `Pid`**：在 Linux 内核视角中，线程与进程共享 `task_struct`；多线程程序的线程组 ID（`Tgid`）就是用户态看到的进程 PID。
- **`TracerPid`**：若不为 `0`，表示有调试器（如 `gdb` / `strace`）正通过 `ptrace` 挂载在这个进程上。

## 4. 生产环境标准对照（GNU procps-ng）

在 CentOS / RHEL / Ubuntu / Debian 等完整发行版上，`ps` 支持 System V 风格（`-ef`）与 BSD 风格（`aux`）以及自定义列格式（`-eo`）：

~~~bash
# System V 全格式：查看父子关系（PPID）与完整启动参数
ps -ef | head -n 15

# BSD 风格：查看 CPU / 内存占比与 STAT 详细状态码
ps aux --sort=-%mem | head -n 10

# 运维最推荐的精准定制输出：列出状态、PID、PPID、CPU/内存占比与命令行
ps -eo stat,pid,ppid,%cpu,%mem,comm,args --sort=-%cpu | head -n 15

# 以树状结构查看进程父子谱系（排查孤儿进程、容器内子进程）
ps -ef --forest
~~~

> ❌ **高危反模式（线上排障常见误区）**
> 1. **把“孤儿进程”和“僵尸进程”混为一谈**：父进程先死，子进程变**孤儿（Orphan）**并被 PID 1 收养，本身无害；子进程先死但父进程不调用 `waitpid()` 回收退出状态，子进程才会成为**僵尸（Zombie / `Z`）**。对僵尸进程执行 `kill -9` 毫无意义——它已经死了，必须修复或重启其 **PPID 父进程** 才能回收 PID 槽位。
> 2. **在海量进程节点盲跑 `ps aux` 而不截断**：上万进程的高并发容器宿主机上，无过滤输出可能拖慢 SSH 终端甚至引发监控脚本超时，务必搭配 `head`、`--sort` 或在完整发行版上使用 `pgrep -fa <pattern>`。
