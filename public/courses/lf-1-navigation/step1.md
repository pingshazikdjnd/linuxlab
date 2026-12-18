很多自动化脚本在本地手动跑得好好的，放进 `cron` 定时任务就报错 `No such file or directory`——罪魁祸首往往只有一个：你以为脚本运行在它自己所在的目录，而在内核眼里，进程的「当前工作目录」早就是 `/` 或 `/root` 了。

## 进程工作目录（CWD）的内核真相

在 Linux 中，当前目录并不是“终端窗口的界面属性”，而是**每个进程独立持有的内核状态**。内核为每个进程维护的 `task_struct` 结构体里挂着一个 `fs_struct` 指针，记录着该进程的根目录（`root`）与当前工作目录（`pwd`，Current Working Directory）：

~~~text
进程 (task_struct)
  └── fs_struct
        ├── root ──▶ /           （路径解析的根起点）
        └── pwd  ──▶ /root       （相对路径解析的当前起点）
~~~

执行 `pwd` 时，程序会读取 Shell 缓存路径或调用 `getcwd()` 系统调用，沿目录项（dentry）向 `/` 逐级回溯，拼出当前进程的绝对坐标。

先确认当前 Shell 所处的位置：

```bash
pwd
```{{exec}}

预期输出与观察要点：

~~~text
/root
~~~

默认以 `root` 登录后，工作目录位于管理员家目录 `/root`（普通用户则位于 `/home/<用户名>`）。我们还可以直接透视内核 `/proc` 伪文件系统中当前 Shell 进程（`$$` 代表当前 Shell 的 PID）暴露出的 `cwd` 符号链接，并与环境变量 `$PWD` 对照：

```bash
ls -ld /proc/$$/cwd
echo "$PWD"
```{{exec}}

预期输出（PID 数字随进程不同而变化）：

~~~text
lrwxrwxrwx    1 root     root             0 Dec 17 15:00 /proc/42/cwd -> /root
/root
~~~

看到 `/proc/<PID>/cwd -> /root`，你就亲眼验证了工作目录是挂在具体进程上的内核句柄。

## 逻辑路径与物理路径

如果通过软链接进入某个发布目录（例如 `/opt/app/current -> /opt/app/releases/v2.3`），Shell 维护的环境变量 `$PWD` 会保留软链接名（逻辑路径），而内核 `getcwd()` 返回的是解引用后的真实目录（物理路径）。

> 💡 **GNU/Linux 生产环境对照**：在 Bash / GNU coreutils 中，`pwd -L` 输出逻辑路径（默认），`pwd -P` 强制解析全部软链接并输出真实物理路径。线上排查蓝绿发布或挂载点时，敲一句 `pwd -P` 能立刻确认当前究竟落在哪个版本目录里。

## FHS 单根目录树速览

Linux 没有 Windows 的 `C:`、`D:` 盘符，所有磁盘、U 盘乃至内存伪文件系统都统一挂载在唯一根目录 `/` 之下：

~~~text
/
├── etc/        系统与服务配置（passwd、hosts、nginx/）
├── var/log/    运行期持续增长的日志与队列数据
├── bin/ sbin/  系统核心可执行二进制程序
├── root/       root 管理员家目录（普通用户在 /home/）
├── tmp/        所有人可写的临时目录（带 Sticky Bit 防互删）
└── proc/ sys/  内核态进程与硬件信息的内存视图（不占磁盘）
~~~

| 核心目录 | 线上排障第一反应 |
| :--- | :--- |
| `/etc` | 查服务配置、账号列表、域名解析 |
| `/var/log` | 查系统日志、Nginx/数据库报错与慢查询 |
| `/tmp` | 查临时锁文件、套接字与导出中间产物 |
| `/proc` `/sys` | 实时读进程句柄、内存指标与内核参数 |

> ⚠️ **脚本避坑**：自动化脚本被 `cron` 或 `systemd` 调起时，初始工作目录极少是脚本自身所在目录（`$(pwd)` 通常只是 `/` 或 `$HOME`）。切忌在脚本里裸写 `cat ./app.conf`，务必先显式 `cd` 到目标目录，或用标准 POSIX 写法 `SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)` 解析脚本自身所在目录，再通过 `"$SCRIPT_DIR/app.conf"` 定位同级配置。

> 🧠 **核心直觉**：工作目录属于每个进程独立的内核状态，既不是终端窗口的显示属性，也不会自动等于脚本文件所在的目录。
