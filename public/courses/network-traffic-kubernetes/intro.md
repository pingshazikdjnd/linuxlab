> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未部署 Kubernetes 集群，也未安装 `kubectl`。本关系统拆解 Kubernetes 四层网络转发全链路——从 CNI 扁平 Pod 网络到 Service 虚拟 ClusterIP、NodePort、Endpoints 与 `kube-proxy`（iptables/IPVS）内核转发机制，建议在多节点或 `kind` / `k3s` 集群中对照实操。

## Kubernetes 网络模型的三条根本公理

传统 Docker 单机桥接网络依赖端口映射和 NAT，到了跨主机多节点集群就会极其脆弱。Kubernetes 在设计之初就通过 CNI 插件（如 Calico、Flannel、Cilium）确立了三条简洁而强大的扁平网络公理：

1. **每个 Pod 拥有独立且唯一的集群内可路由 IP（Pod IP）**，同一 Pod 内的多个容器共享该网络命名空间（彼此可直接通过 `localhost` 通信）。
2. **任意节点上的任意 Pod 都可以不经过 NAT 直接访问其他节点上的 Pod IP**（Pod 看到的源 IP 就是对方的真实 Pod IP）。
3. **节点宿主机上的进程（如 `kubelet`）可以直接与本节点所有 Pod 通信**。

## 为什么有了 Pod IP 还需要 Service？

Pod 是易逝的（Ephemeral）：一旦滚动升级、节点宕机或 OOM 重建，新 Pod 会获得一个**全新的 Pod IP**。上游调用方不可能硬编码并手动追踪成百上千个动态变化的 Pod IP。

**Service** 通过**标签选择器（`selector`）**动态关联一组后端 Pod，为它们提供一个稳定不变的虚拟接入点（Virtual IP，即 **ClusterIP**）与集群内部 DNS 域名（`<svc>.<ns>.svc.cluster.local`）。

### Service 四种核心暴露类型对比

| 类型 | 分配的地址与端口 | 访问范围 | 典型定位 |
| :--- | :--- | :--- | :--- |
| **`ClusterIP`**（默认） | 仅集群内部虚拟 IP（如 `10.96.42.10`） | 仅集群内部 Pod 与节点可达 | 微服务内部互调的默认标准 |
| **`NodePort`** | 在 `ClusterIP` 基础上，**每台节点**开放同一个宿主机端口（默认 `30000–32767`） | 集群外部可通过 `<任意节点IP>:<NodePort>` 访问 | 测试环境快速暴露、自建机房外接硬件/云负载均衡后端 |
| **`LoadBalancer`** | 在 `NodePort` 基础上，自动调用云厂商控制器申请公网/内网 LB 入口 | 外部直接通过云 LB IP/域名访问 | 云上生产环境四层暴露、Ingress Controller 入口 |
| **`ExternalName`** | 不分配 IP，仅返回一条 DNS `CNAME` 记录 | 集群内部 | 映射集群外部托管数据库或第三方域名 |

## 揭秘 `kube-proxy` 与数据包转发全路径

很多人误以为 `ClusterIP` 绑在某张真实网卡上，甚至拿 `ping <ClusterIP>` 去测通不通——结果必然 100% 丢包！因为 **`ClusterIP` 只是一个存在于内核转发规则（iptables / IPVS）中的虚拟 IP，没有任何网卡或进程真正持有它**。

以一个外部请求访问 `<任意节点IP>:30080`（NodePort）为例，完整转发链路如下：

```text
  外部客户端 ──▶ Node A (192.168.10.11:30080)
                    │
                    ▼ [kube-proxy 维护的 iptables / IPVS 规则]
                    │ 查询 Service 背后的 EndpointSlice (后端健康 Pod IP 列表)
                    │ 随机/轮询选中其中一个后端 Pod（可能落在 Node B 上！）
                    │ 执行 DNAT: 目标改写为 Pod IP (10.244.2.15:80)
                    │ （默认 externalTrafficPolicy: Cluster 还会做 SNAT 保证回包经由 Node A）
                    ▼
                 [CNI 跨节点隧道 / BGP 路由] ──▶ Node B ──▶ Nginx Pod (10.244.2.15:80)
```

### `iptables` vs `IPVS` vs `eBPF` 模式对比

- **`iptables` 模式**：通过链式线性匹配规则执行概率随机（`--probability`）DNAT。规则清晰、依赖少，但当集群 Service 突破数千个时，规则数暴增导致线性匹配延迟上升（`O(n)`）。
- **`IPVS` 模式**：基于 Linux 内核哈希表（`O(1)` 复杂度），支持轮询、最少连接（`lc`）等丰富负载均衡算法，适合中大型生产集群。
- **Cilium eBPF 模式**：彻底绕过 `kube-proxy` 与冗长 iptables 链，直接在内核 Socket/XDP 层通过 eBPF Map 完成超高性能转发。

> 💡 **生产进阶细节：`externalTrafficPolicy: Cluster` vs `Local`**
> - 默认 **`Cluster`**：访问集群任意一台节点的 NodePort 都能转发到其他节点的后端 Pod，但因为做了 SNAT，**Nginx 日志里看到的客户端源 IP 会变成节点 IP**，且多了一次跨节点网络跳数。
> - 设为 **`Local`**：仅转发给**本节点上运行的后端 Pod**，不做 SNAT，**100% 保留客户端真实源 IP** 且零跨节点转发；但代价是如果某节点上没有运行该服务的 Pod，发往该节点的流量会被直接丢弃（需配合云 LB 健康检查剔除空节点）。
