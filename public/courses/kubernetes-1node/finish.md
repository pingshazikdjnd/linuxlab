## 生产集群日常巡检速查清单

将控制面视角与 Pod 状态机沉淀为一套值班可直接复用的标准化巡检命令集。

### 1. 基座与资源水位检查

```bash
# 核查节点 Ready 状态、内核版本与容器运行时
kubectl get nodes -o wide

# 核查控制面组件与核心插件是否全绿且无异常重启
kubectl get pods -n kube-system

# 查看节点与高内存消耗 Pod 排行（需集群部署 metrics-server）
kubectl top nodes
kubectl top pods -A --sort-by=memory | head -n 15
```

### 2. 高频排障组合速查

| 排查目标 | 标准命令 | 观察重点 |
| :--- | :--- | :--- |
| 筛选全部异常 Pod | `kubectl get pods -A \| grep -Ev 'Running\|Completed'` | 聚焦 `Pending`、`CrashLoopBackOff`、`ImagePullBackOff` |
| 按重启次数排行 | `kubectl get pods -A --sort-by='.status.containerStatuses[0].restartCount'` | 揪出静默高频重启的隐患工作负载 |
| 追踪最新告警事件 | `kubectl get events -A --field-selector type=Warning --sort-by='.lastTimestamp'` | 捕捉驱逐（Evicted）、挂载失败、调度失败 |
| 核对标签匹配 | `kubectl get pods -n prod -l app=order-api --show-labels` | 验证 Deployment / Service 选择器是否一致 |
| 导出实时配置 | `kubectl get deploy order-api -n prod -o yaml` | 审计线上真实镜像标签、环境变量与资源限额 |

### 3. 精简无 Shell 镜像调试利器：`kubectl debug`

生产安全基线常采用 Distroless 或 `scratch` 精简镜像，容器内根本没有 `sh`、`curl` 或 `ss`，直接 `kubectl exec` 会报 `executable file not found`。Kubernetes 1.25+ 原生支持向运行中 Pod 注入共享网络与进程命名空间的**临时调试容器（Ephemeral Container）**：

```bash
kubectl debug -it order-api-6f9c8-k2m7z -n prod \
  --image=nicolaka/netshoot \
  --target=order-api
```

无需重启业务 Pod，也不破坏原镜像安全基线，排查完毕退出即可。

## 下一步拓展路径

1. **服务暴露与转发**：接着研读 **《Kubernetes 流量转发：NodePort 与 Port-Forward》**，打通 ClusterIP、Endpoints 到 Ingress 的完整流量路径。
2. **有状态持久化**：研读 **《持久化存储抽象：PV / PVC / StorageClass》**，掌握动态卷供给与防丢数铁律。
3. **鉴权与安全收官**：研读 **《Kubernetes Dashboard 与 RBAC 鉴权边界》**，吃透最小权限审计与安全接入规范。

<details class="micro-quiz">
<summary>🤔 现场微思考：生产巡检发现一个业务 Pod 的 <code>STATUS</code> 显示 <code>Running</code>，但 <code>READY</code> 列一直是 <code>0/1</code>，且外部访问 Service 报连接拒绝。这说明进程挂了吗？你应该查什么配置？</summary>

进程**并没有崩溃退出**（否则状态会变成 `Error` 或 `CrashLoopBackOff`），而是容器的 **Readiness 探针（`readinessProbe`）持续检测失败**！Kubernetes 会保留容器继续运行，同时主动将该 Pod 的 IP 从 Service 的 `Endpoints` / `EndpointSlice` 中摘除，防止把业务流量打进尚未初始化完成或依赖断连的实例。执行 `kubectl describe pod <name> -n <ns>` 看 Events 中的 `Unhealthy` 报错，并检查探针路径、端口与下游数据库连接即可定位。

</details>
