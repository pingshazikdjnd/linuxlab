## 单节点与生产集群日常巡检速查表

经过前面两节对控制面架构与 Pod 生命周期的拆解，下面整理出一套可直接用于日常巡检与线上值班响应的标准化 `kubectl` 命令清单。

### 1. 集群基座与控制面健康检查

```bash
# 检查所有节点 Ready 状态、内核版本与容器运行时
kubectl get nodes -o wide

# 检查控制面组件与核心插件是否全部 Running 且无持续重启
kubectl get pods -n kube-system

# 查看节点与 Pod 实时 CPU/内存消耗（需集群已部署 metrics-server）
kubectl top nodes
kubectl top pods -A --sort-by=memory | head -n 15
```

### 2. 资源排障高频组合命令

| 排查目标 | 标准命令 | 关注重点 |
| :--- | :--- | :--- |
| 全局定位异常 Pod | `kubectl get pods -A \| grep -Ev 'Running\|Completed'` | 重点关注 `Pending`、`CrashLoopBackOff`、`ImagePullBackOff` |
| 按重启次数排序 | `kubectl get pods -A --sort-by='.status.containerStatuses[0].restartCount'` | 找出高频静默重启的隐患服务 |
| 追踪最近异常事件 | `kubectl get events -A --field-selector type=Warning --sort-by='.lastTimestamp'` | 快速捕捉驱逐（Evicted）、挂载失败、调度失败 |
| 定位指定标签的 Pod | `kubectl get pods -n prod -l app=order-api --show-labels` | 验证 Service/Deployment 标签选择器匹配情况 |
| 导出干净的运行态配置 | `kubectl get deploy order-api -n prod -o yaml` | 审计实际生效的镜像版本、环境变量与资源配额 |
| 进入运行中容器诊断 | `kubectl exec -it <pod> -n prod -- /bin/sh` | 仅限临时诊断；精简无 Shell 镜像请用 `kubectl debug` 临时调试容器 |

### 3. 精简镜像（Distroless）调试利器：`kubectl debug`

现代生产镜像为了安全往往不含 `sh`、`curl` 或 `ss`，直接 `kubectl exec` 会报 `executable file not found`。Kubernetes 1.25+ 原生支持向运行中的 Pod 注入共享网络与进程命名空间的**临时调试容器（Ephemeral Container）**：

```bash
kubectl debug -it order-api-6f9c8-k2m7z -n prod \
  --image=nicolaka/netshoot \
  --target=order-api
```

它无需重启业务 Pod、也不污染原镜像，退出后即可保留干净的生产基线。

## 进阶学习路径建议

1. **鉴权与可视化**：继续阅读下一课 **Kubernetes Dashboard**，深入理解 RBAC 最小权限原则与安全访问边界。
2. **有状态与持久化**：阅读 **Kubernetes 存储卷（Volumes）**，掌握 PV/PVC/StorageClass 的动态卷供给机制。
3. **服务暴露与流量转发**：阅读 **Kubernetes 网络流量转发**，彻底打通 Pod IP、Service ClusterIP、NodePort 与 Ingress 的全链路数据包路径。
