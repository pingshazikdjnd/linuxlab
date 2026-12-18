## 生产环境存储方案选型矩阵

教学实验常用的 `local-path-provisioner` 将数据落在单机本地目录，**节点一旦宕机硬件损毁，本地卷无法漂移到其他节点**。生产环境需按 IO 延迟、并发共享与高可用需求精准选型：

| 存储方案 | 支持模式 | 性能特点 | 典型适用场景 | 避坑提示 |
| :--- | :--- | :--- | :--- | :--- |
| **云厂商块存储 CSI**（EBS / 阿里云云盘 / PD） | `RWO` / `RWOP` | 低延迟、高 IOPS | 单节点独占的 MySQL、PostgreSQL、Kafka、Prometheus | 跨可用区集群务必配 `WaitForFirstConsumer` |
| **分布式块存储（Ceph RBD / Longhorn）** | `RWO` | 多副本网络复制、均衡稳定 | 自建 IDC 集群通用数据库与有状态服务 | 依赖低延迟万兆存储网络，监控副本重建带宽 |
| **共享文件存储（NFS / CephFS / EFS / NAS）** | `RWX` / `ROX` / `RWO` | 多节点共享、元数据并发受限 | 多副本共享上传目录、静态资源、模型权重只读分发 | **严禁把 MySQL/etcd/SQLite 数据目录放 NFS**，易致文件锁腐化 |
| **本地高性能卷（Local PV + NVMe SSD）** | `RWO` | 极致低延迟、超高吞吐 | 自带应用层多副本同步的 TiKV、ClickHouse、ES、Kafka | 必须由分布式应用自身承担节点宕机容错 |

## 有状态服务编排标准：`StatefulSet` + `volumeClaimTemplates`

生产环境严禁手写一堆裸 Pod + 裸 PVC。标准做法是用 `StatefulSet` 搭配 `volumeClaimTemplates`，自动为每个有序副本（`postgres-0`、`postgres-1`）签发专属持久卷（`pgdata-postgres-0`、`pgdata-postgres-1`）：

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
spec:
  serviceName: postgres-headless
  replicas: 2
  selector:
    matchLabels: { app: postgres }
  template:
    metadata:
      labels: { app: postgres }
    spec:
      containers:
        - name: postgres
          image: postgres:16-alpine
          volumeMounts:
            - name: pgdata
              mountPath: /var/lib/postgresql/data
  volumeClaimTemplates:
    - metadata:
        name: pgdata
      spec:
        storageClassName: gp3-retain
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 50Gi
```

即便 `postgres-0` 意外重启或重建，新副本依然精确挂回自己的 `pgdata-postgres-0`；缩容 `StatefulSet` 时 Kubernetes 也**默认保留 PVC**，形成天然防误删护城河。

## 生产数据安全与备份三条铁律

> ✅ **铁律 1：核心数据 StorageClass 必须启用 `reclaimPolicy: Retain`**
> 防止误删 PVC 或命名空间时联动销毁底层真实云盘，为应急数据恢复留出生命线。

> ✅ **铁律 2：开启在线扩容（`allowVolumeExpansion: true`）并设容量分级告警**
> 磁盘写满 100% 极易导致数据库崩溃甚至 WAL 日志损坏。在 Prometheus 中对卷使用率设置 75% / 85% 告警，配合支持在线扩容的 CSI，调大 PVC `storage` 即可无感平滑扩容。

> ✅ **铁律 3：多副本高可用 ≠ 备份，必须建设异地离线备份并定期演练恢复**
> 存储多副本只能防坏盘，防不住误执行 `DROP TABLE` 或勒索加密。生产体系应组合 **CSI `VolumeSnapshot`**（秒级盘快照）、**Velero**（YAML + PV 定期归档对象存储）以及应用层逻辑备份与 WAL 归档。

<details class="micro-quiz">
<summary>🤔 现场微思考：生产库 PVC 使用了 <code>reclaimPolicy: Retain</code> 的存储类。有人误删了该 PVC，虽然底层磁盘数据保住了，但管理员立刻新建了一个同名 PVC，为何新 PVC 始终卡在 <code>Pending</code> 无法重新绑定回原来的 PV？</summary>

因为被删除 PVC 后，处于 `Retain` 策略的旧 PV 状态会变为 **`Released`** 而非 `Available`，其 `spec.claimRef` 字段里仍然记录着原 PVC 的 UID！Kubernetes 刻意禁止 `Released` 状态的 PV 自动绑定给新 PVC，以防止旧业务的敏感数据意外泄露给其他租户。确认数据归属并做好备份后，需先由管理员清除该 PV 的 `spec.claimRef`（使其回到 `Available`），或通过快照/静态恢复流程重新挂载。

</details>
