## 清单安全审计：加固设计与实验红线

拿到一套外部或教学版 Dashboard 部署清单时，切勿闭眼 `kubectl apply` 上生产，必须先审计**权限范围、容器安全上下文与启动参数**。

<details>
<summary>📄 展开参考清单核心骨架（Namespace / Service / Deployment 结构速览）</summary>

```yaml
apiVersion: v1
kind: Service
metadata:
  name: kubernetes-dashboard
  namespace: kubernetes-dashboard
spec:
  type: ClusterIP          # 严禁公网直接用 NodePort
  ports:
    - name: https          # 生产标准：443 -> 容器 8443（教学免证书版常临时改为 9090）
      port: 443
      targetPort: 8443
  selector:
    k8s-app: kubernetes-dashboard
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: kubernetes-dashboard
  namespace: kubernetes-dashboard
spec:
  replicas: 1
  template:
    spec:
      serviceAccountName: kubernetes-dashboard
      containers:
        - name: kubernetes-dashboard
          image: kubernetesui/dashboard:v2.7.0
          args:
            - --auto-generate-certificates
            - --namespace=kubernetes-dashboard
          ports:
            - containerPort: 8443
```

</details>

### 1. 值得复用的纵深防御基线

```yaml
# 加固 1：用 resourceNames 把 Secret 权限死锁在 Dashboard 自己的 3 个对象上
kind: Role
apiVersion: rbac.authorization.k8s.io/v1
metadata:
  name: kubernetes-dashboard
  namespace: kubernetes-dashboard
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["kubernetes-dashboard-key-holder", "kubernetes-dashboard-certs", "kubernetes-dashboard-csrf"]
    verbs: ["get", "update", "delete"]
```

```yaml
# 加固 2：禁提权、只读根文件系统、非 Root UID 与默认 Seccomp
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  runAsUser: 1001
  runAsGroup: 2001
  seccompProfile: { type: RuntimeDefault }
```

### 2. 上生产必须剔除的实验妥协参数

教学清单常为了免证书而加入以下参数，并将 Service 从 HTTPS `443 → 8443` 改为明文 HTTP `9090`：

```yaml
args:
  - --enable-skip-login              # ⚠️ 允许跳过登录，直接借用 Dashboard 自身 SA
  - --disable-settings-authorizer    # ⚠️ 关闭设置项鉴权
  - --enable-insecure-login          # ❌ 严禁生产：明文 HTTP 传 Bearer Token
  - --insecure-bind-address=0.0.0.0  # ❌ 严禁生产：全网卡监听 9090 明文端口
```

> ❌ **高危反模式：带实验参数上生产，或全员共用一个绑定 `cluster-admin` 的永久 Token**
> 生产清单必须删净上述四条参数、仅留 HTTPS `8443` 与默认 `ClusterIP`。更不能全员共用永久超管令牌——一旦成员离职或凭据泄露，既无法单独吊销，API Server 审计日志也全是同一个 `admin-user`。

## 部署清单与签发短期最小权限令牌

清理掉实验妥协参数、保留 HTTPS `443 -> 8443` 后，应用生产清单并等待全部 Pod 就绪：

```bash
# 1. 应用加固后的官方清单并等待全部 Pod 就绪
kubectl apply -f dashboard-prod.yaml
kubectl -n kubernetes-dashboard wait --for=condition=ready pod --all --timeout=120s
kubectl -n kubernetes-dashboard get pod,svc
```

~~~text
NAME                                         READY   STATUS    AGE
pod/dashboard-metrics-scraper-5c66b9-t9x2k   1/1     Running   42s
pod/kubernetes-dashboard-78f87ddfc-4p8vm     1/1     Running   42s
service/kubernetes-dashboard        ClusterIP   10.96.45.118   443/TCP
~~~

> 💡 **端口对照说明**：上面的 `443/TCP` 对应**加固后的生产 HTTPS 清单**（Service 端口 `443` 转发到容器 `8443`），因此下方 `port-forward` 映射为 `8443:443`；若你用的是未删实验参数的本地免证书教学清单，Service 暴露的会是明文 `9090/TCP`（此时本地转发为 `9090:9090`，绝不可用于生产）。

K8s 1.24+ 已取消为 ServiceAccount 自动签发永不过期 Secret，应使用 `TokenRequest` 签发**短期 JWT**，默认授予内置只读角色 `view`：

```bash
# 2. 创建只读看板账号、绑定 ClusterRole/view 并签发 1 小时短期令牌
kubectl -n kubernetes-dashboard create serviceaccount dashboard-viewer
kubectl create clusterrolebinding dashboard-viewer-readonly \
  --clusterrole=view --serviceaccount=kubernetes-dashboard:dashboard-viewer
kubectl -n kubernetes-dashboard create token dashboard-viewer --duration=1h

# 3. 用 auth can-i 实测权限边界（预期依次返回 yes / no）
kubectl auth can-i list pods -A --as=system:serviceaccount:kubernetes-dashboard:dashboard-viewer
kubectl auth can-i get secrets -A --as=system:serviceaccount:kubernetes-dashboard:dashboard-viewer
```

## 四种接入方式安全评级

| 访问方式 | 接入命令 / 架构 | 定位与评级 |
| :--- | :--- | :--- |
| **`kubectl proxy`** | `kubectl proxy` 后访 `http://127.0.0.1:8001/.../https:kubernetes-dashboard:/proxy/` | 仅绑回环、复用 `kubeconfig` TLS，个人调试首选 ⭐⭐⭐⭐⭐ |
| **`kubectl port-forward`** | `kubectl -n kubernetes-dashboard port-forward svc/kubernetes-dashboard 8443:443` | 默认仅绑 `127.0.0.1`，适合临时直连 ⭐⭐⭐⭐ |
| **内网 Ingress + OIDC** | Ingress TLS 终结 + OAuth2 Proxy / Dex SSO + 审计日志 | 团队生产统一入口标准 ⭐⭐⭐⭐⭐ |
| **公网 `NodePort`** | `type: NodePort` 开放 `30000–32767` | **严禁公网节点使用** ⭐ |

> ⚠️ **生产避坑：在带公网 IP 的宿主机敲 `port-forward --address 0.0.0.0`**
> 若安全组碰巧放行该端口，等于绕过 Ingress 网关把集群面板直接推给全网扫描器。个人调试务必保持默认 `127.0.0.1` 回环绑定。

> 🧠 **核心直觉**：Dashboard 的安全底线靠三道锁守住——清单清零实验参数、RBAC 坚持只读最小权限 + 短期令牌、接入严守内网隧道或 OIDC 网关。

<details class="micro-quiz">
<summary>🤔 现场微思考：给 <code>dashboard-viewer</code> 绑定了内置只读角色 <code>ClusterRole/view</code> 后，登录 Dashboard 却看不到 <code>Secret</code> 明文且不能打开容器终端（Exec）。这是漏配权限了吗？</summary>

**不是漏配，而是 `view` 角色刻意划出的安全红线！** 读取 `Secret` 等同于导出集群密码与高权限令牌，`pods/exec` 等同于拿到容器 Shell，两者都可瞬间提权，因此官方默认将其排除在 `view` 之外。确需排障时应按单命名空间审批最小 `RoleBinding`，切勿随手升为 `cluster-admin`。

</details>
