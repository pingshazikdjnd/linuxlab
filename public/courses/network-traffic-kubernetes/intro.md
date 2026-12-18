> 📖 **阅读与对照模式**：沙盒未部署 K8s 集群，本关拆解 Pod 网络、Service 与 `kube-proxy` 转发链路，建议对照集群研读。

## 从一次“拿 `ping` 测 `ClusterIP` 引发的乌龙告警”说起

新同学排查微服务调用异常，顺手对 Service 的虚拟 IP 敲下 `ping 10.96.42.10`，屏幕显示 100% 丢包，立刻在群里拉响“集群网络全断”的最高级告警。老运维看了一眼直接笑了——服务明明在正常吐流量，只是因为 `ClusterIP` 根本不绑在任何真实网卡上，天然不响应 ICMP `ping`！

想彻底告别 K8s 网络排障中的盲人摸象，必须先吃透扁平 Pod 网络、Service 抽象与 `kube-proxy` 内核转发路径。

## Kubernetes 网络模型的三条公理

Kubernetes 借助 CNI 插件（Calico、Flannel、Cilium 等）摆脱了传统单机 Docker 的端口映射 NAT，确立三条扁平网络公理：

1. **每个 Pod 拥有独立且集群内唯一可路由的 Pod IP**，同一 Pod 内多容器共享该网络命名空间（直接通过 `localhost` 互通）。
2. **任意节点上的任意 Pod 可不经 NAT 直接访问其他节点的 Pod IP**（对方看到的源 IP 即真实 Pod IP）。
3. **宿主机节点上的进程（如 `kubelet`）可直接与本节点全部 Pod 通信**。

## 为什么有了 Pod IP 还需要 Service？

Pod 随时会因滚动升级、OOM 或节点驱逐而重建，每次重建都会换上**全新 Pod IP**。**Service** 通过标签选择器（`selector`）动态追踪一组健康 Pod，提供稳定不变的虚拟接入点（**ClusterIP**）与集群内部 DNS（`<svc>.<ns>.svc.cluster.local`）：

| 类型 | 地址与端口形态 | 访问范围 | 典型定位 |
| :--- | :--- | :--- | :--- |
| **`ClusterIP`**（默认） | 仅集群内部虚拟 IP（如 `10.96.42.10`） | 仅集群内部 Pod 与节点可达 | 微服务内部互调的默认标准 |
| **`NodePort`** | 在 `ClusterIP` 基础上，**全部节点**开放同一宿主机端口（`30000–32767`） | 外部经 `<任意节点IP>:<NodePort>` 可达 | 测试环境临时暴露、自建机房对接外部硬件 LB |
| **`LoadBalancer`** | 在 `NodePort` 基础上，自动联动云厂商控制器签发公网/内网 LB | 外部经云 LB IP / 域名可达 | 云上四层暴露、Ingress Controller 统一入口 |
| **`ExternalName`** | 不分配 IP，仅返回一条 DNS `CNAME` 记录 | 集群内部 | 映射集群外部托管数据库或第三方域名 |

## 揭秘 `kube-proxy` 与数据包转发全路径

`ClusterIP` 与 `NodePort` 的转发核心都在各节点 `kube-proxy` 维护的内核规则中。以外部访问 `<任意节点IP>:30080` 为例：

~~~text
  外部客户端 ──▶ Node A (192.168.10.11:30080)
                    │
                    ▼ [kube-proxy 维护的 iptables / IPVS / eBPF 转发规则]
                    │ 查 Service 关联的 EndpointSlice（健康后端 Pod IP 列表）
                    │ 选定一个后端 Pod（可能落在 Node B！）
                    │ 执行 DNAT：目标改写为 Pod IP (10.244.2.15:80)
                    │ （默认 externalTrafficPolicy: Cluster 会同时做 SNAT 保证回包经由 Node A）
                    ▼
                 [CNI 跨节点隧道 / BGP 路由] ──▶ Node B ──▶ Nginx Pod (10.244.2.15:80)
~~~

### 三种数据面转发模式对比

- **`iptables` 模式**：链式顺序匹配并按概率执行 DNAT，依赖简单；但 Service 超过数千个时规则暴增，查找开销退化为线性 `O(n)`。
- **`IPVS` 模式**：基于内核哈希表实现 `O(1)` 复杂度查找，支持轮询、最少连接（`lc`）等负载均衡算法，适合中大型生产集群。
- **Cilium eBPF 模式**：彻底替代 `kube-proxy` 与冗长 iptables 链，在内核 Socket/XDP 层查 eBPF Map 完成超低延迟转发。

## 高危反模式与生产避坑

> ⚠️ **生产避坑 1：拿 `ping <ClusterIP>` 验证服务是否存活**
> `ClusterIP` 只是内核规则匹配的目标虚拟地址，仅对 Service 定义的 TCP/UDP 端口生效，不处理 ICMP 回显包。验证 Service 连通性应使用 `curl`、`nc -zv` 或 `wget` 测试实际协议与端口。

> ⚠️ **生产避坑 2：忽略 `externalTrafficPolicy: Cluster` 与 `Local` 的取舍**
> 默认 `Cluster` 模式跨节点转发时会做 SNAT，导致**后端 Nginx 日志里记录的客户端 IP 全变成节点 IP**；改为 `Local` 可 100% 保留客户端真实源 IP 且零跨节点跳数，但**空节点（无本服务 Pod）会直接丢包**，必须配合云 LB 健康检查自动摘除空节点。
