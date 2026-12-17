## 逐段解剖部署清单：`assets/dashboard.yaml`

本关目录配套的 `assets/dashboard.yaml` 是一份典型的**教学/实验定制版**部署清单。在真实工程审计中，拿到一份社区或内部 YAML 后，必须先读懂它的**权限配置、容器安全上下文（SecurityContext）与实验妥协参数**，绝不能闭眼直接 `kubectl apply` 到生产集群。

### 1. 值得学习的最小权限与容器加固设计

在清单的 `Role` 与 `Deployment` 段落中，官方默认配置体现了极佳的纵深防御意识：

```yaml
# 亮点 1：使用 resourceNames 将 Secret 访问死死锁在 Dashboard 自己的 3 个对象上
kind: Role
apiVersion: rbac.authorization.k8s.io/v1
metadata:
  name: kubernetes-dashboard
  namespace: kubernetes-dashboard
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames:
      - "kubernetes-dashboard-key-holder"
      - "kubernetes-dashboard-certs"
      - "kubernetes-dashboard-csrf"
    verbs: ["get", "update", "delete"]
```

```yaml
# 亮点 2：容器级安全上下文全面收紧（无特权、只读根文件系统、非 Root UID、默认 Seccomp）
spec:
  securityContext:
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: kubernetes-dashboard
      image: kubernetesui/dashboard:v2.6.0
      securityContext:
        allowPrivilegeEscalation: false   # 禁止通过 setuid 等方式提权
        readOnlyRootFilesystem: true      # 根文件系统只读，仅 /tmp 挂载 emptyDir
        runAsUser: 1001                   # 以非 root 普通用户运行进程
        runAsGroup: 2001
```

### 2. 必须警惕的实验环境妥协参数（生产红线！）

仔细看清单中为了适配本地教学实验而加入的 `args` 与 `Service` 修改：

```yaml
args:
  - --namespace=kubernetes-dashboard
  - --enable-skip-login              # ⚠️ 危险：允许点击“跳过”直接以 Dashboard 自身 SA 身份登录
  - --disable-settings-authorizer    # ⚠️ 危险：关闭对设置 ConfigMap 的鉴权校验
  - --enable-insecure-login          # ❌ 严禁生产：允许通过明文 HTTP 提交 Bearer Token
  - --insecure-bind-address=0.0.0.0  # ❌ 严禁生产：在所有网卡接口监听 9090 明文 HTTP 端口
```

```yaml
kind: Service
apiVersion: v1
metadata:
  name: kubernetes-dashboard
  namespace: kubernetes-dashboard
spec:
  ports:
    - port: 9090        # 实验清单把默认的 HTTPS 443 -> 8443 改成了明文 HTTP 9090
      targetPort: 9090
  selector:
    k8s-app: kubernetes-dashboard
```

> ❌ **生产安全红线**：部署生产环境时，**必须彻底删除上述四条实验参数**，坚持仅暴露 HTTPS `8443` 端口，并保持默认的 `ClusterIP` 类型不直接暴露到外网。

## 部署清单与签发短期 ServiceAccount 令牌

在实验集群中部署并等待 Pod 就绪的标准工作流如下：

```bash
# 1. 应用清单并等待 kubernetes-dashboard 命名空间内全部 Pod 就绪
kubectl apply -f dashboard.yaml
kubectl -n kubernetes-dashboard wait --for=condition=ready pod --all --timeout=120s

# 2. 核对生成的 Pod、Service 与 RBAC 绑定状态
kubectl -n kubernetes-dashboard get pod,svc,sa
```

典型输出如下：

```text
NAME                                         READY   STATUS    RESTARTS   AGE
pod/dashboard-metrics-scraper-5c66b9-t9x2k   1/1     Running   0          42s
pod/kubernetes-dashboard-78f87ddfc-4p8vm     1/1     Running   0          42s

NAME                                TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)    AGE
service/dashboard-metrics-scraper   ClusterIP   10.96.182.44    <none>        8000/TCP   42s
service/kubernetes-dashboard        ClusterIP   10.96.45.118    <none>        9090/TCP   42s

NAME                                  SECRETS   AGE
serviceaccount/default                0         42s
serviceaccount/kubernetes-dashboard   0         42s
```

