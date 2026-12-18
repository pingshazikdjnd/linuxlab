> 📖 **阅读与对照模式**：沙盒未部署 K8s 集群，本关从攻防视角拆解 Dashboard 架构与 RBAC 鉴权边界，建议对照集群研读。

## 从一次“Dashboard 裸奔导致全集群沦陷挖矿”说起

某团队为了图省事，将 Kubernetes Dashboard 以 `NodePort` 直接暴露在带公网 IP 的节点上，顺手开启了 `--enable-skip-login`，又把 Dashboard 自身的 `ServiceAccount` 绑上了 `cluster-admin`。上线不到两小时，自动化公网扫描器便顺着免密后台下发了恶意 DaemonSet，整套生产集群 CPU 瞬间被挖矿进程打满 100%。

Dashboard 从来不是“装完就能用”的普通网页工具，它是直连集群心脏 `kube-apiserver` 的高危入口——部署前必须先吃透它的代理透传机制与 RBAC 鉴权边界。

## Kubernetes Dashboard 的组件协作架构

在经典 v2 架构（也是配套示例清单采用的架构）中，Dashboard 运行于独立的 `kubernetes-dashboard` 命名空间，由两大工作负载协同工作：

~~~text
  浏览器（仅限可信内网 / 本地隧道）
     │  Bearer Token (ServiceAccount / OIDC)
     ▼
  Service: kubernetes-dashboard (ClusterIP)
     │
     ▼
  Deployment: kubernetes-dashboard ──────────▶ kube-apiserver（透传登录用户提交的 Token 鉴权！）
     │  (内部请求资源水位趋势图)
     ▼
  Service: dashboard-metrics-scraper (:8000)
     │
     ▼
  Deployment: dashboard-metrics-scraper ─────▶ Metrics Server (metrics.k8s.io API)
~~~

- **`kubernetes-dashboard`**：核心前后端服务，采用**令牌透传**（Token Passthrough）机制——它自身默认只握有极小的命名空间权限，用户在页面能看能改哪些资源，**完全取决于登录时提交的 Token 在 RBAC 中被授予的权限**。
- **`dashboard-metrics-scraper`**：指标采集辅助组件，定期通过 `metrics.k8s.io` API 拉取节点与 Pod 的 CPU/内存时序数据供前端绘图。

> 💡 **架构演进提示**：Dashboard v3（v7.x Helm Chart）已拆分为 `api`、`web`、`auth`、`metrics-scraper` 多微服务并内置网关强制 HTTPS；无论版本如何演进，**最小权限 RBAC、短期令牌与禁止公网裸奔**三条红线完全不变。

## 核心基石：Kubernetes RBAC 鉴权模型

请求抵达 `kube-apiserver` 必须连过三关：**认证（Authentication，你是谁）→ 鉴权（Authorization，你能做什么）→ 准入控制（Admission Control，对象是否合规）**。RBAC（`rbac.authorization.k8s.io/v1`）由四大对象精确划界：

| 对象类型 | 作用域 | 核心职责 |
| :--- | :--- | :--- |
| **`Role`** | 单个 Namespace | 定义“允许对哪些资源（`resources`）执行哪些动词（`verbs`）”的权限集合 |
| **`ClusterRole`** | 整个集群（含 Node、PV） | 定义集群级资源或跨命名空间复用的权限集合 |
| **`RoleBinding`** | 单个 Namespace | 将 `Role` 或 `ClusterRole` 绑给主体（User / Group / ServiceAccount），**仅在该命名空间生效** |
| **`ClusterRoleBinding`** | 整个集群 | 将 `ClusterRole` 绑给主体，**在集群全部命名空间全局生效** |

一条最小权限 RBAC 规则通过 `apiGroups`、`resources`、`verbs`（及可选 `resourceNames`）精细锁定：

```yaml
rules:
  # 仅允许读取 default 命名空间下的 Pod 与日志，严禁读写 Secret 或 exec 进容器
  - apiGroups: [""]                      # "" 表示核心 API 组（v1）
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
```

- **高危权限警戒线**：`create`、`patch`、`delete`、`impersonate`、`escalate`、`bind`，以及 `pods/exec`（等价拿到容器 Shell）与 `secrets` 的 `get`/`list`（等价明文导出全集群凭据）。
- **`cluster-admin` 是核武器**：内置 `ClusterRole/cluster-admin` 拥有 `["*"]` 全通配权限，**绝不应作为日常看板账号随意下发**。

> ❌ **高危反模式：把“免登录开关 + 高权限 SA + 公网端口”凑成三连致命组合**
> 只要同时出现公网 `NodePort`/`LoadBalancer`、`--enable-skip-login` 与 `cluster-admin` 绑定，就等于把集群 Root 控制台敞开给全互联网。下一节我们将逐行审计部署清单中的安全加固项与实验妥协红线。
