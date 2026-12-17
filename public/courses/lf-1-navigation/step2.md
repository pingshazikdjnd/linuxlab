确认自身坐标后，下一步是查看目录中的文件与元数据。本步已自动初始化 `/root/lab_nav` 实验目录，我们将用 `ls` 透视普通文件、隐藏文件与目录本身的属性，并理解其底层 I/O 代价。

### `ls` 背后的系统调用差异

单纯执行 `ls` 时，程序只需调用 `opendir()` 和 `readdir()` 读取目录数据块中的**目录项（dentry）**，就能拿到文件名列表，速度极快。

一旦加上 `-l`（长格式），`ls` 必须对目录里的**每一个文件名**额外发起一次 `lstat()` 系统调用，去读取对应的 **inode** 元数据（权限、硬链接数、属主、字节大小、修改时间）。当某个异常目录堆积了上百万个小文件时，`ls -l` 会瞬间打满磁盘随机读 I/O 并长时间卡死。

先浏览实验目录的顶层内容：

```bash
ls /root/lab_nav
```{{exec}}

预期输出：

~~~text
configs  logs     scripts
~~~

### 隐藏文件与 POSIX 短选项组合

在类 Unix 系统中，以英文句点 `.` 开头的文件默认不会出现在 `ls` 输出中，这类文件常用于存放环境密钥（`.env`）、Shell 配置（`.profile`）或工具元数据（`.git`）。

POSIX 规范约定短选项以单横杠 `-` 引导，且支持合并书写：`-l -a` 等价于 `-la` 或 `-al`。用 `-la` 检查 `configs` 目录：

```bash
ls -la /root/lab_nav/configs
```{{exec}}

预期输出：

~~~text
total 16
drwxr-xr-x    2 root     root            80 Dec 17 15:00 .
drwxr-xr-x    5 root     root           100 Dec 17 15:00 ..
-rw-r--r--    1 root     root            20 Dec 17 15:00 .env
-rw-r--r--    1 root     root            19 Dec 17 15:00 app.conf
~~~

观察结果中的两类特殊条目：
- `.` 表示当前目录自身，`..` 表示上一级父目录。
- `.env` 平时不可见，只有加上 `-a` 才会显形。

再尝试组合 `-lh`（人类可读单位）与 `-ld`（查看目录本身而非展开其内部条目）：

```bash
ls -lh /root/lab_nav/logs
ls -ld /root/lab_nav
```{{exec}}

预期输出：

~~~text
total 4
-rw-r--r--    1 root     root            15 Dec 17 15:00 boot.log
drwxr-xr-x    5 root     root           100 Dec 17 15:00 /root/lab_nav
~~~

> 💡 **GNU/Linux 生产环境对照**：双横杠长选项（如 `ls --all`、`ls --human-readable`、`ls -lt --full-time`）属于 **GNU 扩展**，不属于 POSIX 标准。本机 BusyBox `ls` 仅支持短选项（`-a`、`-l`、`-h`、`-d`、`-t`、`-r`、`-S`）；在生产服务器排查最新日志时常用 `ls -lhtr`（按修改时间逆序，最新文件落在最底部方便一眼看到）。

> ❌ **高危脚本反模式**：永远不要在 Shell 脚本中写 `for f in $(ls /some/dir)`。`ls` 输出面向终端阅读而非机器解析，一旦文件名包含空格、换行或通配符，`$(ls)` 触发的分词与路径展开会直接把一个文件名拆成多个错误参数。请改用 Shell 通配符 `for f in /some/dir/*` 或 `find`。