### 创建最小权限登录账号并签发有时效 Token（K8s 1.24+ 标准）

自 Kubernetes 1.24 起，创建 `ServiceAccount` **不再自动生成永不过期的 Secret Token**，而是强制推广通过 `TokenRequest` API 签发**带过期时间的 Bound ServiceAccount Token**：

```bash
# 1. 创建专用的看板只读账号（生产优先绑定内置只读 ClusterRole: view，而非 cluster-admin！）
kubectl -n kubernetes-dashboard create serviceaccount dashboard-viewer

# 2. 按最小权限原则授予全局只读权限（仅演示排障；需要写操作时再单独按命名空间授权）
kubectl create clusterrolebinding dashboard-viewer-readonly \
  --clusterrole=view \
  --serviceaccount=kubernetes-dashboard:dashboard-viewer

# 3. 签发一枚有效期 1 小时的短期 JWT 令牌（到期自动失效，大幅降低泄露风险）
kubectl -n kubernetes-dashboard create token dashboard-viewer --duration=1h
```

```text
eyJhbGciOiJSUzI1NiIsImtpZCI6IjZ6V2x...（省略 JWT 载荷）...9xK4mQ
```

> 💡 **权限验证神器**：不确定某个 ServiceAccount 到底能干什么？不要靠猜，直接用 `kubectl auth can-i --as` 模拟鉴权：
> ```bash
> kubectl auth can-i list pods -A --as=system:serviceaccount:kubernetes-dashboard:dashboard-viewer
> # yes
> kubectl auth can-i get secrets -A --as=system:serviceaccount:kubernetes-dashboard:dashboard-viewer
> # no
> ```

## 四种访问方式安全性对比

Dashboard 的 Service 默认是仅限集群内部访问的 `ClusterIP`。如何从本地浏览器安全接入？

| 访问方式 | 命令 / 架构 | 适用场景 | 安全评级 |
| :--- | :--- | :--- | :--- |
| **`kubectl proxy`（官方推荐）** | `kubectl proxy` 后访问 `http://127.0.0.1:8001/api/v1/namespaces/kubernetes-dashboard/services/https:kubernetes-dashboard:/proxy/` | 仅监听本机回环 `127.0.0.1`，全程复用本地 `kubeconfig` TLS 通道加密转发 | ⭐⭐⭐⭐⭐（个人调试首选） |
| **`kubectl port-forward`** | `kubectl -n kubernetes-dashboard port-forward svc/kubernetes-dashboard 8443:443` | 默认仅绑定 `127.0.0.1`，适合临时直连测试 | ⭐⭐⭐⭐（切勿在公网宿主机随意加 `--address 0.0.0.0`） |
| **内网 Ingress + TLS + OIDC SSO** | Ingress Controller 终结 HTTPS + OAuth2 Proxy / Dex 统一身份认证 + 审计日志 | 团队级生产运维平台统一入口 | ⭐⭐⭐⭐⭐（生产标准方案） |
| **直接改为 `NodePort` 暴露公网** | `type: NodePort` 开放宿主机 `30000-32767` 端口 | **禁止用于任何公网可达节点** | ⭐（极高入侵风险） |

> ⚠️ **常见反模式避坑**：
> 1. **随手绑定 `cluster-admin` 给所有人共用一个永久 Token**：一旦某个开发离职或笔记本丢失，根本无法精准吊销单个人的会话，且审计日志里全是同一个 `admin-user`。
> 2. **在带公网 IP 的云主机上执行 `port-forward --address 0.0.0.0`**：如果云安全组又放行了该端口，等于把集群内网服务直接暴露到全网扫描器面前。本地开发保持默认 `--address 127.0.0.1` 即可。
