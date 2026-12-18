> ⚠️ **环境适配说明**：当前精简虚拟机未安装 `lsblk`、`blkid` 与 `dmidecode`。本步直读内核伪文件 `/proc/partitions`、`/proc/mounts` 与 `/proc/meminfo` 完成存储、挂载与内存基线盘点，并在文末对照生产 `lsblk` / `blkid` 三件套。

## 凌晨扩容与故障现场：新云盘找不到，数据盘还突然变成只读了？

凌晨 03:40，你刚在云控制台给生产机新挂载了一块 2 TB NVMe 数据盘，或者业务突发报错 `Read-only file system` 拒绝一切写入——此时按下面这张内核存储与挂载核查链，三步摸清底层设备与挂载真相：

~~~text
[ 存储盘点 / 写入报 Read-only / 介质性能排查 ]
              │
              ├──▶ 1. 核对内核是否已识别到块设备与分区：cat /proc/partitions
              │       (看 major 驱动类型 & #blocks 容量；生产用 lsblk -o ...,ROTA 分清 SSD/HDD)
              │
              ├──▶ 2. 核对 VFS 实时挂载表与读写标志：cat /proc/mounts
              │       (发现数据盘从 rw 降级为 ro ──▶ 底层磁盘发生严重 I/O 错触发内核只读自保！)
              │
              └──▶ 3. 补全物理内存与 Swap 开关基线：grep -E "MemTotal|...|SwapTotal" /proc/meminfo
                      (K8s / Redis / ES 生产基线通常要求 SwapTotal = 0 kB 防延迟抖动)
~~~

## 实操一：读取内核识别的块设备台账（`/proc/partitions`）

排查“新加的云盘或分区为什么没出现”时，内核对全部已发现磁盘与分区的底层清单位于 `/proc/partitions`：

```bash
cat /proc/partitions
```{{exec}}

**预期输出与观察要点**：
- 四列依次为 `major`、`minor`、`#blocks`、`name`：
  - **`major`（主设备号）**：标识块设备驱动——生产常见 `8`（SCSI/SATA/云盘 `sd*`）、`252`/`253`（VirtIO 云盘 `vd*` 或 LVM 逻辑卷 `dm-*`）、`259`（NVMe 固态盘 `nvme0n1`）、`11`（光驱 `sr0`）；
  - **`minor`（次设备号）**：区分同一驱动下的盘符与具体分区编号；
  - **`#blocks`**：每块固定 **1024 字节（1 KiB）**，除以 `1048576` 即得 GiB 容量；
  - **`name`**：对应 `/dev/<name>` 的块设备名。
- **本虚拟机提示**：当前学习镜像运行在内存 initramfs / CD-ROM 精简架构上，`/proc/partitions` 可能仅显示极少虚拟块设备或为空表；真实云服务器中这里会完整列出 `vda`/`vda1`、`nvme0n1`/`nvme0n1p1` 等层级。

## 实操二：审查内核 VFS 真实挂载拓扑（`/proc/mounts`）

文件系统究竟挂在哪里？采用什么格式？有没有因为底层磁盘报错被内核偷偷降级为**只读（`ro`）**？永远以内核实时导出的 `/proc/mounts` 为准：

```bash
cat /proc/mounts
```{{exec}}

**预期输出与观察要点**：
- 每行 6 列依次为：`设备源`、`挂载点`、`文件系统类型`、`挂载参数`、`dump 标志`、`fsck 顺序`。
- 明确区分两类挂载：
  1. **内核伪文件系统**：`proc`（内核与进程状态）、`sysfs`（硬件拓扑 `/sys`）、`devpts`（伪终端）、`tmpfs`（内存盘）；
  2. **真实存储挂载**：本机为 `rootfs /`，生产常见 `ext4`、`xfs`、`nfs4` 与容器 `overlay`。
- **救火必盯第 4 列挂载参数**：正常业务盘应为 **`rw`**（如 `rw,noatime,errors=remount-ro`）；若业务突报 `Read-only file system`，立刻执行 `grep " ro," /proc/mounts`——一旦发现目标盘被降为 **`ro`**，说明底层已发生严重 I/O 故障，务必先配合《内核环形缓冲区与异常审计 (dmesg)》查清坏道或存储链路原因，**切勿盲目强行重挂 `rw`**！

> ✅ **为什么排障永远看 `/proc/mounts` 而不是老旧的 `/etc/mtab`？**
> 历史上 `/etc/mtab` 是用户态 `mount` 维护的普通文件：当根分区受损变只读、或涉及容器 mount namespace 时极易失真；而 `/proc/mounts` 由内核 VFS 实时生成，永远准确（现代发行版已将 `/etc/mtab` 改为指向 `/proc/self/mounts` 的软链）。

## 实操三：补全硬件底座——核对物理内存与 Swap 开关

完成 CPU 与存储盘点后，最后核对物理内存总量与 Swap 配置，凑齐整机硬件画像：

```bash
grep -E "MemTotal|MemFree|Buffers|Cached|SwapTotal" /proc/meminfo
```{{exec}}

**预期输出与观察要点**：
- 确认 `MemTotal`（本虚拟机约 30 MB 级）与 `SwapTotal`（`0 kB` 代表未启用交换分区）。
- **云原生与中间件基线**：生产 Kubernetes Worker 节点、Redis 与 Elasticsearch 节点通常要求彻底关闭 Swap（`SwapTotal: 0 kB`），防止热内存页被换出到慢速磁盘引发雪崩式延迟抖动。

> 💡 **GNU/Linux 生产环境对照**：完整生产机盘点存储、UUID 与物理板卡的黄金三件套：
> ~~~bash
> # 1. 树状展示块设备、容量、文件系统、UUID、挂载点与介质类型（ROTA=0 为 SSD/NVMe，ROTA=1 为机械盘 HDD！）
> lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,ROTA,MODEL
>
> # 2. 查看分区 UUID（写 /etc/fstab 强烈推荐用 UUID= 而非 /dev/sdb1，杜绝重启后盘符漂移导致宕机！）
> blkid
>
> # 3. 物理裸金属盘点内存插槽/频率/ECC 与 PCIe 网卡/RAID/GPU 硬件清单（需 root）
> dmidecode -t memory | grep -E "Size:|Speed:|Type:"
> lspci | grep -iE "eth|net|raid|nvme|vga|nvidia"
> ~~~

<details class="micro-quiz">
<summary>🤔 现场微思考：凌晨数据库突然报 <code>Read-only file system</code> 拒绝写入，<code>df -h</code> 显示空间还剩 60%，但 <code>cat /proc/mounts</code> 显示数据盘挂载参数已从 <code>rw</code> 变成了 <code>ro</code>。同事提议“赶紧执行 <code>mount -o remount,rw /data</code> 强行切回读写把业务先拉起来”，你能直接照做吗？</summary>

**绝对不能盲目强行 `remount,rw`！** 数据盘在运行中被内核自动降级为只读（`errors=remount-ro`），说明底层刚发生过严重的磁盘坏道、RAID 掉盘、多路径切换异常或文件系统元数据损坏，只读保护正是内核防止继续写入把整块盘彻底写废的最后一道刹车。正确动作是先用 `dmesg` 与存储监控/SMART 查清硬件报错根因，优先切流到从库保业务、做好只读数据抢救，再决定更换坏盘或离线 `fsck`/`xfs_repair` 修复。

</details>

> 🧠 **核心直觉**：排障存储拓扑信 `/proc/partitions` 与 `/proc/mounts`（生产用 `lsblk` 与 `blkid` UUID 防漂移）；遇到挂载降级 `ro`，先查 `dmesg` 保数据，绝不盲目强切 `rw`。
