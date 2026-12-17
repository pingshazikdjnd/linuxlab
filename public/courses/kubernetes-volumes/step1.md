## 实战流程：查看 StorageClass、声明 PVC 并挂载到 Pod

在现代 Kubernetes 集群中，绝大部分持久化存储采用**动态供给（Dynamic Provisioning）**。下面以轻量实验集群常见的 `local-path-provisioner` 存储类为例，逐行剖析标准 YAML 配置与终端验证结果。

### 第 1 步：检查集群可用的 StorageClass

始终使用标准的 `kubectl` 命令（而非依赖个人 Shell 别名 `k`）查看集群存储类，重点关注 `(default)` 标记、`RECLAIMPOLICY` 与 `VOLUMEBINDINGMODE`：

```bash
kubectl get storageclass
```

典型输出如下：

```text
NAME                   PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE
local-path (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false                  14d
```

注意两个关键信息：
- `local-path (default)` 带有默认标记，意味着创建 PVC 时如果不显式写 `storageClassName`，会自动匹配它。
- `VOLUMEBINDINGMODE` 为 `WaitForFirstConsumer`，因此在创建 Pod 之前，新建的 PVC 状态会先停留在 **`Pending`**——这是完全正常的延迟绑定机制！

### 第 2 步：创建 PersistentVolumeClaim（PVC）

向集群申请一块 `100Mi`、单节点读写（`ReadWriteOnce`）的持久化存储卷：

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: local-path-pvc
  namespace: default
spec:
  # 建议生产环境始终显式声明 storageClassName，避免集群默认 SC 变更引发意外
  storageClassName: local-path
  accessModes:
    - ReadWriteOnce           # 单节点读写（块存储 / 本地目录标准模式）
  resources:
    requests:
      storage: 100Mi          # 申请容量；实际配额受底层节点磁盘上限约束
EOF
```

```text
persistentvolumeclaim/local-path-pvc created
```

此时立即查看 PVC 状态：

```bash
kubectl get pvc local-path-pvc
```

```text
NAME             STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   AGE
local-path-pvc   Pending                                      local-path     5s
```

### 第 3 步：创建 Pod 挂载该 PVC 并触发动态卷创建

通过 `spec.volumes` 引用 PVC，再通过容器的 `volumeMounts` 将卷挂载到容器内部目录 `/usr/share/nginx/html`（或自定义数据目录 `/my-vol`）：

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: pod-with-volume
  labels:
    app: vol-demo
spec:
  containers:
    - name: nginx
      image: nginx:stable-alpine
      ports:
        - containerPort: 80
      volumeMounts:
        - name: app-data           # 必须与下方 spec.volumes[].name 完全一致
          mountPath: /my-vol       # 容器内部看到的挂载目录路径
  volumes:
    - name: app-data
      persistentVolumeClaim:
        claimName: local-path-pvc  # 必须与同命名空间下的 PVC metadata.name 一致
EOF
```

### 第 4 步：核对 Pod、PVC 与自动生成的 PV 绑定结果

Pod 调度完成后，Provisioner 会自动在目标节点创建底层卷并完成 `PVC <-> PV` 绑定：

```bash
kubectl get pod,pvc,pv
```

```text
NAME                  READY   STATUS    RESTARTS   AGE
pod/pod-with-volume   1/1     Running   0          18s

NAME                                   STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   AGE
persistentvolumeclaim/local-path-pvc   Bound    pvc-9b2f4e1a-7c3d-4a8e-b120-5e8d9f0a1b2c   100Mi      RWO            local-path     42s

NAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM                    STORAGECLASS   AGE
persistentvolume/pvc-9b2f4e1a-7c3d-4a8e-b120-5e8d9f0a1b2c   100Mi      RWO            Delete           Bound    default/local-path-pvc   local-path     19s
```

### 第 5 步：验证跨 Pod 重建的数据持久化

```bash
# 1. 在当前 Pod 的挂载目录写入一条持久化标记
kubectl exec pod-with-volume -- sh -c 'echo "persisted-at-$(date +%s)" > /my-vol/check.txt'

# 2. 删除并重建 Pod（保留 PVC 不动）
kubectl delete pod pod-with-volume
# 重新执行上方第 3 步的 kubectl apply 创建同名 Pod 后，再次读取文件：
kubectl exec pod-with-volume -- cat /my-vol/check.txt
```

```text
persisted-at-1734412800
```

文件完好无损，说明数据已彻底脱离旧容器的临时可写层！

## 静态供给 vs 动态供给核心差异

在没有 CSI 动态插件的老旧自建环境（例如已有固定 NFS 目录）中，则需管理员先手动写一份 `kind: PersistentVolume` 静态清单，再由用户创建匹配 `storageClassName`、`accessModes` 与 `capacity` 的 PVC 进行静态绑定。现代云原生环境 95% 以上场景都应优先使用 **StorageClass + CSI 动态供给**，避免繁琐的手动容量切片。

## 常见 PVC / Pod `Pending` 排障决策树

工作中遇到 PVC 一直 `Pending` 或 Pod 卡在 `ContainerCreating`，按以下顺序精准排查，99% 的问题都能在 2 分钟内定位：

```bash
# 1. 查看 PVC 事件（重点看 ProvisioningFailed 或 waiting for a volume to be created）
kubectl describe pvc local-path-pvc

# 2. 查看 Pod 事件（重点看 FailedScheduling 或 FailedAttachVolume / FailedMount）
kubectl describe pod pod-with-volume
```

| 报错线索（Events） | 根因定位 | 修复方案 |
| :--- | :--- | :--- |
| `no persistent volumes available for this claim and no storage class is set` | PVC 未写 `storageClassName` 且集群没有标记 `(default)` 的 StorageClass | 在 PVC 中显式指定 `storageClassName`，或给目标 SC 加上默认注解 |
| `waiting for first consumer to be created before binding` | SC 配置了 `WaitForFirstConsumer`，但目前还没有挂载它的 Pod | 属正常机制，创建引用该 PVC 的 Pod/StatefulSet 后自动绑定 |
| `pod has unbound immediate PersistentVolumeClaims` | PVC 声明的 `accessModes`（如对块存储云盘请求 `RWX`）或容量超过可用静态 PV | 修改为存储驱动支持的访问模式（块存储用 `RWO`，多节点共享改用 NFS/CephFS StorageClass） |
| `Multi-Attach error for volume ... Volume is already exclusively attached to one node` | `RWO` 块存储卷仍挂载在旧节点，Deployment 默认 `RollingUpdate` 先启新 Pod 引发双节点争抢挂载 | 有状态单副本应用改用 `StatefulSet` 或将 Deployment 更新策略改为 `strategy.type: Recreate` |

> ⚠️ **经典线上事故警示（Multi-Attach 死锁）**：用普通 `Deployment` 挂载一块 `RWO` 云盘做滚动升级时，Kubernetes 会先在节点 B 拉起新 Pod 再停掉节点 A 的旧 Pod，结果新 Pod 因云盘还挂在节点 A 永远卡死在 `ContainerCreating`，导致发布卡死。需要持久化独享块存储的服务，请务必使用 **`StatefulSet`**（配合 `volumeClaimTemplates`）或 **`Recreate`** 策略！
