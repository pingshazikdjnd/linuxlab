> ⚠️ **环境适配说明**：当前精简虚拟机未安装 `lsblk`、`blkid` 和 `dmidecode`。本步直接通过内核伪文件 `/proc/partitions`、`/proc/mounts` 与 `/proc/meminfo` 盘点块设备、真实挂载表和内存基线，并在下方对照生产环境 `lsblk` 盘点方案。

## 实操一：读取内核识别到的块设备清单（`/proc/partitions`）

排查“新加的云盘/硬盘为什么没出现”或盘点存储容量时，内核对所有已发现磁盘与分区的底层台账位于 `/proc/partitions`：

```bash
cat /proc/partitions
```{{exec}}

**预期输出与观察要点**：
- 表头为 `major  minor  #blocks  name`：
  - **`major`（主设备号）**：标识设备驱动类型——在生产环境中常见 `8`（SCSI/SATA/云盘 `sd*`）、`252`/`253`（VirtIO 半虚拟化云盘 `vd*` 或 LVM 逻辑卷 `dm-*`）、`259`（高速 NVMe 固态盘 `nvme0n1`）、`11`（光驱 `sr0`）；
  - **`minor`（次设备号）**：区分同一驱动下的具体盘符及分区号；
  - **`#blocks`**：每个块固定为 **1024 字节（1 KiB）**，除以 `1048576` 即得 GiB 容量；
  - **`name`**：内核注册的块设备名（对应 `/dev/<name>`）。
- **本虚拟机环境提示**：由于当前学习镜像运行在内存 initramfs / CD-ROM 精简架构上，`/proc/partitions` 中可能仅显示光驱/虚拟块设备或为空白分区列表；在真实云服务器中，这里会清晰列出 `vda`、`vda1`、`nvme0n1`、`nvme0n1p1` 等完整磁盘与分区层级。

## 实操二：审查内核当前真实的挂载拓扑（`/proc/mounts`）

文件系统到底挂在哪里？用的是什么文件系统格式？有没有因为磁盘报错被内核偷偷降级成**只读（`ro`）**？查看最权威的 `/proc/mounts`：

```bash
cat /proc/mounts
```{{exec}}

**预期输出与观察要点**：
- 每行 6 列依次为：`设备源`、`挂载点`、`文件系统类型`、`挂载参数`、`dump 标志`、`fsck 顺序`。
- 你会看到 Linux 系统的两类挂载：
  1. **系统伪文件系统**：`proc`（进程与内核状态）、`sysfs`（硬件设备树 `/sys`）、`devpts`（伪终端）、`tmpfs`（纯内存临时盘）；
  2. **根与数据文件系统**：本机为 `rootfs /`，生产服务器常见 `ext4`、`xfs`、`nfs4`、`overlay`（容器层）。
- **高危排障核心关注第 4 列（挂载参数）**：
  - 正常可读写的业务盘应为 **`rw`**（例如 `rw,noatime,errors=remount-ro`）；
  - 如果线上突然报 `Read-only file system`，立刻执行 `grep " ro," /proc/mounts`——如果发现数据盘从 `rw` 变成了 **`ro`**，说明底层磁盘发生过严重 I/O 错误触发了内核保护性只读重挂（务必配合 `dmesg` 查明原因后再决定 `fsck` 修复或换盘！）。

> ✅ **为什么排障要看 `/proc/mounts` 而不是老旧的 `/etc/mtab`？**
> 历史上 `/etc/mtab` 是用户态 `mount` 命令维护的普通文本文件：当根分区 `/` 损坏变成只读、或使用内核命名空间（容器 mount namespace）时，`/etc/mtab` 极易过期失真；而 `/proc/mounts` 直接由内核 VFS 实时输出，永远准确（现代发行版已将 `/etc/mtab` 改为指向 `/proc/self/mounts` 的软链接）。

## 实操三：补全硬件底座——核对物理内存与 Swap 配置

完成 CPU 与存储盘点后，再顺手核对物理内存总量与 Swap 开关状态，凑齐完整的机器资源画像：

```bash
grep -E "MemTotal|MemFree|Buffers|Cached|SwapTotal" /proc/meminfo
```{{exec}}

**预期输出与观察要点**：
- 确认 `MemTotal`（本虚拟机约 30 MB 级）与 `SwapTotal`（`0 kB` 表示未启用交换分区）。
- **Kubernetes / 高性能中间件基线**：生产 K8s Worker 节点与 Redis / Elasticsearch 节点通常要求关闭 Swap（`SwapTotal: 0 kB`），防止内存页换出到慢速磁盘引发不可预测的延迟抖动。

> 💡 **GNU/Linux 生产环境对照**：完整生产机上盘点存储与硬件拓扑的三件套命令：
> ```bash
> # 1. 树状展示所有块设备、容量、文件系统、UUID、挂载点与介质类型（ROTA=0 为 SSD/NVMe，ROTA=1 为机械硬盘 HDD！）
> lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,ROTA,MODEL
>
> # 2. 查看分区 UUID（写入 /etc/fstab 时强烈建议用 UUID 而非 /dev/sdb，防止重启盘符漂移！）
> blkid
>
> # 3. 物理裸金属盘点内存插槽/频率/ECC 与 PCIe 网卡/RAID/GPU 硬件清单（需 root）
> dmidecode -t memory | grep -E "Size:|Speed:|Type:"
> lspci | grep -iE "eth|net|raid|nvme|vga|nvidia"
> ```
