> ⚠️ **环境适配**：当前实验机运行 Buildroot + BusyBox 1.21.1，精简版 `ps` 会忽略 `-ef` / `aux` 等选项，固定输出 `PID USER COMMAND` 三列。实操使用原生 `ps` 与 `/proc`，下方同步给出生产版（`procps-ng`）完整写法对照。

凌晨三点收到告警，监控里挂着十几个 `Z` 状态僵尸进程，值班同事狂敲 `kill -9` 却纹丝不动——因为你试图“杀死”一个早已咽气的进程！要看清这类怪现象，不能只背参数，得先看懂 Linux 内核的 `/proc` 进程表真相。

在 Linux 内核中，每个运行中的程序（以及内核线程）都对应一个 `task_struct` 结构体，串在双向链表结构的**进程表**里。`ps` 并没有什么神秘的专用系统调用，它只是遍历虚拟文件系统 **`/proc`** 下的数字目录（`/proc/<PID>/stat`、`status`、`cmdline`），把那一瞬间的内核内存态拍成一张静态快照。

## 1. 拍一张系统进程全景快照

执行 `ps` 列出当前全部内核线程与用户态进程：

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

- **方括号包裹的名字（如 `[kthreadd]`、`[kswapd0]`）**：属于**内核线程**，运行在内核态且没有独立用户空间内存（`mm_struct` 为 `NULL`），其 `/proc/<PID>/cmdline` 为空。
- **PID 1 与 PID 2**：PID 1 是用户态初始化祖先（生产机多为 `systemd`），负责收养孤儿进程；PID 2（`[kthreadd]`）则是所有内核线程的父进程。
- **`-sh` 前导短横线**：表示这是一个**登录 Shell（Login Shell）**，启动时会加载 `/etc/profile`。

## 2. 精准过滤：零开销“隐藏 `grep` 自身”

线上节点动辄几千个进程，裸跑 `ps` 会瞬间刷屏。但直接写 `ps | grep sh` 会把 `grep sh` 自己也抓出来；给首字母套一层正则字符集 `grep '[s]h'`，无需再拼一条 `| grep -v grep` 就能优雅排除自身：

```bash
ps | grep '[s]h'
```{{exec}}

**预期输出 / 观察要点**：
输出中只会留下 `-sh` 等真正匹配 `sh` 的进程，不会出现 `grep` 自身——因为 `grep` 进程在 `/proc` 里的命令行字面量是 `[s]h`，并不匹配它自己正在查找的正则 `sh`。

## 3. 直击内核真相：手读 `/proc/<PID>/status`

当精简镜像缺少完整列，或线上怀疑木马篡改了 `argv[0]` 伪装进程名时，直读 `/proc/<PID>` 是最硬核的取证手段。用 `$$` 指代当前 Shell 自己的 PID：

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

几个排障高频字段：
- **`State`（进程状态）**：`R`（可运行/运行中）、`S`（可中断睡眠）、`D`（不可中断睡眠，多卡在磁盘或 NFS I/O，**此时连 `kill -9` 都无法立刻生效**）、`T`（已暂停/被调试）、`Z`（僵尸进程，已退出但父进程没调 `wait()` 回收）。
- **`Tgid` 与 `Pid`**：内核里线程与进程共享 `task_struct`，多线程程序的线程组 ID（`Tgid`）就是用户态看到的进程 PID。
- **`TracerPid`**：非 `0` 时说明正有 `gdb` 或 `strace` 通过 `ptrace` 挂载在这个进程上。

## 4. 生产环境标准对照（GNU `procps-ng`）

在 RHEL / Rocky / Ubuntu / Debian 等完整发行版上，`ps` 同时支持 System V（`-ef`）、BSD（`aux`）与自定义列（`-eo`）：

~~~bash
# System V 全格式：查看父子谱系（PPID）与完整启动参数
ps -ef | head -n 15

# BSD 风格：按物理内存降序揪出内存大户
ps aux --sort=-%mem | head -n 10

# 资深运维首选定制列：状态、PID、PPID、CPU/内存占比与完整命令
ps -eo stat,pid,ppid,%cpu,%mem,comm,args --sort=-%cpu | head -n 15

# 树状展示父子关系（排查僵尸进程父节点、容器子进程极好用）
ps -ef --forest
~~~

> ❌ **线上排障高频反模式**
> 1. **对僵尸进程（`Z`）猛敲 `kill -9`**：父进程先死，子进程变**孤儿**被 PID 1 收养，本身无害；子进程先死但父进程不调用 `waitpid()` 回收退出码，才会残留**僵尸**。僵尸已经彻底释放了内存和代码，只剩进程表里一个空壳槽位，必须定位并修复/重启其 **`PPID` 父进程**才能彻底消失。
> 2. **在万级进程容器宿主机裸敲 `ps aux`**：不加过滤和截断会一次性刷出数万行并拖慢终端，线上务必配合 `--sort` + `head`，或直接用 `pgrep -fa <pattern>` 精准检索。

> 🧠 **核心直觉**：`ps` 本质是 `/proc` 进程表的只读翻译器；学会看懂 `State` 与 `PPID`，你就看穿了进程生老病死的全部脉络。
