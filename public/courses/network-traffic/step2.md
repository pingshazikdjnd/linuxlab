## Apache HTTPD 架构与配置对比

Apache HTTP Server（在 RHEL/CentOS/容器镜像中称为 `httpd`，在 Debian/Ubuntu 中称为 `apache2`）是另一款经典 Web 服务器。理解它与 Nginx 的配置对应关系，有助于快速接手各类传统与混合架构系统：

| 对比维度 | Nginx | Apache HTTPD (`httpd` / `apache2`) |
| :--- | :--- | :--- |
| 并发模型 | 异步非阻塞事件驱动（极低内存高并发） | 多路处理模块（MPM：`event` / `worker` / `prefork`） |
| 主配置路径 | `/etc/nginx/nginx.conf` | `/etc/httpd/conf/httpd.conf` 或 `/etc/apache2/apache2.conf` |
| 端口监听指令 | `listen 80;` | `Listen 80`（配合 `<VirtualHost *:80>`） |
| 语法预检命令 | `nginx -t` | `apachectl configtest`（或 `httpd -t`） |
| 目录级动态配置 | 不支持（所有配置集中管理，性能更高） | 支持 `.htaccess`（方便共享主机，但有磁盘 IO 开销） |
| 核心优势 | 静态文件、反向代理、高并发网关与负载均衡 | 丰富的动态模块生态、传统 PHP/企业遗留应用支持 |

## 实战场景：同一台主机启动第二个 Web 服务的端口冲突

假设上一步的 Nginx 已经占用了宿主机的 `80` 端口。此时如果你再尝试把 Apache 也直接绑定到宿主机的 `80` 端口：

```bash
docker run -d --name web-apache -p 80:80 httpd:alpine
```

Linux 内核会立刻阻止第二个进程抢占同一套 `(协议, IP, 端口)` 监听三元组，直接抛出经典报错：

```text
docker: Error response from daemon: driver failed programming external connectivity on endpoint web-apache:
Bind for 0.0.0.0:80 failed: port is already allocated.
```

如果是在宿主机原生直接启动 `httpd` 或第二个 `nginx`，错误日志中会出现几乎一模一样的内核错误码 `EADDRINUSE`：

```text
(98)Address already in use: AH00072: make_sock: could not bind to address 0.0.0.0:80
no listening sockets available, shutting down
```

### 精准揪出“到底是谁占了我的 80 端口”

遇到 `Address already in use` 时，不要凭感觉乱杀进程，用 `ss` 或 `lsof` 一步锁定占用端口的精确 PID 与命令行：

```bash
# 方法 1：ss 过滤指定端口（速度最快，系统默认自带）
sudo ss -tlnp 'sport = :80'

# 方法 2：lsof 查看占用 TCP 80 端口的进程详情
sudo lsof -nP -iTCP:80 -sTCP:LISTEN
```

```text
$ sudo ss -tlnp 'sport = :80'
State   Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process
LISTEN  0       4096          0.0.0.0:80          0.0.0.0:*     users:(("docker-proxy",pid=3104,fd=4))
```

## 多服务共存的两种标准解法

### 解法 1：错开宿主机映射端口（开发 / 独立端口场景）

容器内部各自拥有独立的 Network Namespace，因此 **Apache 容器内部依然可以监听自己的 `80` 端口**，只需在宿主机侧改映射到空闲端口（例如 `1234`）：

```bash
# 将宿主机 1234 端口转发至 Apache 容器的 80 端口
docker run -d --name web-apache -p 1234:80 httpd:alpine

# 分别验证两个服务独立运行互不干扰
curl -s http://127.0.0.1:80 | grep -i title
curl -s http://127.0.0.1:1234
```

```text
<title>Welcome to nginx!</title>
<html><body><h1>It works!</h1></body></html>
```

### 解法 2：统一入口反向代理（生产标准架构）

在生产环境中，不可能让用户记住 `http://example.com:1234` 这样的怪异端口。标准做法是**只由前端 Nginx 独占宿主机 `80` / `443` 端口**，后端 Apache、Node.js、Go 服务全部仅绑定在 `127.0.0.1` 的私有高位端口（如 `127.0.0.1:8081`、`127.0.0.1:8082`），由 Nginx 根据**域名（`server_name`）或 URL 路径（`location`）**统一分发：

```text
                          ┌── Host: app.example.com  ──▶ 127.0.0.1:8081 (Go API)
外部流量 (:80/:443) ──▶ Nginx
                          └── Host: docs.example.com ──▶ 127.0.0.1:1234 (Apache HTTPD)
```

```nginx
server {
    listen 80;
    server_name docs.example.com;

    location / {
        proxy_pass http://127.0.0.1:1234;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

> ✅ **架构红利**：采用单入口 Nginx 反代后，HTTPS 证书（TLS 终结）、限流、压缩、访问日志审计和 Waf 防护全部集中在入口层统一治理，后端业务容器无需暴露到公网网卡，攻击面瞬间缩减到最小。
