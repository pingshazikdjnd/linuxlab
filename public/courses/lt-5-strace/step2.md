> 📖 **阅读与对照模式**：本步聚焦线上高频的「进程假死/无响应」附着排查技术、深入解释 `ptrace` 在高并发生产环境中的性能灾难风险，并给出零开销或低开销的现代 SRE 替代方案。

## 附着排查卡死进程：`strace -p <PID>`

当一个后台守护进程（Daemon）既没崩溃退出、CPU 占用几乎为 `0%`，却完全不再响应请求时，运维最想知道的只有一个问题：**“它此刻到底卡在哪一行系统调用上了？”**

使用 `-p` 可以直接动态附着（Attach）到正在运行的进程上（按 `Ctrl+C` 安全脱离，不会杀死目标进程）：

```bash
# 附着目标进程及其所有子线程(-f)，解码 FD 路径与网络四元组(-yy)，显示耗时(-T)并保存日志
strace -f -yy -tt -T -s 256 -p <PID> -o /tmp/hang_trace.log

# 生产安全写法：配合 timeout 自动限时 3 秒采集后立刻脱离，防止忘记 Ctrl+C
timeout 3 strace -f -yy -tt -T -p <PID> -o /tmp/hang_3s.log
```

### 四种典型「进程假死」的 `strace` 指纹

1. **锁死锁 / 信号量永久阻塞**：
   ```text
   [pid 14201] futex(0x7f8a1c002140, FUTEX_WAIT_PRIVATE, 2, NULL <unfinished ...>
   ```
   最后一个参数为 `NULL` 表示**无限期等待（无超时）**，说明两个线程大概率发生了互斥锁循环依赖死锁。
2. **下游接口/数据库无超时卡死**：
   ```text
   [pid 14205] recvfrom(12<TCP:[10.0.0.8:53122->10.0.0.20:3306]>,  <unfinished ...>
   ```
   进程在等待 MySQL（`3306`）回包，但代码忘记配置 `read_timeout`，如果中间防火墙静默断开连接，该工作线程将**永久僵尸挂起**直到打满整个连接池！
3. **DNS 解析黑洞（经典 5 秒超时）**：
   ```text
   sendto(9<UDP:[10.0.0.8:41902->10.0.0.53:53]>, ... "api.internal" ...) = 42
   poll([{fd=9, events=POLLIN}], 1, 5000) = 0 (Timeout)
   ```
   一目了然：主 DNS 服务器无响应，每次请求白白卡满 `resolv.conf` 默认的 5 秒超时。
4. **刷屏死循环（CPU 100% 但业务无进展）**：
   屏幕以每秒上万行疯狂刷出相同的 `read(4, "", 4096) = 0`（忘记处理 EOF）或 `accept(...) = -1 EMFILE (Too many open files)`（FD 达到 `ulimit -n` 上限后不断重试 `accept` 导致空转吃满单核）。

## 生产红线：为什么禁止对高 QPS 核心进程随意挂 `strace`？

> ❌ **高危警告：`strace` 绝对不是“无害观测工具”！**
> `ptrace` 机制要求内核在目标进程**每一次系统调用进入和退出时都强行暂停（Context Switch + 信号传递）两次**。
> - 对每秒执行数万次 `epoll_wait` / `read` / `write` 的 **Redis、Nginx、MySQL、核心交易网关** 挂载 `strace`，会导致其吞吐暴跌 **10 倍甚至 100 倍**，接口延迟从 1 ms 暴涨到几十毫秒，直接引发上游雪崩！
> - **致命意外**：如果在 `strace` 附着期间有人对 `strace` 执行了 `kill -9`，在较老内核上甚至可能把被跟踪的业务进程永久留在 `T (STOPPED)` 暂停状态！

## 现代 SRE 的低开销 / 零开销替代武器库

在真实高并发生产机上，遵循**「先无侵入探测，再低开销采样，最后才万不得已短时 `strace`」**的分级策略：

| 诊断层次 | 推荐工具 / 命令 | 对业务性能影响 | 适用场景 |
| --- | --- | --- | --- |
| **L0 零开销内核瞬态快照** | `cat /proc/<PID>/wchan` 和 `cat /proc/<PID>/stack` | **几乎为 0** | 瞬间看清卡死进程当前阻塞在哪个内核函数（如 `futex_wait_queue`、`nfs_wait_bit`、`ep_poll`） |
| **L1 毫秒级内核态追踪** | `perf trace -p <PID> --duration 10` | **极低（< 5%）** | 借助内核 tracepoints 与环形共享内存，无 `ptrace` 双次暂停开销，可安全过滤耗时 > 10 ms 的慢调用 |
| **L2 eBPF 生产级统计** | `syscount -p <PID>` / `bpftrace` | **极低（< 2%）** | 在内核态直接聚合直方图与计数，完全替代生产环境的 `strace -c` |
| **L3 用户态调用栈** | `jstack <PID>`（Java）/ `pprof`（Go）/ `gdb -batch -ex "thread apply all bt" -p <PID>` | 短暂 STW（毫秒~百毫秒） | 定位用户态死循环、业务代码级死锁（`strace` 只能看到 `futex`，看不到业务函数名） |

> ✅ **SRE 黄金口诀**：测试环境随便 `strace`，生产环境先查 `/proc/<PID>/stack` 与 `perf trace` / eBPF；万不得已要在生产附着 `strace` 时，**必须先摘除该节点流量（从 LB 下线）**，并始终加上 `timeout 3` 与 `-e` 缩小追踪范围。
