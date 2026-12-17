## 命名空间（Namespace）与全局视图排查

Kubernetes 通过 **Namespace** 在同一个物理集群内部划分逻辑隔离边界（资源配额、RBAC 权限、DNS 域名后缀均按命名空间隔离）。集群初始化后默认包含四个系统级命名空间：

- **`default`**：未指定 `-n` 参数时的默认业务命名空间。
- **`kube-system`**：存放控制面静态 Pod、CoreDNS、CNI 网络插件、kube-proxy 等核心系统组件。
- **`kube-public`**：所有用户（含未认证请求）默认可读的公共信息区（如 `cluster-info` ConfigMap）。
- **`kube-node-lease`**：每个节点对应的 Lease 心跳对象，大幅降低节点心跳对 `etcd` 的写入压力。

排查集群状态时，最常用的第一条命令是列出**全部命名空间**下的 Pod（`-A` 等价于 `--all-namespaces`）：

```bash
kubectl get pods -A -o wide
```

典型输出如下（直观展示单节点集群内控制面与网络插件的运行现状）：

```text
NAMESPACE     NAME                                   READY   STATUS    RESTARTS      AGE   IP              NODE
kube-system   calico-kube-controllers-6d7b9c-x9k2p   1/1     Running   0             14d   10.244.0.4      controlplane
kube-system   calico-node-7m8qx                      1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   coredns-7c65d6cfc9-4h2vn               1/1     Running   0             14d   10.244.0.2      controlplane
kube-system   coredns-7c65d6cfc9-8w9zt               1/1     Running   0             14d   10.244.0.3      controlplane
kube-system   etcd-controlplane                      1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-apiserver-controlplane            1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-controller-manager-controlplane   1/1     Running   1 (12d ago)   14d   192.168.10.10   controlplane
kube-system   kube-proxy-5n4lp                       1/1     Running   0             14d   192.168.10.10   controlplane
kube-system   kube-scheduler-controlplane            1/1     Running   1 (12d ago)   14d   192.168.10.10   controlplane
```

> 💡 **观察细节**：为什么 `etcd`、`kube-apiserver` 的 IP 是宿主机 IP `192.168.10.10`，而 `coredns` 是 `10.244.0.x`？因为控制面核心组件配置了 `hostNetwork: true`，直接共享宿主机网络命名空间，不依赖尚未就绪的 CNI 容器网络。

## 读懂 Pod 生命周期与典型异常状态

Pod 是 Kubernetes 调度的最小原子单元（内含共享网络命名空间与存储卷的一个或多个容器）。从创建到终止，Pod 经历以下阶段（Phase）与常见容器异常原因：

```text
Pending（待调度/等待镜像或卷）
   │
   ├──▶ ContainerCreating（创建沙盒、拉取镜像、挂载卷）
   │         ├── 异常：ImagePullBackOff / ErrImagePull（镜像名错误、私有仓库缺 imagePullSecret、网络超时）
   │         └── 异常：CreateContainerConfigError（引用的 ConfigMap / Secret 不存在）
   │
   ▼
Running（所有容器已创建且至少一个在运行）
   ├── 异常：CrashLoopBackOff（进程启动即退出，kubelet 按 10s/20s/40s... 指数退避重启）
   ├── 异常：OOMKilled（退出码 137，内存突破 limits.memory 被内核 OOM Killer 强杀）
   └── 异常：Running 但 READY 0/1（Readiness 探针失败，已被移出 Service Endpoints）
   │
   ▼
Succeeded（批处理 Job 正常退出码 0） / Failed（容器异常退出且不再重启）
```

## 黄金四步排查实战：遇到异常 Pod 怎么查？

假设命名空间 `prod` 中有一个名为 `order-api-6f9c8-k2m7z` 的 Pod 处于异常状态，切忌盲目删除重启（删除会毁灭现场日志），应按标准四步法逐层定位：

```bash
# 第 1 步：快速筛选所有非 Running/Completed 的异常 Pod
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# 第 2 步：查看 Pod 完整事件时间线（Events 段落几乎包含 80% 的调度与启动根因）
kubectl describe pod order-api-6f9c8-k2m7z -n prod

# 第 3 步：查看当前容器日志与“上一次崩溃退出前”的遗言日志（--previous 极关键！）
kubectl logs order-api-6f9c8-k2m7z -n prod --tail=100
kubectl logs order-api-6f9c8-k2m7z -n prod --previous

# 第 4 步：按时间倒序查看命名空间全局事件，捕捉关联的 Quota/Node/OOM 告警
kubectl get events -n prod --sort-by='.lastTimestamp'
```

典型的 `kubectl describe pod` 诊断线索示例（一眼锁定 OOMKilled）：

```text
Containers:
  order-api:
    State:          Waiting
      Reason:       CrashLoopBackOff
    Last State:     Terminated
      Reason:       OOMKilled
      Exit Code:    137
      Finished:     Thu, 17 Dec 2026 14:12:08 +0800
    Ready:          False
    Restart Count:  6
Events:
  Type     Reason     Age                From     Message
  ----     ------     ----               ----     -------
  Normal   Pulled     8m (x5 over 15m)   kubelet  Container image "registry.corp/order-api:v2.4" already present on machine
  Warning  BackOff    1m (x32 over 12m)  kubelet  Back-off restarting failed container order-api in pod order-api-6f9c8-k2m7z_prod
```

看到 `Reason: OOMKilled` 和 `Exit Code: 137`（`128 + 9 = SIGKILL`），即可确认不是代码逻辑报错，而是容器内存峰值超出了 `resources.limits.memory`（或 JVM `-Xmx` 未适配 cgroup 内存上限）。

## 常见操作反模式与避坑

> ❌ **反模式 1：直接执行 `kubectl get pods` 发现为空，就以为集群里什么都没跑**
> 不加 `-n` 时 `kubectl` 仅查询当前上下文的默认命名空间（通常是 `default`）。排查系统组件或排查“Pod 不见了”时，必须显式加上 `-n <namespace>` 或 `-A`。

> ⚠️ **反模式 2：在排查期间忘记核对 `current-context`，误操作生产集群**
> 多集群运维中同时管理 dev、staging、prod 是常态。执行任何写操作（`apply`、`delete`、`scale`）前，务必先确认 `kubectl config current-context`，避免把测试清理脚本跑进线上生产集群。
