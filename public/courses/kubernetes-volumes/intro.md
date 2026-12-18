> 📖 **阅读与对照模式**：沙盒未部署 K8s 集群，本关剖析容器临时层、PV/PVC/StorageClass 模型与排障，建议结合集群对照。

## 从一次“Pod 重建后整库数据蒸发”的事故说起

某业务在测试集群部署 MySQL 时未挂载持久化卷，直接将数据写入容器内的 `/var/lib/mysql`，连续跑了两周风平浪静。直到一次压测触发内存上限导致 Pod 被驱逐重建——新 Pod 秒级拉起后，两周积累的测试数据与表结构瞬间蒸发得一干二净。

根因就在容器的 **OverlayFS 联合文件系统**：底层镜像层（LowerDir）只读，容器启动后仅在顶部叠加一层**临时可写层（UpperDir）**。一旦 Pod 被重建或迁移，旧可写层即被彻底回收；且同 Pod 内多容器也无法直接共享各自独立的根文件系统。

## Volume 抽象与三类卷对比

Kubernetes 通过 **Volume（卷）** 将“数据生命周期”与“容器生命周期”彻底解耦：

| 卷类型 | 生命周期 | 典型用途 | 生产局限 |
| :--- | :--- | :--- | :--- |
| **`emptyDir`** | 随 Pod 同生共死（容器重启保留，Pod 删除即清零） | 同 Pod 内业务容器与日志 Sidecar 共享临时目录 | 无法跨 Pod 重建持久化 |
| **`hostPath`** | 直接映射宿主机本地路径 | 仅限 DaemonSet 采集宿主机 `/var/log` 等系统组件 | 强绑单台节点且存在容器逃逸风险，**严禁业务持久化** |
| **`PV` + `PVC` + `StorageClass`** | 独立于 Pod，由 CSI 存储插件托管 | 数据库、消息队列、共享文件存储 | 生产环境持久化唯一标准方案 |

## PV、PVC 与 StorageClass 三层解耦模型

Kubernetes 采用“供需解耦”的设计：业务方只管用 **PVC** 申请容量与读写模式，底层云盘、Ceph 或 NFS 的细节由管理员封装进 **StorageClass** 自动供给：

~~~text
  研发人员（声明容量与访问模式）               集群管理员 / 云厂商（封装 CSI 驱动与策略）
  ┌──────────────────────────┐               ┌──────────────────────────────────────┐
  │ PersistentVolumeClaim    │───引用───────▶│ StorageClass（存储类模板）            │
  │ (PVC：申请 10Gi RWO)      │               │  provisioner: rancher.io/local-path  │
  └────────────┬─────────────┘               │  reclaimPolicy: Delete / Retain      │
               │                             │  volumeBindingMode: WaitForFirst...  │
               │ 1 对 1 专属绑定 (Bound)      └──────────────────┬───────────────────┘
               ▼                                                │ 动态供给 (Dynamic Provisioning)
  ┌──────────────────────────┐                                  │
  │ PersistentVolume (PV)    │◀─────────────────────────────────┘
  │ (真实落盘的一块存储卷)     │──▶ 云盘 EBS / Ceph RBD / NFS / Local PV
  └──────────────────────────┘
~~~

### 1. 读懂 PV / PVC 绑定状态机

- **`Available`（PV）**：静态预建好的空闲卷，等待 PVC 认领。
- **`Pending`（PVC）**：等待满足条件的 PV 绑定、等待动态创建，或因 `WaitForFirstConsumer` 正在等待首个挂载 Pod 完成调度。
- **`Bound`**：PVC 与 PV 已建立 **1 对 1 专属绑定**，可供 Pod 挂载。
- **`Released`（PV）**：对应 PVC 已删，但 PV 策略为 `Retain`——底层数据完好保留，**不会自动回到 `Available` 给新 PVC 复用**（防止敏感数据泄露给其他业务），需管理员备份清理并移除 `spec.claimRef` 后才可复用。
- **`Failed`（PV）**：底层自动回收失败（如云盘鉴权失效或仍被挂载），需人工介入。

### 2. 三个决定数据生死的必看参数

1. **访问模式（`accessModes`）**：
   - `ReadWriteOnce`（**RWO**）：仅允许**单个节点**读写挂载（块存储云盘、Ceph RBD、Local PV 的常见模式）。
   - `ReadOnlyMany`（**ROX**）：多节点同时只读挂载。
   - `ReadWriteMany`（**RWX**）：多节点同时读写挂载（必须使用文件存储如 NFS、CephFS、EFS/NAS，普通云盘不支持）。
   - `ReadWriteOncePod`（**RWOP**）：K8s 1.27+ 稳定特性，严格限制**全集群仅单个 Pod** 读写挂载。
2. **回收策略（`reclaimPolicy`）**：
   - `Delete`（动态卷常见默认）：删除 PVC 时连带销毁 PV 与底层真实云盘。
   - `Retain`（生产核心库必选）：删除 PVC 后保留 PV 与底层数据盘，兜底防误删。
3. **卷绑定模式（`volumeBindingMode`）**：
   - `Immediate`：提交 PVC 立刻创建卷，不顾 Pod 最终落点，跨可用区集群极易出现“卷在 AZ-A、Pod 调度到 AZ-B”的挂载死锁。
   - `WaitForFirstConsumer`（强推）：延迟到 Pod 完成调度后再在**同节点/同可用区**动态建卷。

> ⚠️ **生产避坑：切勿为图省事在业务 Deployment 里裸写 `hostPath`**
> `hostPath` 一方面把 Pod 死死锁在某台宿主机（节点一宕机数据不可漂移），另一方面配置不当会让容器直接读写宿主机敏感目录造成提权逃逸。业务持久化一律走 `PVC` + `StorageClass`。
