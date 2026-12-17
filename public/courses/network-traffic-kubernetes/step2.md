## 使用 `kubectl port-forward` 临时调试内部服务

在日常研发与故障排查中，很多服务（例如内部管理后台、Prometheus、数据库、未配置外部入口的 Apache/API 服务）仅以 **`ClusterIP`** 运行，你不希望也不应该为了临时调试去改它的 Service 类型开放 NodePort。

此时 **`kubectl port-forward`** 是最轻便的隧道工具。下面以一个纯 `ClusterIP` 的 Apache HTTPD 服务为例：

```bash
# 1. 创建仅集群内部可见的 Apache Pod 与 ClusterIP Service
kubectl run httpd --image=httpd:alpine --port=80
kubectl expose pod httpd --port=80 --target-port=80 --name=httpd
kubectl wait --for=condition=ready pod/httpd --timeout=60s

# 2. 确认 Service 类型为默认 ClusterIP（无外部端口暴露）
kubectl get svc httpd
```

```text
NAME    TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
httpd   ClusterIP   10.96.210.47   <none>        80/TCP    12s
```

### 建立本地到集群内部的端口转发隧道

```bash
# 推荐：仅绑定本机回环 127.0.0.1（默认行为），将本机 8080 映射到集群内 svc/httpd 的 80
kubectl port-forward service/httpd 8080:80

# 如需在受控内网跳板机上供局域网测试，才显式指定 --address 0.0.0.0（绑定 80 端口需要 root 权限）
# kubectl port-forward --address 0.0.0.0 service/httpd 8080:80
```

终端输出如下（该命令会在前台持续阻塞运行，按 `Ctrl+C` 随时关闭隧道）：

```text
Forwarding from 127.0.0.1:8080 -> 80
Forwarding from [::1]:8080 -> 80
Handling connection for 8080
```

在另一个终端窗口即可直接访问集群内部服务：

```bash
curl -i http://127.0.0.1:8080
```

```text
HTTP/1.1 200 OK
Server: Apache/2.4.62 (Unix)
Content-Type: text/html

<html><body><h1>It works!</h1></body></html>
```

## 理解 `port-forward` 的底层原理与为何严禁用于生产

很多初学者会问：“既然 `port-forward` 这么好用，能不能放后台 `nohup` 当正式对外入口？”**绝对不行！** 看清它的流量链路就明白了：

```text
  本地客户端 (127.0.0.1:8080)
     │
     ▼ [kubectl 本地进程封装为 SPDY / WebSocket 双向流]
  kube-apiserver (:6443)   ◀── 所有业务流量都被强行灌进集群最脆弱的控制面入口！
     │
     ▼ [apiserver 转发至目标节点的 kubelet]
  目标 Pod 容器网络命名空间 (:80)
```

这决定了 `kubectl port-forward` 存在四大硬伤，**只能用于临时开发与排障**：
1. **单点且绑定具体 Pod**：即便你写的是 `service/httpd`，`kubectl` 实际在启动瞬间就会挑中某一个具体后端 Pod 建立直连，**不会做多副本负载均衡**；一旦该 Pod 重建，隧道立刻断开报错。
2. **拖垮控制面**：所有业务数据流经 `kube-apiserver` 与 `kubelet`，高并发流量会直接挤占集群控制面带宽和句柄。
3. **无高可用与自动重连**：SSH 断开、笔记本休眠或网络抖动都会导致进程退出。
4. **安全风险**：若在公网跳板机误加 `--address 0.0.0.0`，会绕过 Ingress 鉴权把集群内网敏感服务直接暴露出去。

## 生产环境标准入口方案：Ingress 与 Gateway API

在生产集群中，对外暴露成百上千个 HTTP/HTTPS 服务，如果每个服务都分配一个云 `LoadBalancer` 成本极高，而裸用 `NodePort` 端口杂乱且缺乏 TLS 证书与七层路由治理。

标准解法是部署 **Ingress Controller**（如 `ingress-nginx`、Traefik、Envoy）或新一代 **Kubernetes Gateway API**，由它独占集群统一入口，集中完成**域名路由、路径重写、HTTPS TLS 终结、灰度分流与限流**：

```text
  外部 HTTPS 客户端 (https://shop.example.com/api)
     │
     ▼
  云 LoadBalancer (:443) ──▶ Ingress Controller Pod (统一 TLS 终结 + 七层路由)
                                 ├── /api/*  ──▶ Service: api-svc (ClusterIP)   ──▶ API Pods
                                 └── /docs/* ──▶ Service: httpd (ClusterIP)     ──▶ Apache Pods
```

一份生产标准 `Ingress` 声明示例（搭配 `cert-manager` 可全自动签发与续期 Let's Encrypt TLS 证书）：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web-gateway
  namespace: default
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  ingressClassName: nginx          # 指定由集群内的 ingress-nginx 控制器接管
  tls:
    - hosts:
        - shop.example.com
      secretName: shop-tls-cert    # TLS 证书与私钥保存在同名 Secret 中
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: httpd        # 路由到集群内部 ClusterIP Service，无需任何 NodePort！
                port:
                  number: 80
```

> ✅ **全链路选型总结**：
> - **集群内部微服务互调** → 默认 `ClusterIP` + CoreDNS 域名访问。
> - **研发临时调试内部 Pod/DB** → `kubectl port-forward`（坚持默认 `127.0.0.1` 绑定，用完即停）。
> - **测试环境快速临时验证** → `NodePort`（注意防火墙安全组范围）。
> - **生产环境对外提供 HTTP/HTTPS 服务** → `Ingress` / `Gateway API` + `ClusterIP` 后端 + 统一 TLS 证书与 WAF 治理。
