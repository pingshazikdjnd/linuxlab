## 从一次“Pod 绿油油，Service 却成了流量黑洞”的排障说起

刚把 Nginx Pod 和 `NodePort` Service 部署上线，`kubectl get pods` 显示漂亮的 `Running 1/1`，可无论在集群内访 `ClusterIP` 还是从外部访 `NodeIP:30080`，客户端一律秒报 `Connection refused`。一敲 `kubectl get endpoints` 才恍然大悟——Endpoints 赫然是 `<none>`！原来 Service 的 `selector` 写成了 `app: nginx`，而 `kubectl run` 给 Pod 打的默认标签其实是 `run: nginx`。

## 实战：用 NodePort 暴露 Nginx 并打通全链路核验

### 1. 创建带标签的 Pod 与 NodePort Service

```bash
# 1. 创建 Nginx Pod（kubectl run 默认附加标签 run=nginx）
kubectl run nginx --image=nginx:alpine --port=80

# 2. 创建 NodePort Service 精确匹配标签 run=nginx
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Service
metadata:
  name: nginx-nodeport
  namespace: default
spec:
  type: NodePort
  selector:
    run: nginx           # 核心纽带：必须与目标 Pod 的 metadata.labels 一字不差！
  ports:
    - name: http
      protocol: TCP
      port: 80           # ClusterIP 端口：供集群内微服务调用
      targetPort: 80     # 容器内进程实际监听的端口
      nodePort: 30080    # 宿主机全集群暴露端口（范围 30000–32767，省略则自动分配）
EOF

kubectl wait --for=condition=ready pod/nginx --timeout=60s
```

### 2. 黄金三合一校验：Pod + Service + Endpoints

判断 Service 流量有没有打通，务必同时查看这三项以及节点内部 IP：

```bash
kubectl get pod,svc,endpoints -o wide
kubectl get nodes -o wide
```

~~~text
NAME        READY   STATUS    RESTARTS   AGE   IP            NODE
pod/nginx   1/1     Running   0          24s   10.244.1.18   node01

NAME                     TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)        SELECTOR
service/nginx-nodeport   NodePort    10.96.124.205   <none>        80:30080/TCP   run=nginx

NAME                       ENDPOINTS        AGE
endpoints/nginx-nodeport   10.244.1.18:80   23s

NAME           STATUS   ROLES           INTERNAL-IP
controlplane   Ready    control-plane   192.168.10.10
node01         Ready    <none>          192.168.10.11
~~~

验证外部经任意节点访问（即使 `nginx` 只跑在 `node01`，访问 `controlplane` 同样能转发过去）：

```bash
curl -I http://192.168.10.10:30080
```

~~~text
HTTP/1.1 200 OK
Server: nginx/1.27.2
Content-Type: text/html
~~~

## Endpoints 流量黑洞秒级排障清单

遇到 Service 访问报错时，**90% 的根因出在 Endpoints 为空或 `targetPort` 错配**。按下面两条命令瞬间锁定：

```bash
# 1. 第一眼查 Endpoints / EndpointSlice 是否出现后端 Pod IP
kubectl get endpoints nginx-nodeport
kubectl get endpointslices -l kubernetes.io/service-name=nginx-nodeport

# 2. 比对 Service Selector、TargetPort 与 Pod 真实标签
kubectl describe svc nginx-nodeport | grep -E 'Selector|Endpoints|TargetPort'
kubectl get pods --show-labels
```

| 故障现象 | 典型线索 | 根因与修复方式 |
| :--- | :--- | :--- |
| **`Endpoints: <none>`** | Pod 明明是 `Running`，但 `ep` 为空 | ① Service `selector` 与 Pod 标签差一个字符；② Pod `READY` 为 `0/1`（`readinessProbe` 失败被控制器自动摘除） |
| **Endpoints 正常却 `Connection refused`** | `ep` 有 `10.244.1.18:8080` 但被拒 | `targetPort` 与容器实际监听端口不符（如 Nginx 听 `80` 却写了 `8080`），或容器进程只绑了 `127.0.0.1` |
| **`ClusterIP` 通，外部 `NodePort` 超时** | 节点本机 `curl localhost:30080` 正常 | 宿主机防火墙或云安全组未放行 `30080`（或 `30000–32767`）TCP 入站 |
| **仅 Pod 所在节点能通，跨节点超时** | 仅访问 `node01:30080` 正常 | 检查 CNI 跨节点端口（Calico BGP 179 / VXLAN 4789）是否被拦截，或误设 `externalTrafficPolicy: Local` |

## 高危反模式与生产避坑

> ❌ **高危反模式：Pod 不配 `readinessProbe`，或硬编码数字 `targetPort` 改端口漏同步**
> 没有 `readinessProbe` 时，Pod 刚拉起还在初始化依赖就会被立刻塞进 Endpoints，滚动发布必然触发一批 `502` 报错；硬编码数字端口在重构时极易改漏。推荐在容器里定义命名端口（如 `name: http-web`），Service 写 `targetPort: http-web` 解耦。

> ⚠️ **生产避坑：Service 不通就怀疑 CNI 网络插件故障，却跳过 `kubectl get endpoints`**
> 只要 Endpoints 为空，`kube-proxy` 就不会生成任何有效转发规则，数据包一进 `ClusterIP` 直接掉进黑洞或返回 `REJECT`。排障永远先看 `ep` 再查网络底层。

> 🧠 **核心直觉**：Service 本身不运行进程，它只靠 `selector` 聚合出健康的 `Endpoints` 再交给 `kube-proxy` 做 DNAT；排障先查 Endpoints 是否非空，再核 `targetPort` 与监听地址。
