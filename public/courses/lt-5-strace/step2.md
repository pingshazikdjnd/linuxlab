## 凌晨告警现场：进程没崩、CPU 接近 0%，接口却全线超时卡死？

凌晨 03:30，后台订单推送守护进程既没有崩溃重启，看 `top` 时 CPU 也只有 `0.2%`，但队列积压已经飙破十万。此时你最想知道的只有一个问题：**“它此刻究竟卡死在哪一行系统调用上了？”**

在测试机或**已摘除线上流量的孤立节点**上，可以用 `strace -p <PID>` 动态附着到运行中的进程（按 `Ctrl+C` 或配合 `timeout` 安全脱离，不会杀死目标进程）：

```bash
# 附着目标进程及所有线程(-f)，解码 FD 四元组(-yy)，显示耗时(-T)并写文件
strace -f -yy -tt -T -s 256 -p <PID> -o /tmp/hang_trace.log

# 生产防呆写法：务必套上 timeout 自动限时 3 秒脱离，杜绝忘记 Ctrl+C 酿成事故
timeout 3 strace -f -yy -tt -T -p <PID> -o /tmp/hang_3s.log
```

### 四种经典「进程假死 / 空转」的 `strace` 指纹

1. **互斥锁死锁 / 信号量无限阻塞**：
   ~~~text
   [pid 14201] futex(0x7f8a1c002140, FUTEX_WAIT_PRIVATE, 2, NULL <unfinished ...>
   ~~~
   第四参数为 `NULL` 代表**无超时无限期挂起**，两个线程极可能已陷入循环等锁死锁。
2. **下游数据库或接口缺失读超时**：
   ~~~text
   [pid 14205] recvfrom(12<TCP:[10.0.0.8:53122->10.0.0.20:3306]>,  <unfinished ...>
   ~~~
   线程死等 MySQL（`3306`）回包却未配 `read_timeout`；一旦中间防火墙因空闲静默断开连接，工作线程便永久挂死，最终拖垮整个连接池。
3. **DNS 解析黑洞（经典 5 秒长尾）**：
   ~~~text
   sendto(9<UDP:[10.0.0.8:41902->10.0.0.53:53]>, ... "api.internal" ...) = 42
   poll([{fd=9, events=POLLIN}], 1, 5000) = 0 (Timeout)
   ~~~
   铁证如山：主 DNS 服务器无响应，每次请求都硬吃 `resolv.conf` 默认的 5 秒超时。
4. **刷屏死循环（单核 CPU 100% 但零业务产出）**：
   终端以每秒上万行狂刷相同的 `read(4, "", 4096) = 0`（忘记处理 EOF 退出循环）或 `accept(...) = -1 EMFILE (Too many open files)`（FD 撞破 `ulimit -n` 后不断重试 `accept` 导致空转吃满单核）。

## 生产生死红线：严禁对高 QPS 核心进程直接挂 `strace`！

> ❌ **高危警告：`strace` 绝对不是无害的“只读探针”！**
> `ptrace` 强制内核在每一次系统调用进入与退出时暂停目标进程两次（双倍上下文切换 + `SIGTRAP` 信号往返）。
> - 对每秒触发数万次 `epoll_wait` / `read` / `write` 的 **Redis、Nginx、MySQL、交易网关**直接挂 `strace`，吞吐会瞬间雪崩 **10 倍至 100 倍**，延迟从 1 ms 暴涨到数十毫秒，直接拖垮上游！
> - 在较老内核上，若追踪期间有人对 `strace` 误敲 `kill -9`，甚至可能把业务进程永久遗留在 `T (STOPPED)` 暂停态。

真实高并发生产机排障，必须严格遵守下面这张**分级低开销诊断决策树**：

~~~text
[ 生产线上进程假死 / 响应变慢 ]
              │
              ▼  L0 零开销瞬态核查（任何时候都可放心敲，影响 ≈ 0）
    cat /proc/<PID>/wchan  &&  cat /proc/<PID>/stack
              │
    ┌─────────┴────────────────────────────────────┐
    ▼ 一眼看出卡在内核态                            ▼ 需进一步统计系统调用耗时或细节
    (如 futex_wait_queue / nfs_wait_bit / ep_poll) │
    └── 结合业务调用栈 (jstack / pprof / gdb bt)    ▼  L1/L2 内核态低开销追踪 (< 2%~5%)
        定位锁或慢下游                              perf trace -p <PID> --duration 10
                                                    或 eBPF 工具：syscount -p <PID> / bpftrace
                                                              │
                                                              ▼  L3 万不得已必须看完整参数时
                                                    先从负载均衡摘除该节点流量！
                                                    再执行：timeout 3 strace -e ... -p <PID>
~~~

### 现代 SRE 低开销替代武器库对照

| 诊断层级 | 推荐工具 / 命令 | 业务性能影响 | 最佳实践场景 |
| --- | --- | --- | --- |
| **L0 零开销内核栈** | `cat /proc/<PID>/wchan`、`cat /proc/<PID>/stack` | **几乎为 0** | 秒看卡死线程当前阻塞在哪个内核函数 |
| **L1 内核态追踪** | `perf trace -p <PID> --duration 10` | **极低（< 5%）** | 基于 tracepoints + 共享环缓存，无 `ptrace` 双暂停，可过滤耗时 > 10 ms 的慢调用 |
| **L2 eBPF 聚合** | `syscount -p <PID>` / `bpftrace` | **极低（< 2%）** | 在内核态直接统计计数与直方图，生产完美替代 `strace -c` |
| **L3 用户态调用栈** | `jstack <PID>` / Go `pprof` / `gdb -batch -ex "thread apply all bt" -p <PID>` | 短暂 STW（毫秒级） | 定位用户态死循环与业务函数级死锁（`strace` 只能看到 `futex`，看不到业务代码行） |

<details class="micro-quiz">
<summary>🤔 现场微思考：线上承载 3 万 QPS 的核心 Redis 节点偶发 20 ms 延迟毛刺，研发建议立刻在主进程上执行 <code>strace -T -p &lt;redis_pid&gt;</code> 抓 10 秒看哪条系统调用慢了。作为值班 SRE 你该怎么回应？</summary>

必须**立刻拦截**！`strace` 基于 `ptrace` 双次暂停拦截机制，对 3 万 QPS 的单线程 Redis 挂载 `strace` 会让每次 `epoll_wait`/`read`/`write` 额外承受两次上下文切换，Redis 吞吐会在一秒内暴跌 10 倍以上，把偶发 20 ms 毛刺直接放大成全站超时雪崩。正确替代方案是先查 Redis `SLOWLOG` 与 `LATENCY DOCTOR`，在系统层使用低开销的 `perf trace` 或 eBPF 工具（如 `bpftrace`）仅过滤耗时超过阈值的系统调用；若真要挂 `strace`，必须先切主摘流后再限时采集。

</details>

> 🧠 **核心直觉**：测试环境放心 `strace`，高并发生产机牢记“先 `/proc/<PID>/stack` 与 `perf trace`/eBPF，非要 `strace` 先摘流再套 `timeout 3`”。
