## 通过 NodePort 暴露 Nginx 服务

下面演示在 Kubernetes 集群中运行一个 Nginx Pod，并通过 `NodePort` Service 在集群全部节点的 `30080` 端口对外暴露服务，并逐项剖析端口字段与 Endpoints 排障方法。

### 第 1 步：创建带标签的 Nginx 工作负载与 NodePort Service

```bash
# 1. 创建 Nginx Pod（kubectl run 会自动附加默认标签 run=nginx）
kubectl run nginx --image=nginx:alpine --port=80

# 2. 创建 NodePort Service，精准匹配标签 run=nginx
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Service
metadata:
  name: nginx-nodeport
  namespace: default
spec:
  type: NodePort
  selector:
    run: nginx           # 核心纽带：必须与目标 Pod 的 metadata.labels 完全匹配！
  ports:
    - name: http
      protocol: TCP
      port: 80           # ClusterIP 端口：供集群内其他 Pod 通过 nginx-nodeport:80 访问
      targetPort: 80     # 容器实际监听端口：数据包最终 DNAT 发往 Pod 的哪个端口
      nodePort: 30080    # 宿主机暴露端口：范围 30000-32767；省略时由系统自动分配
EOF

# 3. 等待 Pod 进入 Ready 状态
kubectl wait --for=condition=ready pod/nginx --timeout=60s
```

### 第 2 步：核对 Service、Endpoints 与节点 IP

创建完成后，务必**同时检查 Pod、Service 和 Endpoints（以及新版 EndpointSlice）**，这是验证流量链路是否打通的黄金组合：

```bash
kubectl get pod,svc,endpoints -o wide
kubectl get nodes -o wide
```

典型输出如下：

```text
NAME        READY   STATUS    RESTARTS   AGE   IP            NODE
pod/nginx   1/1     Running   0          24s   10.244.1.18   node01

NAME                     TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)        AGE   SELECTOR
service/nginx-nodeport   NodePort    10.96.124.205   <none>        80:30080/TCP   23s   run=nginx

NAME                       ENDPOINTS        AGE
endpoints/nginx-nodeport   10.244.1.18:80   23s

NAME           STATUS   ROLES           AGE   INTERNAL-IP
controlplane   Ready    control-plane   14d   192.168.10.10
node01         Ready    <none>          14d   192.168.10.11
```

注意三个层次的对应关系：
- `PORT(S)` 显示 `80:30080/TCP`，代表 ClusterIP 端口 `80` 映射到全集群节点端口 `30080`。
- `endpoints/nginx-nodeport` 中出现了 **`10.244.1.18:80`**，说明 Endpoint Controller 已成功发现就绪的后端 Pod。
- 无论你访问 `controlplane`（`192.168.10.10:30080`）还是 `node01`（`192.168.10.11:30080`），即使 `nginx` Pod 只跑在 `node01` 上，两台节点的 `30080` 端口都能将请求正确转发至 `10.244.1.18:80`！

### 第 3 步：验证连通性

```bash
# 从集群任意节点或同网段主机访问 NodePort
curl -I http://192.168.10.10:30080
```

```text
HTTP/1.1 200 OK
Server: nginx/1.27.2
Content-Type: text/html
Content-Length: 615
```

## 生产排障核心：Service 访问不通，如何排查 Endpoints？

线上排查“Service 连不上（`Connection refused` 或 `Empty reply`）”时，**90% 的根因出在 Endpoints 为空或端口错配**。按以下三步秒级定位：

```bash
# 1. 第一眼看 Endpoints 是否为空（<none>）
kubectl get endpoints nginx-nodeport
kubectl get endpointslices -l kubernetes.io/service-name=nginx-nodeport

# 2. 对比 Service 的 Selector 与 Pod 实际 Labels 是否一字不差
kubectl describe svc nginx-nodeport | grep -E 'Selector|Endpoints|TargetPort'
kubectl get pods --show-labels
```

### 常见四大故障与对应特征

| 故障现象 | 典型线索 | 根因与修复方案 |
| :--- | :--- | :--- |
| **`Endpoints: <none>`** | `kubectl get ep` 显示空，但 Pod 明明是 `Running` | **原因 1**：Service `selector` 写错（例如写了 `app: nginx`，而 Pod 标签是 `run: nginx`）；**原因 2**：Pod 的 `READY` 为 `0/1`（`readinessProbe` 未通过，控制器会自动将其从 Endpoints 摘除）。 |
| **Endpoints 正常，但 `Connection refused`** | `ep` 有 `10.244.1.18:8080`，但访问仍被拒 | **`targetPort` 与容器内实际监听端口不一致**（例如容器内 Nginx 监听 `80`，Service 却写了 `targetPort: 8080`），或容器进程只绑定了 `127.0.0.1` 而非 `0.0.0.0`。 |
| **集群内 `ClusterIP` 通，外部 `NodePort` 超时** | 节点本机 `curl localhost:30080` 正常，外网访问超时 | 节点防火墙或云安全组未放行 `30000-32767`（或对应 `30080`）TCP 入站流量。 |
| **仅访问 Pod 所在节点能通，访问其他节点超时** | 跨节点 `NodePort` 丢包 | 检查 CNI 跨节点隧道端口（如 Calico BGP 179 / VXLAN 4789）是否被安全组拦截，或 Service 是否配置了 `externalTrafficPolicy: Local`。 |

> ⚠️ **注意 `kube-proxy` 与 Pod 命名端口最佳实践**：如果未来可能调整容器监听端口，可在 Pod 容器定义 `ports: [{ name: http-web, containerPort: 8080 }]`，然后在 Service 中写 `targetPort: http-web`，彻底避免硬编码数字端口改漏引发的线上断流。
