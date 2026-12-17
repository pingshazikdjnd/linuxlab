> ⚠️ **环境适配说明**：完整版 `lsof` 支持 `lsof +D /mnt/data` 或 `lsof +f -- /mnt/data` 直接按目录/挂载点过滤；本机 BusyBox `lsof` 会忽略参数且仅扫描 `/proc/<pid>/fd`，因此实操中使用管道 `lsof | grep <目录关键词>` 演示定位逻辑，并补充检查进程工作目录 `/proc/$$/cwd`。

## 为什么 `umount` 总是报 `target is busy`？

运维给服务器摘除数据盘、切换 NFS 或维护 LVM 卷时，最常被下面这句报错拦住去路：

```text
umount: /mnt/data: target is busy.
```

背后是 Linux 虚拟文件系统（VFS）的挂载点保护机制：内核为每个已挂载文件系统维护引用计数 `mnt_count`。只要存在**以下任意一种引用**，`umount` 就会被内核直接拒绝，防止数据损坏：
1. 某进程打开了该挂载点内的文件句柄（`/proc/<pid>/fd`）；
2. 某进程（最常见的是**你自己或同事的 SSH 终端**！）的当前工作目录（`cwd`）正停留在挂载点里面；
3. 某进程将挂载点内的可执行文件或 `.so` 共享库映射到了内存（`mmap` / `/proc/<pid>/maps`）；
4. 该挂载点下方还有嵌套的子挂载（如容器 bind mount）。

## 实操一：模拟挂载目录被进程锁死并定位元凶

初始化环境已在 `/root/mnt_lab/app.dat` 准备好测试文件。我们先用 FD `4` 模拟业务进程持有着该文件，再用 `lsof | grep mnt_lab` 精准揪出占用者：

```bash
exec 4</root/mnt_lab/app.dat
lsof | grep mnt_lab
```{{exec}}

**预期输出与观察要点**：
- 终端立刻打印出当前 Shell 的 `PID`、`/bin/busybox` 以及被占用的路径 `/root/mnt_lab/app.dat`。
- 实际排障中，拿到这批 `PID` 后，结合 `ps` 确认它们对应的业务服务名，评估是否可以平滑停止或摘流。

## 实操二：别漏掉隐藏占坑者——当前工作目录（`cwd`）

BusyBox 极简 `lsof` 只查打开的 `fd`，不查 `cwd`。如果一个运维人员只是 `cd /mnt/data` 进去看了一眼然后忘了退出来，没有任何打开文件，同样会导致 `device is busy`！查看当前 Shell 工作目录在 `/proc` 中的真相：

```bash
ls -l /proc/$$/cwd
```{{exec}}

**预期输出与观察要点**：
- 显示 `/proc/<PID>/cwd -> /root`（一个指向当前工作目录的内核符号链接）。
- 如果任何终端的 `cwd` 指向目标挂载点，只需让它 `cd /` 即可立刻解除引用。

现在模拟业务优雅退出、释放对 `/root/mnt_lab/app.dat` 的文件句柄，并复查确认目录彻底空闲：

```bash
exec 4>&-
lsof | grep mnt_lab || echo "目录占用已清空，可安全卸载"
```{{exec}}

**预期输出与观察要点**：
- 输出 `目录占用已清空，可安全卸载`，说明该目录已不再被任何 FD 持有。

> 💡 **GNU/Linux 生产环境对照**：线上排查 `target is busy`，推荐两条黄金命令，注意**避开 `+D` 性能大坑**：
> ```bash
> lsof +f -- /mnt/data       # 推荐！只匹配该挂载点的文件对象，毫秒级返回，不会递归扫磁盘
> fuser -vm /mnt/data        # 推荐！列出所有占用该挂载点的 PID 及占用类型（c=cwd, f=open file, m=mmap）
> ```

> ❌ **线上反模式一：对大目录盲目执行 `lsof +D /mnt/data`**
> `+D` 会递归遍历目录下每一个文件并逐一比对内核打开表。如果 `/mnt/data` 里有上千万个文件，`lsof +D` 会吃满 CPU 和磁盘 IOPS 并卡死几十分钟！卸载排障请改用 `lsof +f -- /mnt/data` 或 `fuser -vm /mnt/data`。

> ❌ **线上反模式二：遇到 busy 直接无脑 `umount -l`（Lazy Unmount）然后拔盘/卸载云盘**
> `umount -l`（懒卸载）**并没有真正同步并卸载文件系统**！它只是把目录从当前命名空间里“藏起来”，底层块设备依然在被老进程持续读写。如果此时直接在云控制台强制分离 EBS/云盘或热拔硬盘，极易造成**文件系统元数据彻底损坏**！
>
> **安全卸载标准 SOP**：`fuser -vm` / `lsof +f --` 定位进程 -> 退出停留在该目录的 Shell -> 发送 `SIGTERM` 优雅停服 -> `sync` 落盘 -> 正常 `umount /mnt/data`。
