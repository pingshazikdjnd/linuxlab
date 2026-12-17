本步演练文件与目录的复制（`cp`）和移动/重命名（`mv`），重点剖析两者在 inode 分配与原子性上的本质分野。

### `cp`：重新分配 Inode 与数据块

复制文件时，`cp` 会为目标路径创建一个**全新的 inode**，然后通过 `read()` / `write()` 循环（或现代内核的 `copy_file_range()` 零拷贝优化）把源文件内容逐块写入新空间。修改目标文件完全不会影响源文件。

常用关键选项：
- `-p`：保留原文件的权限位、修改时间等元数据（备份配置文件时强烈建议携带）。
- `-r`：递归复制整个目录树。
- `-a`：归档模式（保留软链接本身与尽可能多的元数据，备份目录树首选）。

先保留属性备份模板配置，再递归复制 `src` 目录：

```bash
cp -p /root/lab_ops/templates/base.conf /root/lab_ops/project/backup/base.conf.bak
cp -r /root/lab_ops/project/src /root/lab_ops/project/src_copy
```{{exec}}

预期输出：无报错输出即复制完成。

### `mv`：同分区 O(1) 原子 `rename()`

`mv` 同时承担“移动目录”和“原地重命名”两项任务。在底层，它存在两种截然不同的执行路径：

1. **同一文件系统内**：直接触发单次 `rename()` 系统调用。内核只修改目录项（dentry）的映射关系，**不复制任何数据块、不改变 inode 编号**。无论文件是 1 KB 还是 100 GB，耗时都是微秒级，而且具备**原子性**——并发读取该路径的进程要么看到旧文件，要么看到完整的新文件，绝不会读到写了一半的残缺内容。
2. **跨文件系统 / 跨挂载点**（例如从 `/tmp` tmpfs 移到 `/var` ext4）：内核 `rename()` 返回 `EXDEV`，`mv` 自动降级为“完整复制 + 删除源文件”，此时**不再具备原子性**。

将 `app.conf` 重命名为 `service.conf`，并用 `ls -li` 核验所有产物与 inode 编号：

```bash
mv /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/service.conf
ls -li /root/lab_ops/project/src /root/lab_ops/project/backup
```{{exec}}

预期输出（第一列 inode 编号因运行环境而异）：

~~~text
/root/lab_ops/project/backup:
total 4
   1204 -rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf.bak

/root/lab_ops/project/src:
total 0
   1202 -rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
   1203 -rw-r--r--    1 root     root             0 Dec 17 15:00 service.conf
~~~

> ✅ **线上原子热更新模式**：更新正在被 Nginx 或业务进程高频读取的配置文件时，不要直接用重定向覆盖原文件（`echo ... > app.conf` 会瞬间截断文件导致读到空内容）。标准做法是先在**同一目录**写入临时文件 `app.conf.tmp`，再执行 `mv app.conf.tmp app.conf`，利用同分区 `rename()` 实现零窗口切换。

> 💡 **GNU/Linux 生产环境对照**：GNU coreutils 的 `cp`/`mv` 支持 `-v`（显示详细过程）和 `--backup=numbered` 等扩展选项；BusyBox 的精简实现可能裁剪了 `-v` 等非核心参数，因此在受限容器中建议执行完后用 `ls -la` 复核结果。
