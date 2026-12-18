## 从一次“半夜删 Pod 毁灭现场”的线上排障说起

凌晨两点告警响起，生产环境的 `order-api` 陷入 `CrashLoopBackOff`。值班新人第一反应顺手敲了 `kubectl delete pod` 想“重启恢复”，结果新拉起的 Pod 照样秒崩，还把崩溃前的现场事件与旧容器日志一并清零。老手接手后只敲了两条命令——`describe` 配 `logs --previous`——30 秒就从 `Exit Code: 137` 锁死了根因是容器内存超限触发 `OOMKilled`。

## 命名空间（Namespace）与全局视图巡检

Kubernetes 通过 **Namespace** 在同一集群内划分资源配额、RBAC 与 DNS 逻辑隔离边界，初始化后自带四个系统命名空间：

- **`default`**：未显式传 `-n` 时的默认工作空间。
- **`kube-system`**：控制面静态 Pod、CoreDNS、CNI 插件与 `kube-proxy` 所在区。
- **`kube-public`**：所有用户（含未认证请求）默认可读的公共信息区。
- **`kube-node-lease`**：存放各节点 Lease 心跳对象，大幅降低高频心跳对 `etcd` 的写压力。

巡检时，第一条习惯命令永远是带上 `-A`（`--all-namespaces`）拉全量视图：

```bash
kubectl get pods -A -o wide
```

~~~text
NAMESPACE     NAME                                   READY   STATUS    RESTARTS      AGE   IP              NODE
kube-system   calico-kube-controllers-6d7b9c-x9k2p   1/1     Running   0             14d   10.244.0.4      controlplane
kube-system   coredns-7c65d6cfc9-4h2vn               1/1     Running   0             14d   10.244.0.2      controlplane
kube-system   etcd-controlplane                      1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-apiserver-controlplane            1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-controller-manager-controlplane   1/1     Running   1 (12d ago)   14d   192.168.10.10   controlplane
kube-system   kube-proxy-5n4lp                       1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-scheduler-controlplane            1/1     Running   1 (12d ago)   14d   192.168.10.10   controlplane
~~~

> 💡 **观察要点**：`etcd` 与 `kube-apiserver` 使用宿主机 IP `192.168.10.10`，而 `coredns` 使用 `10.244.0.2`。原因是控制面组件声明了 `hostNetwork: true`，直接共享宿主机网络栈，避免在 CNI 网络就绪前陷入启动死循环。

## 读懂 Pod 生命周期状态机

Pod 是调度的最小原子单元（内部容器共享网络命名空间与存储卷）。遇到告警先对照状态机判断卡在哪个环节：

~~~text
  Pending（待调度 / 等待卷绑定或节点资源）
     │
     ├──▶ ContainerCreating（建沙盒、拉镜像、挂卷）
     │         ├── ImagePullBackOff / ErrImagePull（镜像名错、缺 imagePullSecret、仓库超时）
     │         └── CreateContainerConfigError（引用的 ConfigMap / Secret 不存在）
     │
     ▼
  Running（容器已拉起且至少一个在运行）
     ├── CrashLoopBackOff（启动即崩，kubelet 按 10s/20s/40s... 指数退避重启）
     ├── OOMKilled（退出码 137 = 128 + SIGKILL，内存撞破 limits.memory 被内核强杀）
     └── Running 但 READY 0/1（Readiness 探针失败，已被自动移出 Service Endpoints）
     │
     ▼
  Succeeded（Job 正常退出码 0） / Failed（异常退出且 restartPolicy 不再重启）
~~~

## 黄金四步排障法：30 秒定位异常 Pod

面对异常 Pod `order-api-6f9c8-k2m7z`（位于 `prod` 命名空间），**切忌直接删除重启**，按以下四步保现场、查根因：

```bash
# 1. 全局过滤所有非 Running / Succeeded 的异常 Pod
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# 2. 查完整状态与 Events 时间线（80% 的调度、镜像、挂载和探针根因都在最下方）
kubectl describe pod order-api-6f9c8-k2m7z -n prod

# 3. 同时查看当前容器日志与“上一次崩溃退出前”的遗言日志（--previous 极其关键！）
kubectl logs order-api-6f9c8-k2m7z -n prod --tail=100
kubectl logs order-api-6f9c8-k2m7z -n prod --previous

# 4. 按时间排序查命名空间事件，捕捉 Quota、Evicted 或节点压力告警
kubectl get events -n prod --sort-by='.lastTimestamp'
```

典型 `kubectl describe pod` 线索一眼锁死 `OOMKilled`：

~~~text
Containers:
  order-api:
    State:          Waiting
      Reason:       CrashLoopBackOff
    Last State:     Terminated
      Reason:       OOMKilled
      Exit Code:    137
    Ready:          False
    Restart Count:  6
Events:
  Warning  BackOff  1m (x32 over 12m)  kubelet  Back-off restarting failed container order-api
~~~

看到 `Reason: OOMKilled` 与 `Exit Code: 137`（`128 + 9`，对应内核 `SIGKILL`），立刻即可排除业务代码普通异常，转而排查内存泄漏、容器 `resources.limits.memory` 配额过低或运行时堆上限（如 JVM `-Xmx`）未感知 cgroup 限制。

## 高危反模式与生产避坑

> ❌ **高危反模式：遇到 `CrashLoopBackOff` 还没留日志就直接 `kubectl delete pod`**
> 删除 Pod 会连同本机容器崩溃前的 `--previous` 日志和事件一并销毁，不仅无法根治反复崩溃，还会彻底丧失排障第一现场。在有日志采集兜底前，务必先完成 `describe` 与 `logs --previous` 留证。

> ⚠️ **生产避坑：不核对上下文或漏写 `-n` 导致误操作**
> 1. 裸敲 `kubectl get pods` 仅看当前默认命名空间，排障务必显式带 `-n <ns>` 或 `-A`。
> 2. 多集群环境下执行任何写操作（`apply`/`delete`/`scale`）前，先跑 `kubectl config current-context` 确认自己不在生产集群上下文里。

> 🧠 **核心直觉**：排障的铁律是“先保现场、再看状态机”——`describe` 的 Events 交代调度与运行时死因，`logs --previous` 还原进程临终遗言。
