改配置文件之前，老手通常都有个肌肉记忆：先顺手复制一份 `.bak` 备份，万一改坏还能秒级还原；整理项目时，也经常要把整个文件夹拷贝一份，或者给文件换个更清楚的名字。在 Linux 终端里，“复制”靠 `cp`，“移动和重命名”全归 `mv` 管。

## 复制文件与整个目录：`cp` 与 `cp -r`

`cp`（Copy）的基本写法是 `cp 源路径 目标路径`，就像一台复印机：它会把原文件完整复印一份到新位置，之后不管你怎么修改复印件，原件都纹丝不动。

初学者最常用的两个选项：
- `-p`（preserve）：复制时一并保留原文件的权限与修改时间，备份配置时非常好用，以后一眼能看出备份留存的时间；
- `-r`（recursive，递归）：**复制整个目录树必加**。如果不加 `-r` 直接 `cp` 一个文件夹，系统会报错拒绝复制。

先用 `cp -p` 把模板配置 `base.conf` 备份到 `backup/` 下并改名为 `base.conf.bak`，再用 `cp -r` 把整个 `src` 目录复制出一份 `src_copy`，然后用 `ls` 核对结果：

```bash
cp -p /root/lab_ops/templates/base.conf /root/lab_ops/project/backup/base.conf.bak
cp -r /root/lab_ops/project/src /root/lab_ops/project/src_copy
ls /root/lab_ops/project /root/lab_ops/project/backup
```{{exec}}

**预期输出与观察要点**：

~~~text
/root/lab_ops/project:
backup    src       src_copy

/root/lab_ops/project/backup:
base.conf.bak
~~~

可以看到两件事都已到位：`backup/` 下多出了备份文件 `base.conf.bak`，`project/` 下也整目录复印出了 `src_copy`（里面的 `app.conf` 和 `README.md` 都会一并复制过去）。

## 移动与重命名二合一：`mv`

很多新手第一次用 Linux 会到处找“重命名命令”——其实 `mv`（Move）同时负责“**搬家**”和“**改名**”两件事，判断标准非常简单，只看源路径和目标路径是不是在同一个文件夹里：

~~~text
同目录：mv src/app.conf  src/service.conf   ──▶ 原地重命名（文件还在 src/ 里，只换了名字）
跨目录：mv src/app.conf  backup/            ──▶ 移动到另一个目录（原位置消失，搬进 backup/）
~~~

还要记住一个顺手的细节：移动或重命名整个文件夹时，**不需要**像 `cp` 那样加 `-r`，直接 `mv 旧目录 新目录` 就能整个搬走或改名。

现在把 `src/app.conf` 原地重命名为 `service.conf`，再用 `ls -la` 检查 `backup/` 与 `src/` 两个目录的最终状态：

```bash
mv /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/service.conf
ls -la /root/lab_ops/project/backup /root/lab_ops/project/src
```{{exec}}

**预期输出与观察要点**：

~~~text
/root/lab_ops/project/backup:
total 12
drwxr-xr-x    2 root     root            60 Dec 17 15:00 .
drwxr-xr-x    5 root     root           100 Dec 17 15:00 ..
-rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf.bak

/root/lab_ops/project/src:
total 8
drwxr-xr-x    2 root     root            80 Dec 17 15:00 .
drwxr-xr-x    5 root     root           100 Dec 17 15:00 ..
-rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
-rw-r--r--    1 root     root             0 Dec 17 15:00 service.conf
~~~

逐项核对：`backup/` 里的 `base.conf.bak` 大小为 `23` 字节，保留了原模板内容与时间戳；`src/` 里的 `app.conf` 已经消失，原地换成了新名字 `service.conf`。

## 初学避坑：小心默认静默覆盖

`cp` 和 `mv` 在命令行里默认**非常果断**：如果目标位置已经有一个同名文件，它们不会弹“是否替换？”的确认框，而是直接静默覆盖！如果担心误覆盖重要文件，动手前可以先用 `ls` 确认目标目录，或者临时加上 `-i`（interactive，覆盖前先询问）。

另外，你以后会发现一个神奇现象：在同一块磁盘分区内，哪怕文件有几十 GB，`cp` 要拷很久，而 `mv` 却几乎是瞬间完成——因为同分区 `mv` 只是改了一下目录里的“门牌号”，并没有真的把数据块重新搬运一遍（背后的文件编号 `inode` 原理会在第 5 课《软链接与硬链接底层机制》里详细展开）。

> 💡 **GNU/Linux 生产环境对照**：标准 GNU 环境的 `cp`/`mv` 还支持 `-v`（逐条打印操作过程）以及 `cp -a`（归档模式，整目录完整备份时常用）。在 BusyBox 等精简环境里部分扩展选项可能被裁剪，操作完顺手用 `ls -la` 复核结果是最踏实的习惯。

<details>
<summary>🔬 进阶选读：为什么线上更新配置要先写临时文件再 <code>mv</code>？</summary>

如果线上服务每秒都在高频读取 `app.conf`，直接用 `echo ... > app.conf` 覆写原文件，文件在写入瞬间会被截断成 0 字节，并发请求可能读到写了一半的残缺配置。

而在同一文件系统（挂载点）内，`mv` 底层只发起一次 `rename()` 系统调用，仅切换目录项到文件实体（`inode`）的映射，耗时微秒级且严格原子：

~~~text
cp a b             ──▶ 分配新 inode ──▶ 逐块拷贝全部数据（耗时随体积线性增长）
mv a b (同一挂载点) ──▶ 单次 rename() ──▶ 仅修改目录项指针，inode 不变（微秒级、原子切换）
mv a b (跨挂载点)   ──▶ rename() 返回 EXDEV ──▶ 降级为「完整复制 + 删除源文件」（非原子）
~~~

因此线上热更配置的标准做法是：先在**同一目录**写完临时文件 `app.conf.tmp`，再执行 `mv app.conf.tmp app.conf`，让并发进程要么读到完整的旧版本，要么读到完整的新版本，实现零撕裂替换。

</details>

> 🧠 **核心直觉**：`cp` 复制内容且保留原件，复制文件夹必加 `-r`；`mv` 既管搬家又管改名，同分区内瞬间完成，但两者遇到同名目标时默认静默覆盖，动手前记得确认路径。
