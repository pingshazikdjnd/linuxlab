> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未部署 Kubernetes 集群，也未安装 `kubectl`。本关以安全架构视角深度剖析 Kubernetes Dashboard 的组件交互、RBAC（基于角色的访问控制）鉴权边界以及真实 YAML 清单中的安全配置陷阱，建议结合本机实验集群对照研读。

## Kubernetes Dashboard 的组件架构

Kubernetes Dashboard 是官方提供的 Web 集群管理界面，用于可视化查看 Deployment、Pod、Service、日志、事件与资源水位。在经典 v2 部署架构（也是本关附属清单 `assets/dashboard.yaml` 采用的架构）中，它运行在独立的 `kubernetes-dashboard` 命名空间，由两个核心工作负载协同工作：

```text
  浏览器 (仅限可信内网 / 隧道)
     │  Bearer Token (ServiceAccount / OIDC)
     ▼
  Service: kubernetes-dashboard (ClusterIP)
     │
     ▼
  Deployment: kubernetes-dashboard ──────────▶ kube-apiserver (使用登录用户提交的 Token 鉴权!)
     │  (内部请求监控趋势图)
     ▼
  Service: dashboard-metrics-scraper (:8000)
     │
     ▼
  Deployment: dashboard-metrics-scraper ─────▶ Metrics Server (metrics.k8s.io API)
```

- **`kubernetes-dashboard`**：核心 Web 前后端服务，采用**代理透传（Impersonation / Token Passthrough）**机制——它本身极少拥有集群高权限，你在浏览器能看到或修改哪些资源，**完全取决于你登录时提交的 Token（或 Kubeconfig）在 RBAC 中被授予的权限**。
- **`dashboard-metrics-scraper`**：独立指标采集辅助组件，定期通过 `metrics.k8s.io` API 拉取节点与 Pod 的 CPU/内存时序数据并缓存供前端绘图。

> 💡 **架构演进提示**：Kubernetes Dashboard v3（v7.x Helm Chart）已全面转向基于 Helm 的多微服务架构（`api`、`web`、`auth`、`metrics-scraper` 拆分，内置 Kong 网关强制 HTTPS）。但无论 v2 还是 v3，**RBAC 最小权限边界、Token 生命周期管理与禁止公网裸奔**的安全原则完全一致。

## 核心基石：理解 Kubernetes RBAC 鉴权模型

Kubernetes 的 API Server 在接收任何请求时，必须依次通过三道关卡：**认证（Authentication，你是谁）→ 鉴权（Authorization，你能做什么）→ 准入控制（Admission Control，对象是否合规）**。其中 RBAC（`rbac.authorization.k8s.io/v1`）由四大对象构成：

| 对象类型 | 作用域 | 核心职责 |
| :--- | :--- | :--- |
| **`Role`** | 单个 Namespace 内 | 定义“允许对哪些资源（`resources`）执行哪些动词（`verbs`）”的权限集合 |
| **`ClusterRole`** | 整个集群（含 Node、PV 等无命名空间资源） | 定义跨命名空间或集群级资源的权限集合 |
| **`RoleBinding`** | 单个 Namespace 内 | 把 `Role` 或 `ClusterRole` 绑定给主体（User / Group / ServiceAccount），**生效范围严格限制在该命名空间内** |
| **`ClusterRoleBinding`** | 整个集群 | 把 `ClusterRole` 绑定给主体，**在集群所有命名空间全局生效** |

### 权限规则的三要素拆解

一条典型的 RBAC 规则由 `apiGroups`、`resources`、`verbs`（以及可选的 `resourceNames`）精确框定：

```yaml
rules:
  # 仅允许读取和查看 default 命名空间下的 Pod 与日志，严禁增删改或读取 Secret
  - apiGroups: [""]                      # "" 代表核心 API 组（v1）
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
```

- **高危动词警戒线**：`create`、`patch`、`delete`、`impersonate`、`escalate`、`bind` 以及子资源 `pods/exec`（相当于进容器拿 Shell）、`secrets` 的 `get/list`（相当于明文读取集群全部密码与令牌）。
- **`cluster-admin` 是核武器**：内置 `ClusterRole/cluster-admin` 拥有 `apiGroups: ["*"]`、`resources: ["*"]`、`verbs: ["*"]` 的无限制超级权限，**绝不应作为日常看板账号随意下发**。

## 为什么 Dashboard 历来是集群攻防的重灾区

历史上多起著名的云原生挖矿与集群沦陷事件，根因都出在 Dashboard 的错误暴露组合上：
1. **公网直接暴露 NodePort / LoadBalancer**，让攻击者直接触达管理面板。
2. **开启 `--enable-skip-login`**，同时又把 Dashboard 自身的 `ServiceAccount` 绑上了 `cluster-admin`——相当于向全互联网敞开免密 Root 后台。
3. **明文 HTTP 传输长期有效的静态 Token**，中间人或代理日志极易截获凭证。

在下一节中，我们将逐行解剖本关配套清单 `assets/dashboard.yaml` 的安全设计与实验妥协项，并掌握正确的 ServiceAccount 令牌签发与安全访问姿势。
