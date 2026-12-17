## 生产环境存储方案选型矩阵

教学实验常用 `local-path-provisioner`（将卷映射到节点本地磁盘目录），它轻巧直观，但**节点一旦宕机或硬件损坏，挂载其上的本地卷无法漂移到其他节点**。在生产环境中，必须根据业务 IO 延迟、共享需求与高可用级别选择合适的 CSI 存储后端：

| 存储方案 | 支持模式 | 性能与延迟 | 典型适用场景 | 注意事项 |
| :--- | :--- | :--- | :--- | :--- |
| **云厂商块存储 CSI**（AWS EBS / 阿里云云盘 / GCP PD） | `RWO` / `RWOP` | 低延迟、高 IOPS | 单节点独占的 MySQL、PostgreSQL、Kafka、Prometheus | 注意跨可用区限制，StorageClass 务必配 `WaitForFirstConsumer` |
| **分布式块存储（Ceph RBD / Longhorn）** | `RWO` | 较好（多副本网络复制） | 自建 IDC 集群的通用有状态服务、数据库 | 依赖高速低延迟万兆存储网络，关注副本重建带宽 |
| **共享文件存储（NFS / CephFS / EFS / 阿里云 NAS）** | `RWX` / `ROX` / `RWO` | 中等（元数据并发受限） | 多副本共享上传目录、静态资源、模型权重只读分发 | **切忌将高并发数据库文件（MySQL/etcd/SQLite）直接放在 NFS 上**，易引发文件锁腐化与性能雪崩 |
| **本地高性能卷（Local PV + NVMe SSD）** | `RWO` | 极致低延迟、超高 IOPS | 自带应用层多副本同步的分布式系统（TiKV、ClickHouse、ES、Kafka） | 需由应用自身保障副本冗余与节点故障容错 |

## 有状态服务编排标准：`StatefulSet` + `volumeClaimTemplates`

切勿在生产环境手工给有状态应用建一堆裸 Pod + 裸 PVC。标准做法是使用 `StatefulSet` 搭配 `volumeClaimTemplates`，自动为每个有序副本（`db-0`、`db-1`、`db-2`）按模板签发各自独立的专属 PVC（`data-db-0`、`data-db-1`、`data-db-2`）：

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
spec:
  serviceName: postgres-headless
  replicas: 2
  selector:
    matchLabels:
      app: postgres
  template:
    metadata:
      labels:
        app: postgres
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

即便 `postgres-0` 被删或重启，重建后依然精确挂载回属于它的 `pgdata-postgres-0`，且缩容 `StatefulSet` 时 Kubernetes **默认不会自动删除 PVC**，提供了强有力的防误删保护。

## 生产数据安全与备份三条铁律

> ✅ **铁律 1：生产核心数据的 StorageClass 回收策略必须设为 `Retain`**
> 切勿让数据库 PVC 绑定 `reclaimPolicy: Delete` 的存储类。一旦有人误执行 `kubectl delete namespace`，`Retain` 策略可以保住底层真实磁盘不被立即销毁，为数据恢复留出生命线。

> ✅ **铁律 2：开启在线扩容（`allowVolumeExpansion: true`）并做好容量监控**
> 持久化卷写满 100% 往往直接导致数据库进程崩溃甚至 WAL 日志损坏。在 Prometheus 中为 `kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes` 设置 75%/85% 分级告警，配合支持在线扩容的 CSI，只需调大 PVC 的 `spec.resources.requests.storage` 即可平滑扩容。

> ✅ **铁律 3：高可用副本 ≠ 备份，必须建立离线/异地备份体系**
> 存储多副本只能防硬件坏盘，防不住误执行 `DROP TABLE` 或勒索软件加密。生产集群应组合使用：
> - **CSI `VolumeSnapshot`**：秒级增量磁盘快照，快速回档。
> - **Velero**：定时备份 Kubernetes YAML 清单与 PV 快照到异地对象存储（S3 / OSS）。
> - **应用层逻辑备份与 WAL 归档**（如 `pg_basebackup` / `mysqldump` / `xtrabackup`），并定期演练真实恢复流程。
