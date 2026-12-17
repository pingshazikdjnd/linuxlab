> 💡 **实验预置说明**：系统已在 `/root/env_demo.sh` 准备好一个子进程探测脚本，用于直观对比“Shell 局部变量”与“`export` 环境变量”在父子进程间的可见性边界。

在 Linux 操作系统中，环境变量并非什么玄妙的全局注册表，而是附着在**每个进程用户态栈顶**的一组 `KEY=VALUE\0` 字符串数组（C 语言中的 `char **environ`）。每当父进程通过 `fork()` + **`execve(path, argv, envp)`** 启动新程序时，父进程会将自己标记为“已导出（Exported）”的变量表复制一份作为 `envp` 传入内核，再拷贝到子进程的地址空间。

这个底层机制直接决定了三条铁律：
1. **单向向下继承**：父进程的导出变量会自动传给子进程，但**子进程无论怎么修改或 `export` 变量，绝对无法反向影响父进程**（除非通过 `.` / `source` 在当前进程上下文中执行脚本）。
2. **局部 vs 导出严格隔离**：在 Shell 中直接写 `FOO=bar` 只是当前 Shell 进程内部的私有变量，不会放进传给子进程的 `envp`；只有经 `export` 标记后，才进入环境变量表。
3. **跨进程可观测性**：内核通过 `/proc/<PID>/environ` 暴露了进程启动瞬间收到的原始 `envp`（以 `\0` 空字节分隔）。

## 1. 审计当前导出环境与核心寻址变量 `PATH`

查看当前 Shell 已导出的环境变量（截断前 10 行防止刷屏），并检视系统命令搜索路径 `PATH`：

```bash
env | head -n 10
echo "PATH=$PATH"
```{{exec}}

**预期输出 / 观察要点**：

~~~text
USER=root
HOME=/root/
SHELL=/bin/sh
PATH=/sbin:/usr/sbin:/bin:/usr/bin
...
PATH=/sbin:/usr/sbin:/bin:/usr/bin
~~~

当你输入 `ls` 时，Shell 会按 `PATH` 中冒号分隔的顺序从左到右逐目录查找名为 `ls` 的可执行文件，命中即止。

> ❌ **高危安全反模式：把当前目录 `.` 放进 `PATH` 开头**
> 切勿执行 `export PATH=".:$PATH"`（甚至末尾加 `:` 空项也会被 POSIX 解析为当前目录 `.`）！若你以 `root` 身份 `cd /tmp` 后随手敲 `ls`，而攻击者恰好提前在 `/tmp` 下放置了名为 `ls` 的恶意脚本，Shell 就会优先执行木马导致整机沦陷！

## 2. 实战 A：对比局部变量与 `export` 导出变量

同时定义一个普通 Shell 变量 `LOCAL_ONLY` 和一个导出环境变量 `APP_ENV`，然后拉起子进程 `/root/env_demo.sh` 观察两者的命运：

```bash
LOCAL_ONLY="parent_private"
export APP_ENV="production"
/root/env_demo.sh
```{{exec}}

**预期输出 / 观察要点**：

~~~text
[child PID=42] LOCAL_ONLY=<none>
[child PID=42] APP_ENV=production
[child /proc/42/environ] APP_ENV=production
~~~

- `LOCAL_ONLY` 未被 `export`，子进程完全看不见它。
- `APP_ENV` 已通过 `export` 放入 `envp`，子进程不仅能在变量中读到它，连内核维护的 `/proc/42/environ` 中也清晰记录了它的身影！
- **内核细节延伸**：如果你去查**当前父 Shell 自己**的 `/proc/$$/environ`，里面反而找不到刚刚 `export` 的 `APP_ENV`——因为 `/proc/<PID>/environ` 映射的是该进程诞生时 `execve()` 传入的初始栈内存快照，而不是后续动态 `export` 的内存表。

## 3. 实战 B：单次命令级临时覆盖与洁净隔离环境（`env -i`）

在生产运维中，经常需要临时改一次环境变量（如调试日志级别或临时指定代理），但绝不想污染后续命令的整个 Shell 会话。使用**前缀赋值语法**（变量赋值与命令写在同一行，无分号）：

```bash
APP_ENV="staging" /root/env_demo.sh
echo "parent APP_ENV=$APP_ENV"
```{{exec}}

**预期输出 / 观察要点**：
子进程内 `APP_ENV` 临时变为 `staging`，而子进程结束后，父 Shell 里的 `APP_ENV` 毫发无损，依然是 `production`！

同理，当你要模拟 `crond` 或 `systemd` 的**极简洁净环境**排查“为什么脚本放进定时任务就报错”时，用 `env -i`（ignore-environment）清空所有继承变量再执行：

```bash
env -i PATH=/bin:/usr/bin sh -c 'env'
```{{exec}}

**预期输出 / 观察要点**：
子 Shell 里几乎空空如也，只剩下你显式注入的 `PATH=/bin:/usr/bin`（以及 `sh` 自动补上的 `PWD` 等极少数内置项）。这是复现“手动正常、定时任务失败”环境变量缺失故障的最快诊断法。

> ⚠️ **生产安全警示：别把数据库密码塞进环境变量后高枕无忧**
> 很多人以为“密码不写文件、放进环境变量就安全了”。但别忘了：
> 1. 任何同用户或 `root` 进程都能直接 `cat /proc/<PID>/environ | tr '\0' '\n'` 一览无余；
> 2. 进程崩溃打印上下文、诊断工具采集环境或子进程意外继承（如执行第三方插件）都可能泄露敏感环境变量。
> 生产环境更推荐通过内存盘密钥文件（如 Kubernetes Secret / Vault tmpfs 挂载 `0400` 权限文件）按需读取，并用 `unset SECRET_KEY` 及时清理临时凭证。
