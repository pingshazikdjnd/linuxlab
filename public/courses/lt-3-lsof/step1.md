> ⚠️ **环境适配说明**：BusyBox 1.21.1 内置了极简版 `lsof`，它**会忽略所有命令行参数**（不支持 `-i :80`、`-p`、`+L1` 等过滤选项），直接遍历 `/proc/<pid>/fd/*` 输出「`PID  可执行文件  目标路径`」。因此本机通过 `lsof | head`、`lsof | grep` 和直读 `/proc/$$/fd` 完整实操底层原理，并在下方对照生产完整版 `lsof`。

## 内核原理解密：文件描述符（FD）与双引用计数

在 Unix / Linux 设计中，“一切皆文件”——普通文件、目录、管道、终端设备、甚至 TCP/UDP 套接字，在进程视角下都是一个非负整数的**文件描述符（File Descriptor, FD）**。

理解磁盘“**文件删了但空间没释放**”这一经典线上悬案，只需记住内核对每个 `inode` 维护的**两个计数器**：
1. **`i_nlink`（硬链接计数）**：有多少个目录项（文件名）指向该 inode。执行 `rm` 只是把 `i_nlink` 减 1。
2. **`i_count`（内存打开引用计数）**：当前有多少个进程正通过 FD 打开着该 inode。

**内核铁律**：只有当 **`i_nlink == 0` 且 `i_count == 0`** 同时满足时，文件系统才会真正释放该文件占用的数据块和 inode！只要有一个进程还握着 FD 不放，文件就会变成“幽灵文件（`deleted`）”，`du` 统计不到它，但 `df` 依然满红！

## 实操一：窥探全机打开句柄与当前 Shell 的 `/proc/$$/fd`

先用 `lsof | head -n 15` 观察虚拟机中各进程正在持有的文件句柄：

```bash
lsof | head -n 15
```{{exec}}

**预期输出与观察要点**：
- BusyBox `lsof` 的三列分别是：`进程 PID`、`进程镜像路径（如 /bin/busybox）`、`FD 指向的真实文件或设备路径（如 /dev/console、/dev/ttyS0）`。

接着直接查看当前 Shell 进程（`$$` 代表当前 Shell 的 PID）在 `/proc` 中的文件描述符表：

```bash
ls -l /proc/$$/fd
```{{exec}}

**预期输出与观察要点**：
- 你会看到至少 3 条指向 `/dev/ttyS0` 的符号链接：
  - `0`：标准输入（stdin）
  - `1`：标准输出（stdout）
  - `2`：标准错误（stderr）
- `lsof` 并没有什么魔法，它在内核态之下正是逐一扫描 `/proc/<pid>/fd/`（以及 `/proc/<pid>/maps`、`cwd`）来拼出全局占用视图的。

## 实操二：亲手复现「已删除但空间未释放」故障

下面用当前 Shell 打开文件描述符 `3` 指向 `/root/lsof_lab/ghost.log`，随即 `rm` 删除它，再用 `lsof | grep ghost` 现场捉鬼：

```bash
exec 3>/root/lsof_lab/ghost.log
rm /root/lsof_lab/ghost.log
lsof | grep ghost
```{{exec}}

**预期输出与观察要点**：
- 虽然 `ls /root/lsof_lab` 已经看不到 `ghost.log`，但 `lsof | grep ghost` 依然赫然打印出当前 Shell PID 持有：
  `/root/lsof_lab/ghost.log (deleted)`！
- 这意味着 `i_nlink` 已归零，但 `i_count` 仍为 1——在真实生产中，如果它是 80 GB 的应用日志，这 80 GB 磁盘空间此时仍被牢牢锁死。

现在关闭 FD `3`（让 `i_count` 归零），观察幽灵句柄彻底消失：

```bash
exec 3>&-
lsof | grep ghost || echo "句柄已彻底释放"
```{{exec}}

**预期输出与观察要点**：
- 输出 `句柄已彻底释放`。真实线上遇到此类问题，标准解法是：**优雅重启/重载该进程**（如 `nginx -s reopen`）；若核心业务绝对不能重启，也可用极客急救手段直接截断内核句柄（`: > /proc/<PID>/fd/<FD>`）先救回磁盘空间。

> 💡 **GNU/Linux 生产环境对照**：完整版 `lsof` 是全能排障利器，线上最高频的 4 条指令：
> ```bash
> lsof -i :80 -P -n          # 查 80 端口被谁占用（-P 禁用端口名解析，-n 禁用 DNS 反向解析，避免卡顿！）
> lsof -iTCP -sTCP:LISTEN -Pn # 列出所有正在监听的 TCP 服务（也可用更轻量的 ss -tulnp）
> lsof +L1                   # 直接揪出所有链接数 < 1（已删除但仍被占用）的幽灵文件
> lsof -p <PID>              # 查看指定进程打开的全部文件、动态库与网络连接
> ```
> （注：在本虚拟机中若需查监听端口，可使用内置的 `netstat -tuln`。）
