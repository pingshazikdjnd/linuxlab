> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未部署 Kubernetes 集群，也未安装 `kubectl` 客户端。本关系统剖析单节点 Kubernetes 集群的控制面与数据面组件架构、Pod 生命周期状态机及生产巡检排查方法，建议结合本机 `kind`、`minikube`、`k3s` 或 `kubeadm` 实验集群同步实操。

## 单节点 Kubernetes 集群如何运转

在生产环境中，Kubernetes 通常由多台高可用**控制面节点（Control Plane）**与数十至上千台**工作节点（Worker Node）**组成；而在本地开发、CI 验证或轻量边缘场景中，常将控制面与工作节点合并在同一台主机上，构成**单节点集群（Single-Node Cluster）**（例如 `kubeadm` 单机模式、`k3s`、`kind`、`minikube`）。

无论规模大小，Kubernetes 的核心哲学始终是**声明式控制循环（Reconciliation Loop）**：所有状态变更都通过唯一入口 `kube-apiserver` 持久化到 `etcd`，其余组件通过 List-Watch 机制持续比对“期望状态（Spec）”与“实际状态（Status）”并自动纠偏。

```text
                      ┌───────────────────────────────────────────────┐
                      │           控制面 (Control Plane)              │
   kubectl / CI ─────▶│  kube-apiserver  ◀────▶  etcd (唯一状态存储)   │
   (HTTPS :6443)      │    ▲         ▲                                │
                      │    │         │                                │
                      │ kube-scheduler   kube-controller-manager      │
                      └────┼─────────┼────────────────────────────────┘
                           │ (Watch) │ (Watch & Reconcile)
                      ┌────▼─────────▼────────────────────────────────┐
                      │           节点代理层 (Node Components)         │
                      │  kubelet ──▶ CRI (containerd) ──▶ 业务 Pod    │
                      │  kube-proxy ──▶ iptables / IPVS 转发规则      │
                      └───────────────────────────────────────────────┘
```

## 控制面与节点核心组件职责拆解

| 组件 | 所属层级 | 部署形态（kubeadm） | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`kube-apiserver`** | 控制面 | 静态 Pod（`kube-system`） | 集群唯一 HTTP/REST 入口，负责认证（AuthN）、鉴权（RBAC）、准入控制（Admission）与 etcd 读写代理 |
| **`etcd`** | 控制面 | 静态 Pod（`kube-system`） | 基于 Raft 协议的分布式键值数据库，存储集群全部对象与密钥（生产必须做定期快照备份） |
| **`kube-scheduler`** | 控制面 | 静态 Pod（`kube-system`） | 监听尚未绑定节点的 Pod，综合资源余量、亲和性、污点容忍度打分并决策调度到哪台 Node |
| **`kube-controller-manager`** | 控制面 | 静态 Pod（`kube-system`） | 内置几十个控制器（Deployment/ReplicaSet/Node/Endpoint 等），维持副本数与状态收敛 |
| **`kubelet`** | 每个节点 | 宿主机 systemd 服务 | 节点的直接大管家，接收 PodSpec，调用 CRI 拉起容器、执行健康探针、上报节点心跳 |
| **`kube-proxy`** | 每个节点 | DaemonSet Pod | 监听 Service 与 EndpointSlice 变化，在节点维护 iptables 或 IPVS 规则以实现服务发现与负载均衡 |
| **`CoreDNS`** | 集群插件 | Deployment（`kube-system`） | 集群内部 DNS 服务，将 `my-svc.default.svc.cluster.local` 解析为对应 ClusterIP |

## 检查集群连通性与节点角色

拿到一个新集群的 `kubeconfig`（默认位于 `~/.kube/config`）后，第一步永远是确认当前上下文与节点健康状态：

```bash
# 查看集群 API Server 与 CoreDNS 入口
kubectl cluster-info

# 查看节点角色、状态、版本及内部 IP（-o wide 展示更多字段）
kubectl get nodes -o wide
```

典型单节点集群输出如下：

```text
$ kubectl cluster-info
Kubernetes control plane is running at https://192.168.10.10:6443
CoreDNS is running at https://192.168.10.10:6443/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy

$ kubectl get nodes -o wide
NAME           STATUS   ROLES           AGE   VERSION   INTERNAL-IP     OS-IMAGE             CONTAINER-RUNTIME
controlplane   Ready    control-plane   14d   v1.31.2   192.168.10.10   Ubuntu 22.04.4 LTS   containerd://1.7.20
```

## 单节点集群专属坑点：控制面污点（Taint）

使用 `kubeadm init` 初始化单节点集群后，控制面节点默认会带有一条 `NoSchedule` 污点，阻止普通业务 Pod 调度到控制面节点上。如果你发现业务 Pod 一直卡在 `Pending`，务必先检查节点污点：

```bash
kubectl describe node controlplane | grep -A 3 Taints
```

```text
Taints:             node-role.kubernetes.io/control-plane:NoSchedule
```

在单机实验环境中，需要显式移除这条污点（末尾的 `-` 表示删除），业务 Pod 才能正常调度：

```bash
kubectl taint nodes --all node-role.kubernetes.io/control-plane-
```

> ⚠️ **生产环境警告**：**严禁在多节点生产集群中移除控制面污点**。一旦业务高负载 Pod 调度到控制面节点把 CPU、内存或磁盘 IO 打满，会导致 `etcd` 心跳超时与 `kube-apiserver` 雪崩，使整个集群彻底失控。
