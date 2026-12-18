> 📖 **阅读与对照模式**：沙盒未部署 Kubernetes 集群，本关剖析单节点控制面架构、Pod 状态机与巡检排障，建议结合本机 `kind`/`k3s` 对照。

## 从一次“刚搭好集群，Pod 却一直 Pending”的尴尬说起

刚用 `kubeadm init` 搭好一台单节点实验集群，节点状态已是绿油油的 `Ready`，可你兴冲冲部署的第一个 Nginx Pod 却死活卡在 `Pending`。CPU 和内存几乎全空，为什么调度器就是不肯放行？答案藏在控制面节点默认自带的 `NoSchedule` 污点里——想读懂这类表象背后的根因，必须先看清控制面与节点组件的协作全貌。

## 单节点集群如何运转：声明式控制循环

生产环境通常由多台高可用**控制面节点（Control Plane）**与大批**工作节点（Worker Node）**组成；本地开发、CI 或轻量边缘场景常将二者合一构成**单节点集群**（如 `kubeadm` 单机、`k3s`、`kind`、`minikube`）。

无论集群规模大小，Kubernetes 的核心哲学始终是**声明式控制循环（Reconciliation Loop）**：一切状态变更经由唯一入口 `kube-apiserver` 持久化至 `etcd`，其他组件通过 List-Watch 持续比对“期望状态（Spec）”与“实际状态（Status）”并自动纠偏：

~~~text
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
~~~

## 控制面与节点核心组件职责

| 组件 | 层级 | 部署形态（kubeadm） | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`kube-apiserver`** | 控制面 | 静态 Pod（`kube-system`） | 集群唯一 REST 入口，承接认证、RBAC 鉴权、准入控制与 `etcd` 读写代理 |
| **`etcd`** | 控制面 | 静态 Pod（`kube-system`） | 基于 Raft 的分布式键值库，存储全部集群状态与密钥（生产务必定期快照） |
| **`kube-scheduler`** | 控制面 | 静态 Pod（`kube-system`） | 监听未绑定节点的 Pod，综合资源、亲和性与污点容忍度决策目标 Node |
| **`kube-controller-manager`** | 控制面 | 静态 Pod（`kube-system`） | 运行 Deployment、ReplicaSet、Node、Endpoint 等控制器，驱动状态收敛 |
| **`kubelet`** | 每节点 | 宿主机 systemd 服务 | 节点大管家，接收 PodSpec、调用 CRI 拉起容器、执行探针并上报心跳 |
| **`kube-proxy`** | 每节点 | DaemonSet Pod | 监听 Service 与 EndpointSlice，在节点维护 iptables / IPVS 负载均衡规则 |
| **`CoreDNS`** | 插件 | Deployment（`kube-system`） | 集群内部 DNS，将 `<svc>.<ns>.svc.cluster.local` 解析为 ClusterIP |

## 校验集群连通性与单节点污点排障

拿到集群 `kubeconfig`（默认 `~/.kube/config`）后，先核验入口与节点角色：

```bash
# 查看 API Server 与 CoreDNS 入口
kubectl cluster-info

# 查看节点状态、角色、版本及内部 IP
kubectl get nodes -o wide
```

~~~text
$ kubectl get nodes -o wide
NAME           STATUS   ROLES           AGE   VERSION   INTERNAL-IP     CONTAINER-RUNTIME
controlplane   Ready    control-plane   14d   v1.31.2   192.168.10.10   containerd://1.7.20
~~~

当单节点集群上的业务 Pod 始终停在 `Pending` 时，检查节点污点即可真相大白：

```bash
# 1. 查看控制面节点的 Taints 污点
kubectl describe node controlplane | grep -A 3 Taints

# 2. 仅限单机实验环境：移除控制面 NoSchedule 污点（末尾 `-` 表示删除）
kubectl taint nodes --all node-role.kubernetes.io/control-plane-
```

~~~text
Taints:             node-role.kubernetes.io/control-plane:NoSchedule
~~~

> ❌ **高危反模式：在多节点生产集群中移除控制面污点**
> 业务高负载 Pod 一旦调度到控制面节点并将 CPU、内存或磁盘 IO 打满，会直接引发 `etcd` 心跳超时与 `kube-apiserver` 雪崩，使整座集群丧失调度与恢复能力。移除污点仅限单机实验与边缘特例。
