> ⚠️ **环境适配说明**：BusyBox 1.21.1 内置极简版 `lsof`，会忽略所有命令行参数（不支持 `-i :80`、`-p`、`+L1` 等选项），直接遍历 `/proc/<pid>/fd/*` 输出「`PID  可执行文件  目标路径`」。本机通过 `lsof | head`、`lsof | grep` 与直读 `/proc/$$/fd` 完整复现内核机理，并在文末对照生产完整版 `lsof`。

## 凌晨告警现场：刚删掉 80 GB 日志，为什么 `df -h` 依然 100%？

凌晨 02:45，告警群炸出 **`[P0] prod-order-02 /var 分区使用率 100%`**。值班同学紧急登机，看到 `catalina.out` 膨胀到 80 GB，反手一个 `rm -f` 删完以为大功告成——结果一敲 `df -h`，使用率纹丝不动还是 `100%`，而 `du -sh /var/*` 汇总加起来却不到 5 GB！

`df` 满红、`du` 很空，这是 Linux 运维最经典的“幽灵文件（deleted）”悬案。其根因藏在内核从**进程 FD 表 → 内核 File Table → Inode 双引用计数**的三级链路中：

~~~text
  用户态进程 A                         内核空间 (VFS)                          磁盘文件系统
┌────────────────┐              ┌─────────────────────────┐             ┌────────────────────────┐
│ 进程 FD 表      │              │  Open File Table        │             │  Inode #88412          │
│ 0 -> /dev/ttyS0│              │  (struct file)          │             │  ┌──────────────────┐  │
│ 1 -> /dev/ttyS0│              │  - 读写偏移量 f_pos      │             │  │ i_nlink = 1 -> 0 │◀─┼── rm 仅删目录项!
│ 3 ─────────────┼─────────────▶│  - 打开标志 O_APPEND     ├────────────▶│  │ i_count = 1 (>0) │  │
└────────────────┘              └─────────────────────────┘             │  └──────────────────┘  │
                                                                        │  数据块 80 GB [仍被锁定] │
                                                                        └────────────────────────┘
                                                                                     │
         ┌───────────────────────────────────────────────────────────────────────────┘
         ▼  内核回收铁律：仅当 i_nlink == 0 且 i_count == 0 同时成立，才真正归还数据块!
   [ df 满红但 du 很小 ]
         │
         ▼  捉鬼定位：lsof +L1  或  lsof | grep deleted
   ┌─────┴──────────────────────────────────────────────────┐
   ▼ 业务允许重载（首选）                                     ▼ 核心进程严禁重启（极客急救）
   重载日志句柄 / 优雅重启进程                                直接截断内核句柄（立即释放 80 GB）
   (如 nginx -s reopen / systemctl reload)                  : > /proc/<PID>/fd/<FD>
~~~

在 Unix/Linux “一切皆文件”模型下，普通文件、目录、管道、终端乃至 TCP/UDP 套接字，在进程视角下都是一个非负整数的**文件描述符（File Descriptor, FD）**。内核为每个 `inode` 同时维护两把锁：
1. **`i_nlink`（磁盘硬链接计数）**：有多少个目录项（文件名）指向该 `inode`。执行 `rm` 只是解除目录项并把 `i_nlink` 减 1。
2. **`i_count`（内存打开引用计数）**：当前有多少个进程正通过打开的 FD 指向该 `inode`。

只要还有任意进程握着句柄不放（`i_count > 0`），哪怕 `i_nlink` 归零，内核也绝不会回收数据块——文件就变成了 `du` 看不见、`df` 却算得一清二楚的 `(deleted)` 幽灵。

## 实操一：窥探全机打开句柄与当前 Shell 的 `/proc/$$/fd`

先用 `lsof | head -n 15` 观察当前虚拟机里各进程正持有的文件句柄：

```bash
lsof | head -n 15
```{{exec}}

**预期输出与观察要点**：
- BusyBox `lsof` 的三列依次为：`进程 PID`、`进程镜像路径（如 /bin/busybox）`、`FD 指向的真实文件或设备路径（如 /dev/console、/dev/ttyS0）`。

接着直接读取当前 Shell 进程（`$$` 代表当前 Shell 的 PID）在 `/proc` 中的文件描述符表，拆穿 `lsof` 的底层真相：

