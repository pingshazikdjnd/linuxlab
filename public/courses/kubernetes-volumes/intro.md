> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未部署 Kubernetes 集群，也未安装 `kubectl`。本关深入解析容器临时文件系统的本质、PV / PVC / StorageClass 的解耦抽象模型、卷绑定状态机以及生产级存储排障方法，建议在 `kind` / `k3s` / `kubeadm` 集群中同步实践。

## 为什么容器不能直接把数据写在本地目录？

容器运行时（如 containerd）使用 **OverlayFS 联合文件系统**挂载镜像：底层的镜像层（LowerDir）是只读的，容器启动后仅在最顶部叠加一层**临时可写层（UpperDir）**。

这种架构带来两个无法回避的工程事实：
1. **数据随容器毁灭**：一旦 Pod 因 OOM、节点故障被驱逐或滚动升级重建，新的容器会获得全新的临时可写层，原容器写入 `/var/lib/mysql` 的所有数据瞬间蒸发。
2. **跨容器难以共享**：同一个 Pod 内的业务容器与日志采集 Sidecar 容器需要共享持久化目录时，也无法直接读写彼此的独立根文件系统。

因此 Kubernetes 引入了 **Volume（卷）**抽象，将“数据的生命周期”从“容器的生命周期”中剥离出来：

| 卷类型 | 生命周期 | 典型用途 | 生产局限 |
| :--- | :--- | :--- | :--- |
| **`emptyDir`** | 随 Pod 同生共死（容器重启保留，Pod 删除即清空） | 同 Pod 多容器共享缓存、临时渲染目录 | 不能跨 Pod 重建持久化 |
| **`hostPath`** | 直接绑定宿主机某目录 | 仅限 DaemonSet 采集宿主机 `/var/log` 等系统场景 | 强绑定单台节点、存在容器逃逸安全风险，**严禁业务持久化使用** |
| **`PV` + `PVC` + `StorageClass`** | 独立于 Pod 生命周期，由存储插件管理 | 数据库、消息队列、对象缓存、共享文件存储 | 生产持久化唯一标准方案 |

## PV、PVC 与 StorageClass 的三层解耦模型

Kubernetes 用类似“买房/租房”的供需解耦思路设计了持久化存储体系：

```text
  研发人员 (关注业务容量与访问模式)          集群管理员 / 云厂商 (关注底层存储介质与 CSI 驱动)
  ┌──────────────────────────┐             ┌────────────────────────────────────┐
  │ PersistentVolumeClaim    │──引用──────▶│ StorageClass (存储类模板)           │
  │ (PVC：我申请 10Gi RWO)    │             │  provisioner: rancher.io/local-path│
  └────────────┬─────────────┘             │  reclaimPolicy: Delete / Retain    │
               │                           │  volumeBindingMode: WaitForFirst...│
               │ 1 对 1 绑定 (Bound)        └──────────────────┬─────────────────┘
               ▼                                              │ 动态自动创建 (Dynamic Provisioning)
  ┌──────────────────────────┐                                │
  │ PersistentVolume (PV)    │◀───────────────────────────────┘
  │ (具体落盘的一块真实存储卷) │──▶ 云盘 EBS / Ceph RBD / NFS / 本地卷
  └──────────────────────────┘
```

### 1. PV / PVC 绑定状态机

一张完整的卷生命周期状态流转图，帮你一眼看懂 `kubectl get pv,pvc` 的状态列：

- **`Available`（仅 PV）**：静态创建好的空闲存储卷，尚未被任何 PVC 认领。
- **`Pending`（仅 PVC）**：已提交声明，正在等待满足条件的 PV 绑定，或等待动态 Provisioner 创建卷，或因 `WaitForFirstConsumer` 正在等待第一个挂载它的 Pod 完成调度。
- **`Bound`**：PVC 与 PV 已成功建立 **1 对 1 专属绑定**，可随时被 Pod 挂载使用。
- **`Released`（仅 PV）**：绑定的 PVC 已被删除，但 PV 的回收策略为 `Retain`——数据依然完好保留在底层存储上，**该 PV 不会自动回到 `Available` 被新 PVC 复用**（防止旧业务敏感数据泄露给新业务），必须由管理员手工备份清理并移除 `spec.claimRef`。
- **`Failed`（仅 PV）**：自动回收底层存储资源失败（例如云盘 API 鉴权失效或仍被挂载），需人工介入处理。

### 2. 三个必须吃透的核心参数

1. **访问模式（`accessModes`）**：
   - `ReadWriteOnce`（**RWO**）：卷可被**单个节点**以读写方式挂载（同一节点上的多个 Pod 可共享，最常见于块存储云盘、Ceph RBD、Local PV）。
   - `ReadOnlyMany`（**ROX**）：可被多个节点同时只读挂载。
   - `ReadWriteMany`（**RWX**）：可被**多个节点**同时读写挂载（需要文件存储支撑，如 NFS、CephFS、阿里云 NAS / AWS EFS；普通块存储云盘不支持 RWX！）。
   - `ReadWriteOncePod`（**RWOP**）：Kubernetes 1.27+ 稳定特性，严格限制**全集群仅允许单个 Pod** 读写挂载，适合单实例敏感写锁场景。
2. **回收策略（`reclaimPolicy`）**：
   - `Delete`（动态卷常见默认）：删除 PVC 时连带销毁 PV 与底层真实数据盘——**生产数据库绝对要小心！**
   - `Retain`（生产有状态服务强推）：删除 PVC 后保留 PV 与底层磁盘数据，防止误删 PVC 导致“删库跑路”。
3. **卷绑定模式（`volumeBindingMode`）**：
   - `Immediate`：创建 PVC 后立刻创建并绑定 PV，不管 Pod 最终会被调度到哪个可用区/节点（极易引发“卷建在可用区 A，Pod 被调度到可用区 B 挂载失败”）。
   - `WaitForFirstConsumer`（强烈推荐）：延迟到真正有 Pod 声明使用该 PVC 且调度器选定目标节点后，才在**同节点/同可用区**动态创建卷。
