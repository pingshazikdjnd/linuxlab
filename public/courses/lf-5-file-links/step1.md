本步将在 `/root/lab_links` 中模拟生产环境最经典的蓝绿版本发布：用 `ln -s` 创建指向目录的符号链接（软链接），再将其无痛切换到新版本。

### 软链接的底层存储模型

符号链接（Symbolic Link，简称软链接）由 `symlink()` 系统调用创建。在文件系统里，它拥有**自己独立的 inode**，类型标志为 `l`，数据载荷不是文件内容，而仅仅是**一段记录目标路径的字符串**（比如 `/root/lab_links/releases/v1`，因此它的字节大小正好等于这段路径字符串的长度）。

当程序访问软链接时，VFS 在路径解析阶段自动解引用（`follow_link`）跳往目标路径；只有 `lstat()`、`ls -l`、`rm` 等专门操作链接本身的调用才会停在链接本体上。也正因如此：
- 软链接可以跨越不同硬盘分区/挂载点，也可以指向目录；
- 如果目标文件被删除或移动，软链接就会变成无法打开的**悬空链接（Dangling Symlink）**。

### 实战：目录软链接与版本切换

实验环境已在 `/root/lab_links/releases/` 下准备好了 `v1` 与 `v2` 两个发布版本。先创建 `current` 软链接指向 `v1`，用 `ls -ldi` 对比两者的 inode 编号并读取内容：

```bash
ln -s /root/lab_links/releases/v1 /root/lab_links/current
ls -ldi /root/lab_links/current /root/lab_links/releases/v1
cat /root/lab_links/current/app.txt
```{{exec}}

预期输出（inode 编号因运行环境而异，但两者**绝不相同**）：

~~~text
   1310 lrwxrwxrwx    1 root     root            27 Dec 17 15:00 /root/lab_links/current -> /root/lab_links/releases/v1
   1302 drwxr-xr-x    2 root     root            60 Dec 17 15:00 /root/lab_links/releases/v1
version=1.0
~~~

现在把线上入口 `current` 切换到 `v2`。注意：**当既有软链接指向目录时，如果只用 `ln -sf`，系统会解引用该目录并把新链接错建进 `v1/` 内部！** 必须加上 `-n`（no-dereference）将现有软链接当作普通条目直接替换：

```bash
ln -sfn /root/lab_links/releases/v2 /root/lab_links/current
ls -ld /root/lab_links/current
cat /root/lab_links/current/app.txt
```{{exec}}

预期输出：

~~~text
lrwxrwxrwx    1 root     root            27 Dec 17 15:00 /root/lab_links/current -> /root/lab_links/releases/v2
version=2.0
~~~

> ⚠️ **相对路径陷阱**：执行 `ln -s target link_path` 时，若 `target` 写成相对路径，内核是**相对于 `link_path` 所在目录**（而非你执行 `ln` 时的当前目录）去解析它的！在跨目录创建软链接时，优先使用绝对路径，或先 `cd` 到链接所在目录再建相对链接。

> ❌ **高危反模式 — 删除目录软链接时多敲斜杠**：删除指向目录的软链接时，务必执行 `rm /root/lab_links/current`（末尾**绝不带 `/`**）。一旦写成 `rm -rf /root/lab_links/current/`，末尾斜杠会触发目录解引用，直接把真实发布目录 `releases/v2` 里的全部业务文件删个精光！

> 💡 **GNU/Linux 生产环境对照**：在高并发线上发布中，`ln -sfn` 底层会先 `unlink()` 再 `symlink()`，存在微秒级的空窗。要实现严格零空窗的原子切换，生产脚本通常先建临时链接 `ln -s releases/v2 current.tmp`，再借助同分区原子 `mv -T current.tmp current`（GNU 选项 `-T`）通过单次 `rename()` 完成切换。
