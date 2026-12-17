软链接只是保存路径的“路标”，而硬链接（Hard Link）则直接触及 Linux 文件系统的基石——**Dentry 与 Inode 分离架构**。本步将亲手创建硬链接，并通过删除原文件名实证“文件名不是文件本身”。

### Dentry 与 Inode：文件名与实体的解耦

在 ext4、XFS、tmpfs 等典型 POSIX 文件系统中，一个文件被拆成两层存储：
- **Inode（索引节点）**：文件的“身份证 + 体检报告 + 数据块指针”，记录权限、属主、大小、时间戳、硬链接引用计数（`i_nlink`）以及指向真实磁盘块的指针，但**唯独不存文件名**。
- **Dentry（目录项）**：目录文件里的一条简单映射记录：`文件名 ──▶ Inode 编号`。

执行不带 `-s` 的 `ln` 时，底层调用 `link()` 系统调用，只是在目录里新增一条指向**同一个 Inode 编号**的目录项，并把该 Inode 的 `i_nlink` 加 1。两个文件名完全平等，不存在“谁是本体、谁是快捷方式”的主从关系。

### 实证：相同 Inode 与删除原名后的幸存

为 `/root/lab_links/origin.txt` 创建硬链接 `hard.txt`，用 `ls -li` 观察第一列（Inode 编号）和第三列（硬链接数）：

```bash
ln /root/lab_links/origin.txt /root/lab_links/hard.txt
ls -li /root/lab_links/origin.txt /root/lab_links/hard.txt
```{{exec}}

预期输出（两行第一列的 Inode 编号**完全一致**，链接数由 `1` 变为 `2`）：

~~~text
   1305 -rw-r--r--    2 root     root            14 Dec 17 15:00 /root/lab_links/hard.txt
   1305 -rw-r--r--    2 root     root            14 Dec 17 15:00 /root/lab_links/origin.txt
~~~

现在删除最初的 `origin.txt`，再检查 `hard.txt` 的状态与内容：

```bash
rm /root/lab_links/origin.txt
ls -li /root/lab_links/hard.txt
cat /root/lab_links/hard.txt
```{{exec}}

预期输出（链接数回落到 `1`，Inode 编号与数据毫发无损）：

~~~text
   1305 -rw-r--r--    1 root     root            14 Dec 17 15:00 /root/lab_links/hard.txt
original data
~~~

这印证了 Linux 空间回收的底层法则：`rm` 调用的 `unlink()` 只是抹掉一个目录项并将 `i_nlink` 减 1；只有当 `i_nlink == 0` **且**没有任何进程打开该文件时，内核才会释放该 Inode 及其磁盘数据块。

### 软链接 vs 硬链接核心对照

| 维度 | 软链接 (`ln -s`) | 硬链接 (`ln`) |
| :--- | :--- | :--- |
| Inode 编号 | 独立新 Inode | 与原文件完全相同 |
| 跨文件系统 / 分区 | 支持 | **不支持**（各挂载点 Inode 表独立） |
| 链接目录 | 支持 | **禁止**（防止目录树形成环路破坏遍历） |
| 删除原文件后 | 变为悬空死链 | 数据不受影响，直到最后一个链接被删 |
| 典型生产场景 | 蓝绿发布、`/etc/nginx/sites-enabled`、多版本二进制切换 | `rsync --link-dest` 零拷贝增量快照、容器镜像层去重 |

> ❌ **认知反模式 — 把硬链接当成备份**：修改 `hard.txt` 的内容会立刻同步反映在 `origin.txt` 上，因为它们指向的是同一批物理数据块。需要独立副本时，请使用 `cp` 而非 `ln`。
