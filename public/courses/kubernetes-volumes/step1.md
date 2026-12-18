## 从一次 `Multi-Attach` 死锁卡死线上发布说起

某服务挂载了一块 `ReadWriteOnce` 云盘，却套用了默认的 `Deployment` 滚动升级策略。发布时控制器先在节点 B 启新 Pod 再停节点 A 旧 Pod——结果云盘仍锁在节点 A，新 Pod 永远卡死在 `ContainerCreating`，整次发版彻底僵住。

下面以轻量集群常见的 `local-path` 为例，打通动态卷声明、跨 Pod 验证与 `Pending` 排障全链路。

## 动态供给实操全链路

### 1. 核对 StorageClass 策略

```bash
kubectl get storageclass
```

~~~text
NAME                   PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION
local-path (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false
~~~

因绑定模式为 `WaitForFirstConsumer`，新建 PVC 在被首个 Pod 引用前停留在 `Pending` 属正常延迟绑定。

### 2. 声明 PVC 并挂载至 Pod

```yaml
# local-path-pvc.yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: local-path-pvc
spec:
  storageClassName: local-path   # 显式指定，防止集群默认 SC 变更引发意外
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 100Mi
```

```yaml
# pod-with-volume.yaml
apiVersion: v1
kind: Pod
metadata:
  name: pod-with-volume
spec:
  containers:
    - name: nginx
      image: nginx:stable-alpine
      volumeMounts:
        - name: app-data           # 与下方 volumes[].name 一致
          mountPath: /my-vol       # 容器内持久化目录
  volumes:
    - name: app-data
      persistentVolumeClaim:
        claimName: local-path-pvc  # 同命名空间下的 PVC 名称
```

### 3. 核对自动绑定并验证跨 Pod 持久化

```bash
kubectl get pod,pvc,pv
```

~~~text
pod/pod-with-volume                    1/1   Running
persistentvolumeclaim/local-path-pvc   Bound pvc-9b2f4e1a...  100Mi  RWO
persistentvolume/pvc-9b2f4e1a...       100Mi RWO  Delete  Bound  default/local-path-pvc
~~~

删除并重建 Pod（不动 PVC），确认数据彻底脱离旧容器可写层：

```bash
kubectl exec pod-with-volume -- sh -c 'echo "persisted-ok" > /my-vol/check.txt'
kubectl delete pod pod-with-volume
kubectl apply -f pod-with-volume.yaml
kubectl exec pod-with-volume -- cat /my-vol/check.txt   # 输出: persisted-ok
```

> 💡 **静态 vs 动态供给**：仅遗留固定 NFS 等无 CSI 场景才手写静态 PV；现代集群 95% 以上优先用 **StorageClass + CSI 动态供给**。

## PVC / Pod 卡住排障决策树

遇到 PVC 久 `Pending` 或 Pod 卡 `ContainerCreating`，直接查两处 Events 即可 2 分钟定位：

```bash
kubectl describe pvc local-path-pvc
kubectl describe pod pod-with-volume
```

| Events 关键报错 | 根因 | 修复方式 |
| :--- | :--- | :--- |
| `no storage class is set` | PVC 未写 SC 且集群无 `(default)` SC | 显式填 `storageClassName` 或设默认 SC |
| `waiting for first consumer` | `WaitForFirstConsumer` 等待首个 Pod | 正常机制，创建挂载该 PVC 的 Pod 后自动绑定 |
| `unbound immediate PVC` | 对块存储误申请 `RWX` 或容量超限 | 块存储用 `RWO`，多节点共享改用 NFS / CephFS |
| `Multi-Attach error` | `RWO` 盘仍挂旧节点，Deployment 滚动先启新 Pod | 改用 `StatefulSet` 或 `strategy.type: Recreate` |

## 高危反模式与生产避坑

> ❌ **高危反模式：用默认 `RollingUpdate` 的 Deployment 挂载 `RWO` 块存储**
> 滚动升级先启新 Pod 再删旧 Pod，跨节点调度必然撞上 `Multi-Attach` 死锁。独占块存储服务必须改用 **`StatefulSet`**（配 `volumeClaimTemplates`）或 `Recreate` 策略。

> ⚠️ **生产避坑：数据库 PVC 直接套用 `reclaimPolicy: Delete` 的默认 SC**
> 一旦误删 PVC 或命名空间，底层真实云盘会被联动销毁且不可逆。核心数据盘务必绑定 **`reclaimPolicy: Retain`** 的专属 StorageClass。

> 🧠 **核心直觉**：PVC 是需求声明、StorageClass 是供给模板、PV 是落盘实体；选对 `RWO/RWX`、`WaitForFirstConsumer` 与 `Retain`，就能避开 90% 的存储事故。
