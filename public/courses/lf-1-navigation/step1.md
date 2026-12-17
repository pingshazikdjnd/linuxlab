本步将确认当前终端在 Linux 目录树中的绝对坐标，并从内核进程结构体视角理解“工作目录”的本质。

### 进程工作目录（CWD）是如何工作的

在 Linux 中，目录位置不是“终端窗口的属性”，而是**每个进程独立的内核状态**。内核为每个进程维护的 `task_struct` 结构体里包含一个 `fs_struct` 指针，其中记录着两项核心路径状态：根目录（`root`）与当前工作目录（`pwd`，Current Working Directory）。

当你执行 `pwd` 时，程序会调用 `getcwd()` 系统调用（或在 Shell 内建实现中读取缓存路径），沿目录项（dentry）向根目录 `/` 逐级回溯，拼接出当前进程的绝对路径。

先确认当前 Shell 所处的位置：

```bash
pwd
```{{exec}}

预期输出：

~~~text
/root
~~~

默认以 `root` 登录后，工作目录位于管理员家目录 `/root`（普通用户则位于 `/home/<用户名>`）。我们还可以直接观察内核 `/proc` 伪文件系统中当前 Shell 进程（`$$` 表示当前 Shell 的 PID）暴露出的工作目录符号链接，以及环境变量 `$PWD`：

```bash
ls -ld /proc/$$/cwd
echo "$PWD"
```{{exec}}

预期输出（PID 数字随进程不同而变化）：

~~~text
lrwxrwxrwx    1 root     root             0 Dec 17 15:00 /proc/42/cwd -> /root
/root
~~~

### 逻辑路径与物理路径

如果通过软链接进入某个目录，Shell 维护的逻辑路径（`$PWD`）会保留软链接名，而内核 `getcwd()` 返回的是解析软链接后的真实物理路径。

> 💡 **GNU/Linux 生产环境对照**：在 Bash / GNU coreutils 中，`pwd -L` 输出逻辑路径（默认），`pwd -P` 强制解析全部符号链接并输出物理路径。在排查挂载点或软链接发布目录（如 `/opt/app/current -> /opt/app/releases/v2.3`）时，`pwd -P` 能一眼锁定当前究竟落在哪个版本目录。

### FHS 目录树速览

Linux 不存在 Windows 的 `C:`、`D:` 盘符，所有存储设备都挂载在单一根 `/` 之下。遵循 FHS（Filesystem Hierarchy Standard）的核心顶层目录包括：

| 目录 | 职责 |
| :--- | :--- |
| `/` | 整个文件系统的唯一根起点 |
| `/etc` | 系统与服务的配置文件（如 `passwd`、`hosts`、`nginx/`） |
| `/var` | 运行期持续变化的数据，重点是 `/var/log` 日志与队列 |
| `/bin` `/sbin` `/usr/bin` | 系统及用户可执行二进制程序 |
| `/tmp` | 所有用户可写的临时目录（通常带 Sticky Bit 防互删） |
| `/proc` `/sys` | 内核态数据与硬件信息的内存伪文件系统，不占磁盘 |

> ⚠️ **脚本避坑**：自动化脚本被 `cron` 或 `systemd` 调起时，初始工作目录往往是 `/` 或 `/root`，而非脚本自身所在目录。切忌在脚本里写死相对路径（如 `cat ./app.conf`），应先保存起始目录 `ORIG_DIR=$(pwd)` 或基于脚本绝对路径定位配置文件。
