> 💡 **实验预置说明**：系统已在 `/root/env_demo.sh` 准备好子进程探测脚本，用于直观对比“Shell 局部变量”与“`export` 导出变量”在父子进程间的真实可见边界。

在终端里随手敲下 `APP_ENV=production` 再启动业务程序，结果服务读到的依然是默认值；反过来，在一个初始化脚本里写满 `export`，执行完回到终端一查却全部消失。要彻底告别这类“变量玄学”，先看懂内核在进程诞生瞬间做的事。

环境变量并不是什么全局注册表，而是附着在**每个进程用户态栈顶**的一组 `KEY=VALUE\0` 字符串数组（C 语言的 `char **environ`）。父进程通过 `fork()` + **`execve(path, argv, envp)`** 拉起新程序时，只把标记为“已导出”的变量表拷贝一份交给子进程：

~~~text
  父 Shell 进程
  ├── LOCAL_ONLY="parent_private"  (私有局部变量，不进 envp)
  └── export APP_ENV="production"  (标记导出，写入传给子进程的 envp)
                │
                │  fork() + execve(path, argv, envp)  [严格单向向下复制！]
                ▼
  子进程 /root/env_demo.sh
  ├── 读 LOCAL_ONLY ──▶ <none>（完全不可见）
  ├── 读 APP_ENV    ──▶ production（同时落入 /proc/<PID>/environ 初始快照）
  └── 子进程里改值   ──▶ 绝无法反向影响父 Shell！
~~~

## 1. 审计当前导出环境与核心寻址变量 `PATH`

查看当前 Shell 已导出的环境变量（截断前 10 行防刷屏），并核对命令搜索路径 `PATH`：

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

输入 `ls` 这类裸命令时，Shell 按 `PATH` 中冒号分隔的目录从左到右逐个查找同名可执行文件，**命中第一个即停止**。

> ❌ **高危安全反模式：把当前目录 `.` 写进 `PATH` 开头**
> 切勿设置 `export PATH=".:$PATH"`（哪怕在末尾多留一个空冒号 `:` 也会被 POSIX 视为当前目录 `.`）！以 `root` 身份进入 `/tmp` 随手敲 `ls`，如果攻击者提前在 `/tmp/ls` 藏了恶意脚本，Shell 会优先执行木马导致整机沦陷。

## 2. 实战 A：验证局部变量与 `export` 导出变量的隔离边界

同时定义普通变量 `LOCAL_ONLY` 与导出变量 `APP_ENV`，再运行子进程 `/root/env_demo.sh` 观察两者的不同命运：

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

- `LOCAL_ONLY` 没经过 `export`，子进程完全看不到。
- `APP_ENV` 已进入 `envp`，子进程既能正常读取，内核暴露的 `/proc/42/environ` 中也清晰记录了它。
- **容易忽略的内核细节**：如果你反查**父 Shell 自己**的 `/proc/$$/environ`，反而找不到刚刚 `export` 的 `APP_ENV`——因为 `/proc/<PID>/environ` 映射的是进程诞生瞬间 `execve()` 收到的初始栈快照，不会随进程后续动态 `export` 更新。

## 3. 实战 B：单次命令级临时覆盖与 `env -i` 洁净环境模拟

临时调一次变量（如改日志级别或测试代理）又不想污染整个终端会话，用**行内前缀赋值**（变量与命令之间只有空格、没有分号）：

```bash
APP_ENV="staging" /root/env_demo.sh
echo "parent APP_ENV=$APP_ENV"
```{{exec}}

**预期输出 / 观察要点**：
子进程里 `APP_ENV` 临时变成 `staging`，子进程一结束，父 Shell 的 `APP_ENV` 毫发无损，依然是 `production`。

同理，排查“脚本手动跑正常、进 `crontab` / `systemd` 就失败”时，用 **`env -i`**（ignore-environment）一键清空全部继承环境就能本地复现故障：

```bash
env -i PATH=/bin:/usr/bin sh -c 'env'
```{{exec}}

**预期输出 / 观察要点**：
子 Shell 里几乎空空如也，只剩下你显式注入的 `PATH=/bin:/usr/bin` 及少量内置项——这是复现“缺环境变量”排障最快的一招。

> ⚠️ **生产安全避坑：别把明文数据库密码塞进环境变量就以为万事大吉**
> 同用户或 `root` 进程都能直接 `cat /proc/<PID>/environ | tr '\0' '\n'` 读出全部明文；进程崩溃转储或子进程无意继承也会把凭据外泄。生产密钥更推荐通过 `tmpfs` 内存盘挂载 `0400` 权限文件按需读取，临时敏感变量用完立即 `unset`。

> 🧠 **核心直觉**：环境变量通过 `execve()` 的 `envp` 单向向下复制——未 `export` 传不给子进程，子进程改再多也传不回父进程。

<details class="micro-quiz">
<summary>🤔 现场微思考：写了一个脚本 <code>setup_env.sh</code>，里面写着 <code>export APP_MODE=prod</code>，为什么直接执行 <code>./setup_env.sh</code> 后，当前终端里 <code>echo $APP_MODE</code> 依然是空的？</summary>

直接运行 `./setup_env.sh` 会 `fork()` 出一个全新的**子 Shell 进程**来执行脚本，脚本里的 `export` 只写进了子 Shell 自己的环境变量表；脚本跑完子 Shell 退出，这份环境随之销毁，父 Shell 毫不知情。想让脚本里的变量或别名留在当前终端，必须用 POSIX 点号 `. ./setup_env.sh`（或 Bash 的 `source`）在**当前 Shell 上下文**中直接执行。

</details>
