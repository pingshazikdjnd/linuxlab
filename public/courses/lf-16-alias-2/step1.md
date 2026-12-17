为什么在终端里随手设的 `alias` 和 `export` 断开 SSH 就消失？为什么改了 `~/.profile` 或 `~/.bashrc` 之后直接执行 `sh ~/.profile` 却毫无效果？答案全部藏在 **Unix 进程内存隔离**与 **Shell 初始化启动链**里。

## 底层原理一：子进程边界 vs 当前进程求值（`.` / `source`）

Unix 规定：**子进程可以继承父进程的环境变量，但绝无可能反向修改父进程的内存空间**。
- 当你执行 `sh script.sh` 或 `./script.sh` 时，当前 Shell 会 `fork()` 出一个新的子 Shell 进程去执行脚本；脚本里的 `export` 和 `alias` 只写入子进程内存，子进程退出后一切灰飞烟灭。
- POSIX 内置命令 **`.`（点号命令，在 Bash/Zsh 中同义词为 `source`）**不派生子进程，而是直接把目标文件内容读入**当前 Shell 进程**逐行求值，因此其中定义的 `alias`、变量与函数会立刻留在当前会话里。

## 底层原理二：Shell 配置文件启动链对照

不同 Shell 与不同启动模式读取的配置文件截然不同，这是线上环境变量“明明配了却不生效”的头号根因：

| 启动模式 | 触发场景 | 本机 BusyBox `ash` (`/bin/sh`) | GNU `bash` (Ubuntu/RHEL 常见) |
| --- | --- | --- | --- |
| **登录交互式** (Login) | SSH 登录、串口/TTY 登录、`su -` | `/etc/profile` → **`~/.profile`** | `/etc/profile` → `~/.bash_profile`（若无则读 `~/.bash_login` / `~/.profile`） |
| **非登录交互式** (Non-login) | 图形终端新开标签页、子 shell `bash`/`sh` | 读取 `$ENV` 指向的文件（**不读 `~/.bashrc`**） | 读取 **`~/.bashrc`** |
| **非交互式** (Script/Cron) | `crontab`、CI 脚本、`sh deploy.sh` | **均不自动读取** | **均不自动读取**（除非 `$BASH_ENV` 显式指定） |

> ⚠️ **本机 Shell 环境提醒**：当前虚拟机默认 Shell 是 POSIX 兼容的 **BusyBox `ash`**（`/bin/sh`），系统没有 `~/.bashrc`，登录配置文件是 **`~/.profile`**，重新加载应使用 POSIX 标准点号命令 **`. ~/.profile`**。

## 实操一：亲眼验证子进程隔离 vs 点号 `.` 生效

环境已预置脚本 `/root/shell_lab/env_demo.sh`（内容为 `export DEMO_ORIGIN="from_script"`）。分别用 `sh` 和 `.` 运行，对比当前 Shell 变量 `$DEMO_ORIGIN` 的变化：

```bash
sh /root/shell_lab/env_demo.sh && echo "after_sh=[$DEMO_ORIGIN]"
```{{exec}}

```bash
. /root/shell_lab/env_demo.sh && echo "after_dot=[$DEMO_ORIGIN]"
```{{exec}}

**预期输出与观察要点**：
- 第一条命令输出 `after_sh=[]`——子进程退出后变量随内存回收，父 Shell 毫发无损；
- 第二条命令输出 `after_dot=[from_script]`——点号 `.` 在当前进程内直接求值，变量立即注入当前会话。

## 实操二：持久化配置 `~/.profile` 并即时生效

将常用长列表别名 `ll` 和业务环境变量 `APP_ENV='lab'` 追加到 `~/.profile`，再用 `. ~/.profile` 立刻载入当前终端并验证：

```bash
printf "alias ll='ls -la'\nexport APP_ENV='lab'\n" >> ~/.profile && cat ~/.profile
```{{exec}}

```bash
. ~/.profile && alias ll && echo "APP_ENV=$APP_ENV"
```{{exec}}

**预期输出与观察要点**：
- `alias ll` 打印 `ll='ls -la'`（可以直接试敲 `ll` 看效果）；
- `echo "APP_ENV=$APP_ENV"` 打印 `APP_ENV=lab`，且因为已写入 `~/.profile`，下次以登录 Shell 重新登录时也会自动恢复。

> 💡 **GNU/Linux 生产环境对照**：在默认使用 **Bash** 的 Ubuntu/Debian/CentOS 生产主机中，交互式快捷别名（如 `alias k='kubectl'`、`alias ll='ls -alF'`）通常写入 **`~/.bashrc`**，并用 `source ~/.bashrc`（等价于 `. ~/.bashrc`）即时重载；登录级 `PATH` 与全局语言环境变量则放在 `~/.profile` 或 `~/.bash_profile`（Ubuntu 默认的 `~/.profile` 内部会自动 `source ~/.bashrc`）。

## 生产避坑与高危反模式

> ❌ **高危反模式：在 `~/.bashrc` / `~/.profile` 中打印欢迎语，或在脚本中依赖别名**
> 1. 若在 `~/.profile` / `~/.bashrc` 中无条件执行 `echo "Welcome!"`，会直接污染非交互 SSH 通道的标准输出，导致 `scp`/`sftp`/`rsync` 报 `Received message too long` 或 `protocol error` 失败！
> 2. 切忌在 `crontab` 或自动化脚本中依赖 `~/.bashrc` 里的 `PATH` 或 `alias`——非交互 Shell 既不读 `.bashrc` 也不展开别名，脚本里必须显式设置 `PATH` 并调用完整命令名。
> 3. 切忌设置 `alias rm='rm -f'` 这种毁灭性别名覆盖系统安全默认行为。