```bash
ls -l /proc/$$/fd
```{{exec}}

**预期输出与观察要点**：
- 你会看到至少 3 条指向 `/dev/ttyS0` 的内核符号链接：
  - `0`：标准输入（stdin）
  - `1`：标准输出（stdout）
  - `2`：标准错误（stderr）
- `lsof` 没有任何黑魔法——它在底层正是遍历 `/proc/<pid>/fd/`（完整版还会扫描 `/proc/<pid>/maps`、`cwd` 与网络套接字 inode）来拼装全局句柄视图。

## 实操二：在真机亲手复现并消灭「已删未释放」幽灵文件

下面用当前 Shell 打开文件描述符 `3` 指向 `/root/lsof_lab/ghost.log`，随即 `rm` 删掉文件名，再用 `lsof | grep ghost` 现场捉鬼：

```bash
exec 3>/root/lsof_lab/ghost.log
rm /root/lsof_lab/ghost.log
lsof | grep ghost
```{{exec}}

**预期输出与观察要点**：
- 此时目录 `/root/lsof_lab` 里已查无 `ghost.log`，但 `lsof | grep ghost` 仍赫然打印出当前 Shell PID 持有：
  `/root/lsof_lab/ghost.log (deleted)`。
- 这正是 `i_nlink == 0` 但 `i_count == 1` 的活体现场——如果它对应线上 80 GB 业务日志，这 80 GB 磁盘空间此时仍被牢牢锁死。

现在关闭 FD `3`（迫使 `i_count` 归零），观察幽灵句柄彻底释放：

```bash
exec 3>&-
lsof | grep ghost || echo "句柄已彻底释放"
```{{exec}}

**预期输出与观察要点**：
- 输出 `句柄已彻底释放`。
- **线上止血双方案**：优先优雅重载进程让它关闭旧 FD 重开新文件（如 `nginx -s reopen`）；若核心数据库或交易进程绝对不能重启，也可用极客急救指令 `: > /proc/<PID>/fd/<FD>` 直接把该匿名 inode 截断为 0 字节，瞬间救回磁盘空间。

> 💡 **GNU/Linux 生产环境对照**：完整版 `lsof` 是全能排障瑞士军刀，线上最高频的 4 条指令（务必加 `-P -n` 防止卡死）：
> ~~~bash
> lsof -i :80 -P -n           # 查 80 端口被谁占用（-P 禁端口名翻译，-n 禁慢速 DNS 反查）
> lsof -iTCP -sTCP:LISTEN -Pn # 列出全部正在监听的 TCP 服务（高并发机更推荐 ss -tulnp）
> lsof +L1                    # 直接揪出所有链接数 < 1（已删仍被占用）的幽灵文件
> lsof -p <PID>               # 查看指定进程打开的全部文件、动态库与 TCP/UDP 连接
> ~~~
> （注：在本精简虚拟机中排查监听端口，可使用内置的 `netstat -tuln`。）

<details class="micro-quiz">
<summary>🤔 现场微思考：生产机核心支付服务日志被误删成 <code>(deleted)</code> 锁死了 120 GB，业务高峰期严禁重启服务。有人提出“用 <code>kill -9</code> 杀掉再拉起”或“执行 <code>: &gt; /proc/&lt;PID&gt;/fd/&lt;FD&gt;</code> 截断”，你会选哪种？为什么？</summary>

高峰期必须首选 **`: > /proc/<PID>/fd/<FD>` 原地截断止血**（前提是先核对目标确实是日志文件而非数据文件）。Linux 允许通过 `/proc/<PID>/fd/<FD>` 符号链接直接访问已删文件的底层 `inode`，重定向截断会立即将文件长度归零并释放 120 GB 磁盘块，且完全不中断线上交易；而 `kill -9` 会导致在途支付请求直接断连甚至账务不一致。止血后再在低峰期滚动重启进程并补齐 `logrotate` 规范，避免问题复发。

</details>

> 🧠 **核心直觉**：`rm` 只减目录硬链接 `i_nlink`，只有同时让进程关闭 FD 使 `i_count` 归零，内核才会真正把磁盘块还给 `df`。
