明明刚把新版 `python` 或自研脚本放进 `/usr/local/bin`，一执行却还是旧版本；或者手动跑得飞起的运维脚本一丢进 `crontab`，立刻报 `command not found`——九成“命令跑偏或失踪”的线上悬案，根源都藏在 Shell 四级命令解析链与 `$PATH` 的查找顺序里。

## Shell 命令解析的四级优先级

当你输入一个**不包含 `/`** 的命令名时，POSIX Shell 严格按以下顺序查找，命中即停：

~~~text
1. Shell 别名（alias）
2. Shell 关键字与自定义函数（function）
3. Shell 内建命令（builtin，例如 cd、pwd、export）
4. 按从左到右顺序扫描环境变量 $PATH 中的目录，找首个可执行文件
~~~

（在 Bash 中，第 4 步命中的外部命令路径还会被缓存进进程内的 **`hash` 哈希表**，避免重复扫描 `$PATH`；如果你刚移动了某二进制文件却报 `No such file or directory`，执行 `hash -r` 清空缓存即可。）

## 实战：探测 `$PATH`、多合一软链接与内建命令

先查看当前终端的 `$PATH` 搜索顺序，并用 `which` 定位常用命令的落盘位置：

```bash
echo "$PATH"
which ls sh grep
```{{exec}}

**预期输出与观察要点**：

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

**预期输出与观察要点**：

~~~text
lrwxrwxrwx    1 root     root             7 ... /bin/ls -> busybox
cd is a shell builtin
ls is /bin/ls
/bin/tar
~~~

- 第一行揭示了嵌入式与精简容器 Linux 的经典架构：本机的 `/bin/ls` 其实是指向多合一可执行文件 `busybox` 的软链接，`busybox` 启动时读取 `argv[0]` 的名字来决定扮演 `ls`、`grep` 还是 `tar`；
- `cd` 是必须修改当前 Shell 进程工作目录的内建命令，用外部工具 `which cd` 往往查不到准确结果，只有 `type` 和 `command -v` 能给出权威答案。

再体验 `$PATH` **从左到右优先命中**的机制：仅对单条命令临时把 `/root/lab_locate/bin_mock` 塞到 `$PATH` 最前面，让 `which` 定位到实验自定义脚本 `mytool`（不影响当前 Shell 的全局 `$PATH`）：

```bash
PATH="/root/lab_locate/bin_mock:$PATH" which mytool
```{{exec}}

**预期输出与观察要点**：

~~~text
/root/lab_locate/bin_mock/mytool
~~~

- 这种 `VAR=val cmd` 前缀赋值写法只会临时作用于该子进程，执行完后当前 Shell 的 `$PATH` 保持干净，是线上灰度测试新版本二进制的常用手法。

## `which`、`command -v`、`type` 与 `whereis` 全景对照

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

## 生产环境关于 `$PATH` 的三大避坑要点

1. **Cron 定时任务的极简 `$PATH`**：`crontab` 执行时的默认 `$PATH` 通常只有 `/usr/bin:/bin`，不包含 `/usr/local/bin` 或 `/sbin`。因此“手动敲脚本正常、放进 Cron 就 `command not found`”极其常见——务必在脚本顶部显式声明 `PATH=...` 或直接写死绝对路径。
2. **绝不要把当前目录 `.` 放到 `$PATH` 开头**：如果 `PATH=".:$PATH"`，一旦你 `cd` 进 `/tmp` 等公共目录执行 `ls`，攻击者预先留在 `/tmp/ls` 的恶意脚本就会抢在 `/bin/ls` 之前被你以当前身份（甚至是 `root`）执行！
3. **追踪软链接真相**：排查 Python / Java 多版本冲突时，拿到 `which python` 后务必紧跟 `ls -l $(which python)`（或 GNU 下的 `readlink -f $(which python)`），确认它最终指向的是哪一个真实版本。

> 🧠 **核心直觉**：Shell 按“别名 → 函数 → 内建 → `$PATH` 从左到右”逐级命中即停；排查命令跑偏用 `type` 看全貌，脚本检测依赖认准 POSIX 内建的 `command -v`。

<details class="micro-quiz">
<summary>🤔 现场微思考：在 Bash 服务器上把 <code>/usr/bin/mytool</code> 挪到 <code>/usr/local/bin/mytool</code> 后，明明两个目录都在 <code>$PATH</code> 里，再次敲 <code>mytool</code> 为什么还会报 <code>No such file or directory</code>？</summary>

因为 Bash 为避免每次执行命令都重复扫描 `$PATH`，会把之前查到的外部命令路径缓存在当前会话的 **`hash` 表**里。文件被挪走后，Shell 依然直接去敲旧路径 `/usr/bin/mytool` 导致报错。在当前终端执行 `hash -r` 清空路径缓存后，Shell 才会重新遍历 `$PATH` 并正确命中 `/usr/local/bin/mytool`。

</details>
