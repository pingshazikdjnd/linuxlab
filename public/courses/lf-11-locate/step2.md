当你在终端敲下 `ls`、`cd` 或 `python` 时，Shell 究竟从磁盘哪个角落把它找出来执行？如果系统里同时装了多个版本的同名工具，谁会胜出？本步实操 `which`、`type`、`command -v` 与 `$PATH` 检索机制，并对照完整发行版中的 `whereis`。

### Shell 命令解析的四级优先级

当你输入一个**不包含 `/`** 的命令名时，POSIX Shell 严格按以下顺序查找，命中即停：

~~~text
1. Shell 别名（alias）
2. Shell 关键字与自定义函数（function）
3. Shell 内建命令（builtin，例如 cd、pwd、export）
4. 按从左到右顺序扫描环境变量 $PATH 中的目录，找首个可执行文件
~~~

（在 Bash 中，第 4 步命中的外部命令路径还会被缓存进进程内的 **`hash` 哈希表**，避免重复扫描 `$PATH`；如果你刚移动了某二进制文件却报 `No such file or directory`，执行 `hash -r` 清空缓存即可。）

### 实战：探测 `$PATH`、多合一软链接与内建命令

先查看当前终端的 `$PATH` 搜索顺序，并用 `which` 定位常用命令的落盘位置：

```bash
echo "$PATH"
which ls sh grep
```{{exec}}

预期输出：

~~~text
/sbin:/usr/sbin:/bin:/usr/bin
/bin/ls
/bin/sh
/bin/grep
~~~

别轻易停在 `which` 的表面输出——用 `ls -l $(which ls)` 追踪它的真实面目，再用 `type` 和 POSIX 标准的 `command -v` 观察内建命令与外部二进制的区别：

```bash
ls -l $(which ls)
type cd ls
command -v tar
```{{exec}}

预期输出：

~~~text
lrwxrwxrwx    1 root     root             7 ... /bin/ls -> busybox
cd is a shell builtin
ls is /bin/ls
/bin/tar
~~~

第一行揭示了嵌入式/容器 Linux 的经典架构：本机的 `/bin/ls` 其实是一个指向多合一可执行文件 `busybox` 的软链接，`busybox` 根据启动时 `argv[0]` 的名字决定扮演 `ls`、`grep` 还是 `tar`！而 `cd` 是 Shell 内建命令，用 `which cd` 查不到外部路径，只有 `type` 和 `command -v` 能给出准确答案。

再体验 `$PATH` **从左到右优先命中**的机制：仅对单条命令临时把 `/root/lab_locate/bin_mock` 塞到 `$PATH` 最前面，让 `which` 定位到实验自定义脚本 `mytool`（不影响当前 Shell 的全局 `$PATH`）：

```bash
PATH="/root/lab_locate/bin_mock:$PATH" which mytool
```{{exec}}

预期输出：

~~~text
/root/lab_locate/bin_mock/mytool
~~~

### `which`、`command -v`、`type` 与 `whereis` 全景对照

| 工具 | 来源 | 查找机制 | 适用场景 |
| :--- | :--- | :--- | :--- |
| `which` | 外部命令 | 扫描 `$PATH` 返回首个可执行文件 | 交互式快速定位二进制路径 |
| `command -v` | **POSIX Shell 内建** | 遵循 Shell 真实解析顺序（支持内建/别名/函数/PATH） | **编写跨平台 Shell 脚本检查依赖是否存在（首选！）** |
| `type` | Shell 内建 | 人类可读地说明命令属于 alias / builtin / 外部路径 | 排查“为什么命令行为不对”（是否被 alias 劫持） |
| `whereis` | `util-linux` 外部命令 | **不看 `$PATH`**，扫描硬编码的系统标准目录 | 在完整发行版中一次找齐二进制、源码与 `man` 手册位置 |

> 💡 **GNU/Linux 生产环境对照**：在 Ubuntu/RHEL 上运行 `whereis -b python3` 可以无视当前用户被改乱的 `$PATH`，直接从系统标准路径定位程序与手册页（本机精简镜像未安装 `whereis`）。在编写可移植部署脚本检查依赖时，推荐 POSIX 写法：
> ~~~bash
> command -v docker >/dev/null 2>&1 || { echo "缺少 docker"; exit 1; }
> ~~~

### 生产环境关于 `$PATH` 的三大避坑要点

1. **Cron 定时任务的极简 `$PATH`**：`crontab` 执行时的默认 `$PATH` 通常只有 `/usr/bin:/bin`，不包含 `/usr/local/bin` 或 `/sbin`。因此“手动敲脚本正常、放进 Cron 就 `command not found`”极其常见——务必在脚本顶部显式声明 `PATH=...` 或直接写死绝对路径。
2. **绝不要把当前目录 `.` 放到 `$PATH` 开头**：如果 `PATH=".:$PATH"`，一旦你 `cd` 进 `/tmp` 等公共目录执行 `ls`，攻击者预先留在 `/tmp/ls` 的恶意脚本就会抢在 `/bin/ls` 之前被你以当前身份（甚至是 `root`）执行！
3. **追踪软链接真相**：排查 Python / Java 多版本冲突时，拿到 `which python` 后务必紧跟 `ls -l $(which python)`（或 GNU 下的 `readlink -f $(which python)`），确认它最终指向的是哪一个真实版本。
