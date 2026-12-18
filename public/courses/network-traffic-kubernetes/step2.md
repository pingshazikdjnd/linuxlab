## 从一次“拿 `nohup port-forward` 当正式入口”引发的中断说起

某团队为了省去配域名的麻烦，在跳板机后台挂了一条 `nohup kubectl port-forward --address 0.0.0.0 svc/admin 8080:80 &` 给外部协作方访问内部后台。第二天业务 Pod 滚动重建了一次，转发隧道静默断开无人察觉；更糟的是压测流量全灌进了 `kube-apiserver`，直接把控制面连接数打到告警线。

下面通过 ClusterIP 内部服务的临时调试实战，讲透 `port-forward` 的底层限制与生产级 Ingress 标准架构。

## 用 `kubectl port-forward` 临时调试内部服务

对于仅以 **`ClusterIP`** 运行的内部服务（数据库、Prometheus、内网 Apache/API），不要为了临时调试去修改 Service 类型开放 NodePort，用 `port-forward` 建立一条阅后即焚的本地加密隧道即可：

```bash
# 1. 创建纯集群内部可见的 Apache Pod 与 ClusterIP Service
kubectl run httpd --image=httpd:alpine --port=80
kubectl expose pod httpd --port=80 --target-port=80 --name=httpd
kubectl wait --for=condition=ready pod/httpd --timeout=60s

# 2. 建立本地回环转发隧道（默认仅绑 127.0.0.1，按 Ctrl+C 随时关闭）
kubectl port-forward service/httpd 8080:80
```

~~~text
Forwarding from 127.0.0.1:8080 -> 80
Forwarding from [::1]:8080 -> 80
Handling connection for 8080
~~~

另开终端即可直接访问集群内服务：

```bash
curl -i http://127.0.0.1:8080
```

~~~text
HTTP/1.1 200 OK
Server: Apache/2.4.62 (Unix)
Content-Type: text/html

<html><body><h1>It works!</h1></body></html>
~~~

## 揭秘 `port-forward` 链路：为何严禁用于生产？

看清它的流量路径，就能一眼明白为何绝不能拿它扛正式流量：

~~~text
  本地客户端 (127.0.0.1:8080)
     │
     ▼ [kubectl 封装为 SPDY / WebSocket 双向流]
  kube-apiserver (:6443)   ◀── 所有业务流量都被硬塞进最脆弱的集群控制面入口！
     │
     ▼ [apiserver 转发至目标节点的 kubelet]
  单个具体 Pod 容器网络命名空间 (:80)
~~~

四大硬伤决定它**仅限个人临时开发与排障**：
1. **单点绑定单个 Pod**：哪怕目标写 `service/httpd`，启动瞬间 `kubectl` 只会锁定**其中某一个 Pod** 直连，**不做负载均衡**；该 Pod 一重建，隧道立刻断死。
2. **冲击控制面**：高并发流量穿透 `kube-apiserver` 与 `kubelet`，极易拖垮集群调度与健康上报。
3. **无高可用**：SSH 断开、笔记本休眠或网络抖动都会直接中止进程。
4. **绕过安全防线**：一旦在公网跳板机误加 `--address 0.0.0.0`，会把无鉴权的内部服务直接裸露到公网。

## 生产环境统一入口：Ingress 与 Gateway API

生产集群里有几十上百个 HTTP/HTTPS 服务，给每个服务配一个云 `LoadBalancer` 成本高昂，裸用 `NodePort` 端口混乱又缺 TLS 治理。标准方案是由 **Ingress Controller**（如 `ingress-nginx`、Traefik、Envoy）或新一代 **Gateway API** 独占统一入口，集中完成**域名与路径路由、HTTPS TLS 终结、灰度分流与限流**：

~~~text
  外部 HTTPS 客户端 (https://shop.example.com/api)
     │
     ▼
  云 LoadBalancer (:443) ──▶ Ingress Controller Pod（统一 TLS 终结 + 七层路由）
                                 ├── /api/*  ──▶ Service: api-svc (ClusterIP) ──▶ API Pods
                                 └── /docs/* ──▶ Service: httpd (ClusterIP)   ──▶ Apache Pods
~~~

一份搭配 `cert-manager` 自动签发 TLS 证书的生产 `Ingress` 清单：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web-gateway
  namespace: default
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  ingressClassName: nginx
  tls:
    - hosts: [shop.example.com]
      secretName: shop-tls-cert
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: httpd        # 直接路由至集群内部 ClusterIP，无需任何 NodePort！
                port: { number: 80 }
```

## 高危反模式与生产避坑

> ❌ **高危反模式：把 `kubectl port-forward` 挂后台当正式入口，或在公网主机加 `--address 0.0.0.0`**
> 一方面 Pod 重建必然导致单点断流并打爆 `kube-apiserver`，另一方面公网绑定 `0.0.0.0` 会直接绕过 Ingress 鉴权和 WAF 暴露集群内网服务。调试务必保持默认 `127.0.0.1`，用完立刻 `Ctrl+C` 关掉。

> ⚠️ **生产避坑：生产业务逐个开 `NodePort` 或为每个微服务各申请一个云 `LoadBalancer`**
> `NodePort` 会在全部集群节点打开高位端口，安全组迅速失控且无法统一托管 HTTPS 证书；海量独立云 LB 则会带来惊人费用。全链路遵循标准分工：**内部互调用 `ClusterIP`，临时调试用 `port-forward`，生产 HTTP/HTTPS 一律收敛至 `Ingress` / `Gateway API`**。

> 🧠 **核心直觉**：`port-forward` 是借道 `kube-apiserver` 的个人临时听诊器，绝非业务流量入口；生产对外暴露应统一收敛到 `Ingress` / `Gateway API` + `ClusterIP` 后端。

<details class="micro-quiz">
<summary>🤔 现场微思考：你的 <code>httpd</code> Deployment 有 3 个副本，你执行 <code>kubectl port-forward service/httpd 8080:80</code> 并连续发了 100 次请求，为什么所有流量全都打在了同一个 Pod 上，且这个 Pod 被删除后请求直接报错断联？</summary>

因为 `kubectl port-forward` **并不会把流量送进 `kube-proxy` 的负载均衡链路**！当你传入 `service/httpd` 时，`kubectl` 只是替你从该 Service 的 Endpoints 里挑出**第一个就绪的后端 Pod**，随后通过 `kube-apiserver → kubelet` 与那单个 Pod 建立一条固定直连隧道。因此 100 次请求只会命中同一个 Pod，且一旦它被重建销毁，隧道不会自动切向另外 2 个健康副本，而是直接断开报错。

</details>
