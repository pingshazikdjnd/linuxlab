线上服务正每秒读取几百次 `app.conf`，有人图省事直接敲 `echo ... > app.conf` 覆写配置，结果文件在写入瞬间被截断成 0 字节，并发请求瞬间大面积报错——为什么资深工程师上线配置时，宁愿多写一个临时文件再用 `mv` 替换？

## `cp`：重新分配 Inode 与数据块

复制文件时，`cp` 会向文件系统申请一个**全新的 inode**，再通过 `read()` / `write()` 循环（或现代内核的 `copy_file_range()` 零拷贝优化）把源文件数据块完整拷贝过去。之后无论怎么改动目标文件，源文件都纹丝不动。

常用关键选项：
- `-p`：保留原文件的权限位、修改时间等元数据（备份配置必带）；
- `-r`：递归复制整个目录树；
- `-a`：归档模式（保留软链接本身及尽可能多的元数据，整目录备份首选）。

先保留元数据备份模板配置，再递归复制 `src` 目录：

```bash
cp -p /root/lab_ops/templates/base.conf /root/lab_ops/project/backup/base.conf.bak
cp -r /root/lab_ops/project/src /root/lab_ops/project/src_copy
```{{exec}}

预期输出与观察要点：无报错即复制成功。

## `mv`：同分区 `O(1)` 原子 `rename()`

`mv` 同时干着“移动位置”和“原地重命名”两件事，但它在底层存在两条截然不同的执行路径：

~~~text
cp a b             ──▶ 分配新 Inode ──▶ 逐块拷贝全部数据（耗时随体积线性增长）

mv a b (同一挂载点) ──▶ 单次 rename() ──▶ 仅修改目录项指针，Inode 不变（微秒级、严格原子）

mv a b (跨挂载点)   ──▶ rename() 返回 EXDEV ──▶ 降级为「完整复制 + 删除源文件」（非原子！）
~~~

在同一文件系统内，哪怕文件有 100 GB，`mv` 也只是在目录里改一条名字映射——耗时微秒级，且并发读取该路径的进程**要么看到完整的旧文件，要么看到完整的新文件**，绝不会撞见写了一半的残缺内容。

将 `app.conf` 重命名为 `service.conf`，并用 `ls -li` 核验所有产物与第一列的 inode 编号：

```bash
mv /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/service.conf
ls -li /root/lab_ops/project/src /root/lab_ops/project/backup
```{{exec}}

预期输出与观察要点（第一列 inode 编号因运行环境而异）：

~~~text
/root/lab_ops/project/backup:
total 4
   1204 -rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf.bak

/root/lab_ops/project/src:
total 0
   1202 -rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
   1203 -rw-r--r--    1 root     root             0 Dec 17 15:00 service.conf
~~~

核对目录结果：`backup/` 里多出了保留原始时间戳与大小的 `base.conf.bak`，`src/` 里 `app.conf` 已经变成 `service.conf`。

> ✅ **线上原子热更新模式**：更新 Nginx 或业务进程正在高频读取的配置时，严禁直接重定向覆盖原文件。标准姿势是在**同一目录**先写完临时文件 `app.conf.tmp`，再执行 `mv app.conf.tmp app.conf`，借同分区 `rename()` 实现零窗口切换。

> 💡 **GNU/Linux 生产环境对照**：GNU coreutils 的 `cp`/`mv` 支持 `-v`（逐条打印操作过程）与 `--backup=numbered` 等扩展选项；BusyBox 等精简环境常会裁剪非核心开关，操作完顺手用 `ls -la` 复核结果是最稳妥的习惯。

> 🧠 **核心直觉**：`cp` 复制的是数据块，`mv` 在同分区改的只是目录门牌号；想要线上零撕裂热更文件，永远先在同目录落盘临时文件再 `mv`。
