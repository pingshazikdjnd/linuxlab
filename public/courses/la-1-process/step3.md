> 💡 **实验预置说明**：系统已在 `/root/` 放好两个模拟服务脚本：`/root/graceful_worker.sh` 注册了 `SIGTERM` 清理钩子（`trap`）支持优雅退出；`/root/stubborn_worker.sh` 显式忽略了 `SIGTERM`，用来模拟线上死锁失控的顽固进程。

一次手滑直接对 MySQL 敲下 `kill -9`，换来半小时崩溃恢复和未落盘事务丢失；可面对真正死锁卡死的业务进程，普通的 `kill` 发过去却如石沉大海。`kill` 从来不是简单的“强杀键”，而是内核用来在进程间投递 **POSIX 信号（Signal）** 的通知通道。

`kill` 在底层调用 `kill(pid, sig)` 系统调用，把对应信号位写入目标进程 `task_struct->pending` 位图；当目标进程下一次从内核态切回用户态时，内核就会触发对应动作——默认终止、忽略、生成 Core Dump，或执行进程自己注册的 Signal Handler。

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

线上救火必须形成条件反射的 6 个核心信号：

| 编号 | 信号名 | 能否被捕获/忽略 | 典型用途 |
| :---: | :--- | :---: | :--- |
| `1` | `SIGHUP` | 可以 | 终端断开挂起通知；Nginx、`sshd` 等守护进程常复用它做**配置热重载** |
| `2` | `SIGINT` | 可以 | 按下 `Ctrl+C` 时发给前台进程组的中断请求 |
| `9` | `SIGKILL` | **绝对不能** | 内核直接终结进程并强制回收页表与句柄，进程毫无收尾机会 |
| `15` | `SIGTERM` | 可以 | **`kill` 默认信号**。礼貌通知进程刷盘、提交事务、摘除流量后体面退出 |
| `18` | `SIGCONT` | 特殊 | 唤醒被 `STOP`/`TSTP` 冻结的进程恢复调度 |
| `19` | `SIGSTOP` | **绝对不能** | 不可屏蔽地强制冻结进程，应急响应中常用于“定身”挖矿木马以便内存取证 |

## 2. 实战 A：发送 `SIGTERM (15)` 触发优雅退出

将 `/root/graceful_worker.sh` 放入后台（Shell 会把最新后台进程号记在特殊变量 `$!` 里），再发送默认优雅信号 `15`：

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

进程稳稳执行完了 `trap` 里的缓存刷盘逻辑，并以状态码 `0` 干净退出——这也是 Kubernetes 缩容 Pod、`systemd` 停服时“先发 `SIGTERM` 等宽限期，超时再补 `SIGKILL`”的底层设计依据。

## 3. 实战 B：对忽略 `SIGTERM` 的失控进程升级 `SIGKILL (9)`

接着拉起显式忽略 `SIGTERM` 的 `/root/stubborn_worker.sh`，遵守“先礼后兵”流程，验证 `kill -15` 失效：

```bash
/root/stubborn_worker.sh &
STUB_PID=$!
sleep 1
kill -15 $STUB_PID
sleep 1
ps | grep '[s]tubborn_worker.sh'
```{{exec}}

**预期输出 / 观察要点**：
尽管已经发出 `kill -15`，`ps` 里依然能看到 `stubborn_worker.sh` 纹丝不动——它把 `SIGTERM` 设成了 `SIG_IGN`（忽略）。

确认优雅退出无望后，再祭出内核级强制绝杀 `kill -9`：

```bash
kill -9 $STUB_PID
sleep 1
ps | grep '[s]tubborn_worker.sh' || echo "stubborn_worker killed by SIGKILL"
```{{exec}}

**预期输出 / 观察要点**：
终端立刻输出 `[...] Killed` 与 `stubborn_worker killed by SIGKILL`，顽固进程被内核瞬间清场。

> ❌ **生产环境高危反模式**
> 1. **上来就对数据库/队列敲 `kill -9`**：对 MySQL、PostgreSQL、Redis 或 Kafka 直接发 `SIGKILL`，进程来不及刷盘和关闭 WAL/AOF 缓冲，重启可能触发长达数十分钟的崩溃恢复甚至残留锁文件。**铁律：永远先 `kill -15 <PID>`，盯日志等数秒无果再升级 `kill -9`。**
> 2. **把 `kill -9 -1` 敲进 `root` 终端**：PID 传 `-1` 意味着向除 PID 1 以外所有有权限触及的进程群发信号；在 `root` 下执行这一条，整台机器的所有业务和 SSH 连接会在一瞬间全军覆没。

> 🧠 **核心直觉**：信号是异步协商而非暴力销毁——`SIGTERM (15)` 留给进程体面善后，`SIGKILL (9)` 是内核在协商彻底失效后的最后兜底。

<details class="micro-quiz">
<summary>🤔 现场微思考：已经对一个进程发了 <code>kill -9</code>，为什么它在 <code>ps</code> 里依然纹丝不动？</summary>

排查只盯两种可能：第一，该进程正处于 **`D` 状态（不可中断睡眠）**，深陷磁盘或 NFS 内核态 I/O 调用中，信号已被记在内核队列里，必须等底层 I/O 返回或超时才会真正处决；第二，它已经是 **`Z` 状态（僵尸进程）**，进程实体早已死亡，必须修复或重启它的 **`PPID` 父进程**才能把残留的进程表槽位回收掉。

</details>
