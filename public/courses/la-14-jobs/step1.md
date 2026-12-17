> 💡 **实验预置说明**：系统已在 `/root/jobs_lab/worker.sh` 准备了一个周期打印心跳日志的模拟任务，用于演练后台作业的输出重定向规范。

在单个 SSH 终端里，为什么你能一边把耗时任务挂在后台跑，一边继续敲新命令，甚至把卡在前台的程序一键暂停再切到后台？这套机制称为 **POSIX 作业控制（Job Control）**，背后依托的是 Linux 内核的**会话（Session）**与**进程组（Process Group）**模型：

- 每个交互式终端（TTY / PTY）在同一时刻**只能有一个“前台进程组（Foreground Process Group）”**，负责接收键盘输入以及 `Ctrl+C`（`SIGINT`）、`Ctrl+Z`（`SIGTSTP`）等终端控制信号。
- 可以同时存在任意多个**后台进程组（Background Process Group）**。当你在命令末尾加上 **`&`** 时，Shell `fork()` 出子进程并为其建立独立进程组后，**不把终端控制权交出去**，也不调用 `waitpid()` 阻塞，而是立刻打印提示符等待你的下一条指令。
- 如果后台作业试图从终端读取键盘输入（`STDIN`），内核会立刻向它发送 **`SIGTTIN`** 信号将其强制挂起（`Stopped`）——这就是为什么 `vi &` 或 `top &` 一丢进后台就会被立刻冻住。

## 1. 实战 A：启动后台作业并查看作业状态表

启动一个 `sleep 300` 后台作业，然后用 `jobs` 查看当前 Shell 维护的作业列表：

```bash
sleep 300 &
jobs
```{{exec}}

**预期输出 / 观察要点**：

~~~text
[1]+  Running                    sleep 300
~~~

- **`[1]`**：作业编号（Job ID），在后续作业控制命令中通过 **`%1`** 引用它（注意区分 Job ID `%1` 与内核全局进程号 PID！）。
- **`+` 与 `-` 标记**：`+` 表示“当前默认作业”（不带参数直接敲 `fg` 或 `bg` 时默认操作它）；`-` 表示“次选作业”。

## 2. 实战 B：挂起（`Stopped`）→ 后台恢复（`bg`）→ 优雅终止

在交互式操作中，如果你不小心在前台启动了一个耗时 10 分钟的命令，可以按下 **`Ctrl+Z`** 向其发送 **`SIGTSTP (20)`**（Terminal Stop）将其暂停并拿回终端控制权；再用 **`bg %1`** 向它发送 **`SIGCONT (18)`** 让它在后台继续跑。

为了在自动化与非阻塞环境下精准观测全过程，这里先用 `kill -STOP %1` 暂停 1 号作业，观察 `jobs` 状态变为 `Stopped`，再执行 `bg %1` 唤醒它，最后用 `kill -15 %1` 回收：

```bash
kill -STOP %1 && sleep 1 && jobs
bg %1 && sleep 1 && jobs
kill -15 %1 && sleep 1 && jobs
```{{exec}}

**预期输出 / 观察要点**：

~~~text
[1]+  Stopped (signal)           sleep 300
[1] sleep 300
[1]+  Running                    sleep 300
[1]+  Terminated                 sleep 300
~~~

完整走完了一次内核作业状态机闭环：**`Running` ──(`SIGSTOP`/`SIGTSTP`)──▶ `Stopped` ──(`bg` → `SIGCONT`)──▶ `Running` ──(`SIGTERM`)──▶ `Terminated`**。

> 💡 **何时使用 `fg %1`？**
> 当你需要把后台作业重新拉回前台（例如输入交互密码、查看实时进度，或直接按 `Ctrl+C` 终止它）时，执行 `fg %1` 即可。Shell 会调用 `tcsetpgrp()` 把终端前台控制权交还给该进程组并发送 `SIGCONT`。

## 3. 实战 C：后台任务的正确输出重定向姿势

直接运行 `/root/jobs_lab/worker.sh &` 而不做重定向，会遭遇极其恼人的“终端串屏”——后台进程每 2 秒往终端强行喷一行输出，把你正在敲的命令打得支离破碎。正确做法是**同时重定向标准输出 `1` 与标准错误 `2` 到日志文件**：

```bash
/root/jobs_lab/worker.sh > /root/jobs_lab/worker.log 2>&1 &
sleep 3
cat /root/jobs_lab/worker.log
kill -15 %1 2>/dev/null || true
```{{exec}}

**预期输出 / 观察要点**：
终端界面保持绝对整洁，心跳日志被安静地写入 `/root/jobs_lab/worker.log`：

~~~text
[worker] heartbeat #1 at 10:15:02
[worker] heartbeat #2 at 10:15:04
~~~

> ❌ **生产环境致命误区：以为加了 `&` 关掉 SSH 窗口任务就能继续跑！**
> 用 `&` 放进后台的作业**依然隶属于当前登录会话（Session）**！一旦你的网络抖动或直接关闭 SSH 客户端，终端模拟器断开 PTY，内核/Shell 会向该会话下的所有作业群发 **`SIGHUP`（挂断信号）**，导致你跑了两小时的数据库迁移脚本瞬间暴毙！
> - **短期应急**：用 `nohup cmd > out.log 2>&1 &` 忽略 `SIGHUP`（或在 Bash 中用 `disown -h %1` 把作业从当前 Shell 作业表剥离）。
> - **长期生产最佳实践**：使用 **`tmux` / `screen`**（详见第 13 关）或将其封装为 **`systemd` 服务**。
