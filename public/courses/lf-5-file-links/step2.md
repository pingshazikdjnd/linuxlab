面试与线上排障中最反直觉的现象之一：把原始文件 `origin.txt` 直接 `rm` 删掉之后，它的硬链接 `hard.txt` 居然完好无损，内容一字不差——原文件明明没了，数据凭什么还在？答案藏在 Linux 文件系统最底层的「文件名与实体解耦」设计里。

## Dentry 与 Inode：文件名与实体的解耦

在 ext4、XFS、tmpfs 等 POSIX 文件系统中，一个“文件”被彻底拆成两层存储：
- **Inode（索引节点）**：文件真正的身份证与元数据档案，记录权限、属主、字节大小、时间戳、硬链接计数（`i_nlink`）以及指向磁盘数据块的指针，但**唯独不存文件名**；
- **Dentry（目录项）**：目录文件里的一条映射表记录：`文件名 ──▶ Inode 编号`。

把硬链接与上一步的软链接放到同一张底层结构图里，本质差异瞬间清晰：

~~~text
【硬链接 ln】共享同一个 Inode，两个文件名完全平等（i_nlink = 2）：
  dentry: origin.txt ──┐
                       ├──▶ [ Inode #1305 | i_nlink=2 ] ──▶ 物理数据块 ("original data")
  dentry: hard.txt   ──┘

【软链接 ln -s】各自独立 Inode，只保存一段目标路径字符串：
  dentry: current    ──▶ [ Inode #1310 | type=l ] ──(路径字符串)──▶ releases/v2 ──▶ [ Inode #1303 ]
~~~

不带 `-s` 的 `ln` 底层调用 `link()` 系统调用，只是在目录里新增一条指向**同一个 Inode 编号**的目录项，并把该 Inode 的 `i_nlink` 加 1。两个文件名完全平权，不存在“谁是本体、谁是快捷方式”的主从之分。

## 实证：相同 Inode 与删除原名后的幸存

为 `/root/lab_links/origin.txt` 创建硬链接 `hard.txt`，用 `ls -li` 紧盯第一列（Inode 编号）与第三列（硬链接引用计数）：

```bash
ln /root/lab_links/origin.txt /root/lab_links/hard.txt
ls -li /root/lab_links/origin.txt /root/lab_links/hard.txt
```{{exec}}

**预期输出与观察要点**（两行第一列的 Inode 编号**完全一致**，链接计数从 `1` 涨到 `2`）：

~~~text
   1305 -rw-r--r--    2 root     root            14 Dec 17 15:00 /root/lab_links/hard.txt
   1305 -rw-r--r--    2 root     root            14 Dec 17 15:00 /root/lab_links/origin.txt
~~~

现在直接删除最初的 `origin.txt`，再复查 `hard.txt` 的元数据与数据内容：

```bash
rm /root/lab_links/origin.txt
ls -li /root/lab_links/hard.txt
cat /root/lab_links/hard.txt
```{{exec}}

**预期输出与观察要点**（链接计数回落到 `1`，Inode 编号与内容毫发无损）：

~~~text
   1305 -rw-r--r--    1 root     root            14 Dec 17 15:00 /root/lab_links/hard.txt
original data
~~~

这印证了 Linux 磁盘空间回收的底层法则：`rm` 触发的 `unlink()` 只是摘掉一个目录项并把 `i_nlink` 减 1；只有当 `i_nlink == 0` **且**没有任何进程打开该文件的句柄时，内核才会真正回收该 Inode 与底层磁盘块。

## 软链接 vs 硬链接核心对照

| 维度 | 软链接 (`ln -s`) | 硬链接 (`ln`) |
| :--- | :--- | :--- |
| Inode 编号 | 独立新 Inode | 与原文件完全相同 |
| 跨文件系统 / 分区 | 支持 | **不支持**（各挂载点 Inode 编号表独立） |
| 链接目录 | 支持 | **禁止**（防止目录树成环破坏遍历） |
| 删除原文件后 | 沦为悬空死链 | 数据完好无损，直到最后一个链接被删 |
| 典型生产场景 | 蓝绿发布、`/etc/nginx/sites-enabled`、多版本命令切换 | `rsync --link-dest` 零拷贝增量快照、容器镜像层去重 |

> ❌ **认知反模式 — 把硬链接当成备份**：修改 `hard.txt` 的内容会立刻同步反映在 `origin.txt` 上，因为它们指向的就是同一批物理磁盘块。需要相互隔离的独立副本时，请用 `cp` 而不是 `ln`。

<details class="micro-quiz">
<summary>🤔 现场微思考：为什么 Linux 既禁止普通用户给目录创建硬链接，也不允许普通文件的硬链接跨越不同磁盘分区？</summary>

两条铁律都直接由 Inode 与树形拓扑结构决定。第一，每个挂载点（文件系统）维护各自独立的 Inode 编号空间，不同分区里的两个文件可能恰好拥有相同 Inode 号，因此目录项无法跨分区直接引用外部 Inode；第二，如果允许给目录建硬链接，目录树就可能出现环路（子目录指回祖先目录），会导致 `find`/`du` 无限死循环，也破坏了每个目录唯一父目录 `..` 的语义。

</details>

> 🧠 **核心直觉**：文件名只是指向 Inode 的目录门牌号；硬链接是给同一栋房子多挂一块门牌，只有所有门牌都摘掉且屋内无人（无打开句柄），房子才会被拆除。
