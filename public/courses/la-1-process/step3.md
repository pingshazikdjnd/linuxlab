> 💡 **实验预置说明**：系统已在 `/root/` 下准备好两个后台模拟服务脚本：
> - `/root/graceful_worker.sh`：注册了 `SIGTERM` 信号处理函数（`trap`），收到退出通知时会执行清理逻辑并优雅退出。
> - `/root/stubborn_worker.sh`：显式屏蔽/忽略了 `SIGTERM`，用于模拟线上死锁或卡死不响应优雅退出的失控进程。

`kill` 的命名极具误导性——它在底层调用的是 **`kill(pid, sig)` 系统调用**，本质上是向目标进程（或进程组）投递一个异步的 **POSIX 信号（Signal）**。内核会在目标进程的 `task_struct->pending` 位图中标记该信号；当目标进程下一次从内核态返回用户态时，内核会先检查未决信号并执行对应的处理动作（默认终止、忽略、转储 Core Dump，或跳转至进程注册的用户态 Signal Handler）。

## 1. 查看内核支持的全部信号列表

```bash
kill -l
```{{exec}}

**预期输出 / 观察要点**：

~~~text
 1) HUP       2) INT       3) QUIT      4) ILL       5) TRAP
 6) ABRT      7) BUS       8) FPE       9) KILL     10) USR1
...
15) TERM     ...         18) CONT      19) STOP     20) TSTP
~~~

生产运维必须烂熟于心的核心信号：

| 编号 | 信号名 | 能否被进程捕获/忽略 | 典型用途 |
| :---: | :--- | :---: | :--- |
| `1` | `SIGHUP` | 可以 | 终端断开通知；守护进程（如 Nginx、`sshd`）常重用为**热重载配置文件** |
| `2` | `SIGINT` | 可以 | 终端按下 `Ctrl+C` 发送给前台进程组的中断请求 |
| `9` | `SIGKILL` | **绝对不能** | 内核直接终结进程并回收页表与文件描述符，进程无任何执行机会 |
| `15` | `SIGTERM` | 可以 | **`kill` 默认信号**。请求进程完成收尾（提交事务、刷盘、摘除负载均衡）后体面退出 |
| `18` | `SIGCONT` | 特殊 | 恢复被 `STOP`/`TSTP` 挂起的进程继续调度 |
| `19` | `SIGSTOP` | **绝对不能** | 强制冻结进程执行（不可屏蔽），常用于应急止血冻结挖矿/异常进程以便取证 |

## 2. 实战 A：发送 `SIGTERM (15)` 触发优雅退出

启动 `/root/graceful_worker.sh` 到后台（Shell 会把最新后台进程的 PID 存入特殊变量 `$!`），随后向其发送 `SIGTERM`：

```bash
/root/graceful_worker.sh &
PID=$!
echo "started graceful_worker PID=$PID"
sleep 1
kill -15 $PID
wait $PID
echo "exit_code=$?"
```{{exec}}

**预期输出 / 观察要点**：

~~~text
started graceful_worker PID=38
[graceful_worker] received SIGTERM, flushing cache and exiting cleanly
exit_code=0
~~~

可以看到进程完整执行了 `trap` 里的收尾逻辑并以正常状态码 `0` 退出——这就是 Kubernetes 缩容 Pod、systemd 停止 MySQL/Redis 时先发 `SIGTERM` 并等待 `TimeoutStopSec` 宽限期的根本原因。

## 3. 实战 B：面对忽略 `SIGTERM` 的顽固进程，升级至 `SIGKILL (9)`

现在启动忽略 `SIGTERM` 的 `/root/stubborn_worker.sh`，先礼后兵，观察 `kill -15` 与 `kill -9` 的截然不同：

```bash
/root/stubborn_worker.sh &
STUB_PID=$!
sleep 1
kill -15 $STUB_PID
sleep 1
ps | grep '[s]tubborn_worker.sh'
```{{exec}}

**预期输出 / 观察要点**：
尽管已经发送了 `kill -15`，`ps` 依然能查到 `stubborn_worker.sh` 顽强存活——因为它在进程内把 `SIGTERM` 处理方式设为了 `SIG_IGN`（忽略）。

此时再动用不可捕获、不可忽略的内核级绝杀 `kill -9`：

```bash
kill -9 $STUB_PID
sleep 1
ps | grep '[s]tubborn_worker.sh' || echo "stubborn_worker killed by SIGKILL"
```{{exec}}

**预期输出 / 观察要点**：
Shell 会立即打印 `[...] Killed /root/stubborn_worker.sh` 以及 `stubborn_worker killed by SIGKILL`，进程表条目被彻底清除。

> ❌ **生产环境高危反模式**
> 1. **一上来就 `kill -9` 杀数据库/消息队列**：对 MySQL、PostgreSQL、Redis 或 Kafka 直接发 `SIGKILL`，进程来不及刷盘和正常关闭 WAL/AOF 缓冲区，重启时可能触发长达数十分钟的崩溃恢复，极端情况下甚至导致数据页或本地锁文件残留损坏。**铁律：永远先 `kill -15 <PID>`，观察日志与等待数秒无果后再升级 `kill -9`。**
> 2. **误把 `kill -9 -1` 当作某个 PID**：在 Linux 中，PID 传 `-1` 会向除 PID 1 以外当前用户有权限触及的**全部进程**发送信号；以 `root` 身份执行 `kill -9 -1` 会瞬间击杀整台机器的所有服务和 SSH 连接！
> 3. **为什么有时连 `kill -9` 都杀不死？** 只有两种常见情况：(a) 进程处于 **`D` 状态（不可中断内核态 I/O）**，信号已被挂起但要等底层内核调用返回才会生效；(b) 进程已经是 **`Z` 状态（僵尸）**，需要处理其父进程。
