## 从一次 `EADDRINUSE` 端口撞车说起

宿主机上已有 Nginx 稳稳占着 `80` 端口，团队又要在同一台机器上部署一套 Apache 文档站，顺手执行 `-p 80:80` 后进程当场启动失败。Linux 内核铁面无私：同一套 `(协议, IP, 端口)` 三元组在同一网络命名空间内只允许一个活跃监听套接字独占。

## Nginx 与 Apache HTTPD 核心架构对比

| 对比维度 | Nginx | Apache HTTPD (`httpd` / `apache2`) |
| :--- | :--- | :--- |
| 并发模型 | 异步非阻塞事件驱动（低内存高并发） | 多路处理模块（MPM：`event` / `worker` / `prefork`） |
| 主配置路径 | `/etc/nginx/nginx.conf` | `/etc/httpd/conf/httpd.conf` 或 `/etc/apache2/apache2.conf` |
| 端口指令 | `listen 80;` | `Listen 80`（配 `<VirtualHost *:80>`） |
| 语法预检 | `nginx -t` | `apachectl configtest`（或 `httpd -t`） |
| 目录动态配置 | 不支持（集中解析，零额外磁盘 IO） | 支持 `.htaccess`（灵活但增加每次请求磁盘开销） |
| 核心强项 | 静态托管、反向代理、高并发网关与负载均衡 | 丰富动态模块生态、传统 PHP 与企业遗留系统 |

## 复现端口冲突并精准锁定占用进程

尝试让第二个容器也绑定宿主机 `80` 端口：

```bash
docker run -d --name web-apache -p 80:80 httpd:alpine
```

容器与宿主机原生启动都会触发内核 `EADDRINUSE`（错误码 98）拦阻：

~~~text
# Docker 报错：
Bind for 0.0.0.0:80 failed: port is already allocated.

# 宿主机原生 httpd 报错：
(98)Address already in use: AH00072: make_sock: could not bind to address 0.0.0.0:80
~~~

切忌凭感觉乱杀进程，用 `ss` 或 `lsof` 一秒揪出占用者精确 PID：

```bash
# 方法 1：ss 精确过滤源端口（速度最快，现代系统自带）
sudo ss -tlnp 'sport = :80'

# 方法 2：lsof 查看监听 TCP 80 的进程详情
sudo lsof -nP -iTCP:80 -sTCP:LISTEN
```

~~~text
State   Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process
LISTEN  0       4096          0.0.0.0:80          0.0.0.0:*     users:(("docker-proxy",pid=3104,fd=4))
~~~

## 多服务共存的两种标准工程解法

### 解法 1：开发测试——错开宿主机映射端口

每个容器拥有独立的 Network Namespace，因此 **Apache 容器内部依然可以监听自己的 `80` 端口**，只需将宿主机侧映射到空闲端口（并优先绑在 `127.0.0.1` 供反代或本机访问）：

```bash
docker run -d --name web-apache -p 127.0.0.1:1234:80 httpd:alpine

curl -s http://127.0.0.1:80 | grep -i title
curl -s http://127.0.0.1:1234
```

~~~text
<title>Welcome to nginx!</title>
<html><body><h1>It works!</h1></body></html>
~~~

### 解法 2：生产标准——前端单入口 Nginx 反向代理

生产环境绝不能让用户敲 `http://example.com:1234`。标准架构是**由 Nginx 独占宿主机 `80`/`443` 端口**，所有后端服务全部收拢在 `127.0.0.1` 高位端口，由 Nginx 按域名（`server_name`）或路径统一分流：

~~~text
                                ┌── Host: app.example.com  ──▶ 127.0.0.1:8081 (Go API)
  外部 HTTPS (:80/:443) ──▶ Nginx
                                └── Host: docs.example.com ──▶ 127.0.0.1:1234 (Apache HTTPD)
~~~

```nginx
server {
    listen 80;
    server_name docs.example.com;

    location / {
        proxy_pass http://127.0.0.1:1234;
        proxy_set_header Host      $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

## 高危反模式与生产避坑

> ❌ **高危反模式：遇到 `Address already in use` 不核查归属直接 `kill -9` 强杀进程**
> 占用 80 端口的可能是同机另一个核心业务网关或正在服务的容器代理；直接 `kill -9` 不仅立刻中断业务，还可能触发 systemd / Docker 守护进程把旧服务瞬间拉起导致二次冲突。务必先 `ss -tlnp` 查明进程来源与所属服务单元。

> ⚠️ **生产避坑：每个后端服务各占一个高位公网端口对外直连**
> 把 `8081`、`8082`、`1234` 全部直接开到 `0.0.0.0` 公网网卡，会让 TLS 证书管理、访问日志审计、WAF 与限流碎片化失控。让 Nginx 统一收口 `80`/`443`，后端一律只听 `127.0.0.1`，攻击面能瞬间缩到最小。

> 🧠 **核心直觉**：同一网卡同一端口只能由一个监听者独占；容器用 Network Namespace 隔离了内部端口，生产则靠单入口反代把所有内部端口藏在 `127.0.0.1` 背后统一治理。

<details class="micro-quiz">
<summary>🤔 现场微思考：你在 Ubuntu 服务器上开启了 <code>ufw</code> 且只放行了 <code>22</code> 和 <code>80</code> 端口，随后运行 <code>docker run -d -p 1234:80 httpd:alpine</code>，为何外部机器依然能直接访问这台服务器的 <code>1234</code> 端口？如何彻底封堵？</summary>

因为 Docker 守护进程默认会在 Linux 内核 iptables 的 `PREROUTING` / `DOCKER` 链直接插入 DNAT 转发规则，数据包在到达 `ufw` 管理的 `INPUT` 链之前就被转发进容器网络，**完全绕过了 `ufw` 规则**！最简单可靠的封堵方式是在映射端口时显式绑定本机回环地址：**`-p 127.0.0.1:1234:80`**，仅允许宿主机本机（如前端 Nginx 反代）转发访问，外部流量彻底无法直达。

</details>
