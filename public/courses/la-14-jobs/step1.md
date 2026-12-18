> 💡 **实验预置说明**：系统已在 `/root/jobs_lab/worker.sh` 准备好一个每 2 秒打印心跳日志的模拟任务，用于演练后台作业的输出重定向规范。

临下班前在 SSH 终端里把一个导入脚本加上 `&` 丢进后台，见提示符立刻回来便安心合盖关窗——次日上班一看，任务就在你断线那一刻被内核一并处决；而直接运行 `worker.sh &` 不做重定向，每隔两秒喷出的日志又会把你正在敲的命令打得支离破碎。看清 **POSIX 作业控制（Job Control）** 的进程组与信号状态机，就能把单终端里的多任务安排得明明白白。

每个交互式终端（TTY / PTY）在同一时刻**只能有一个前台进程组**（独占键盘输入及 `Ctrl+C`/`Ctrl+Z` 信号），但可以同时存在多个**后台进程组**：

~~~text
                 Ctrl+Z (SIGTSTP) / kill -STOP
  [前台 Running] ──────────────────────────────▶ [挂起 Stopped]
        ▲                                              │
        │ fg %1 (移交 TTY 前台 + SIGCONT)               │ bg %1 (发 SIGCONT 后台续跑)
        └────────────────────┐                         ▼
                             └────────────────── [后台 Running] ──(SIGTERM)──▶ [Terminated]
                                                       │
                             (若后台进程试图读键盘) ─────┴──▶ 内核发 SIGTTIN 强制冻住！
~~~

## 1. 实战 A：用 `&` 启动后台作业并核查作业表

启动 `sleep 300 &` 后，Shell 不会调用 `waitpid()` 阻塞等待，而是立刻把提示符还给你。用 `jobs` 查看当前 Shell 托管的作业表：

```bash
sleep 300 &
jobs
```{{exec}}

**预期输出 / 观察要点**：

~~~text
[1]+  Running                    sleep 300
~~~

- **`[1]`**：作业编号（Job ID），后续在 `fg`、`bg`、`kill` 中用 **`%1`** 引用它（注意区分 Shell 内部的 `%1` 与内核全局 PID）。
- **`+` 与 `-`**：`+` 代表当前默认作业（裸敲 `fg`/`bg` 时默认操作它），`-` 代表次选作业。

## 2. 实战 B：走完挂起（`Stopped`）→ 后台唤醒（`bg`）→ 优雅终止闭环

交互式终端里，误在前台跑了个耗时命令时，按 **`Ctrl+Z`** 会发出 **`SIGTSTP (20)`** 将其暂停并拿回提示符，再敲 **`bg %1`** 发 **`SIGCONT (18)`** 让它转入后台继续跑。

下面用非阻塞命令精准复现整套信号状态切换——先 `kill -STOP %1` 冻结 1 号作业，再 `bg %1` 唤醒，最后 `kill -15 %1` 回收：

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

> 💡 **何时需要 `fg %1`？**
> 当后台作业需要你输入交互确认、查看实时前台输出，或想直接按 `Ctrl+C` 终止时，执行 `fg %1` 即可。Shell 会调用 `tcsetpgrp()` 把终端前台控制权交还该进程组并发送 `SIGCONT`。

## 3. 实战 C：杜绝后台串屏——正确重定向标准输出与错误

不加重定向直接跑 `/root/jobs_lab/worker.sh &`，后台输出会直接冲进当前终端打断输入。规范做法是**同时把 `stdout (1)` 与 `stderr (2)` 重定向到独立日志文件**：

```bash
/root/jobs_lab/worker.sh > /root/jobs_lab/worker.log 2>&1 &
sleep 3
cat /root/jobs_lab/worker.log
kill -15 %1 2>/dev/null || true
```{{exec}}

**预期输出 / 观察要点**：
终端界面保持整洁，心跳日志安静落盘到 `/root/jobs_lab/worker.log`：

~~~text
[worker] heartbeat #1 at 10:15:02
[worker] heartbeat #2 at 10:15:04
~~~

> ❌ **生产环境致命误区：以为加了 `&` 关掉 SSH 窗口任务就会继续跑**
> 用 `&` 放进后台的作业**依然归属于当前 SSH 登录会话**！一旦网络闪断或关闭终端，内核/Shell 会向该会话下所有作业群发 **`SIGHUP`**，导致后台脚本瞬间暴毙：
> - **短期应急**：用 `nohup cmd > out.log 2>&1 &` 忽略 `SIGHUP`（或在 Bash 中对已有作业执行 `disown -h %1`）。
> - **生产正道**：交互变更用 **`tmux` / `screen`**（详见《终端会话持久化 (screen / tmux)》），长期服务交由 **`systemd`** 托管。

> 🧠 **核心直觉**：`&`、`jobs`、`bg`、`fg` 管的是“当前终端内的进程组前台归属”，既不隔离标准输出，也不免疫 SSH 断线的 `SIGHUP`。

<details class="micro-quiz">
<summary>🤔 现场微思考：在终端执行 <code>vi /etc/hosts &amp;</code> 或 <code>top &amp;</code> 把交互程序丢进后台，为什么 <code>jobs</code> 里立刻显示它变成了 <code>Stopped</code> 状态而不是 <code>Running</code>？</summary>

因为 Linux 内核规定**只有当前终端的“前台进程组”才允许从控制终端读取键盘输入**。像 `vi`、`top` 这类需要读 `STDIN` 的程序一旦被丢进后台进程组并试图读终端，内核会立刻向它投递 **`SIGTTIN`**（Background Read from TTY）信号将其强制挂起（`Stopped`），直到你执行 `fg` 把它拉回前台才会继续运行。

</details>
