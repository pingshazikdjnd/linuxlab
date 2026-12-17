## 启动 Nginx：容器化 vs 宿主机原生部署

Nginx 采用经典的 **Master-Worker 多进程异步非阻塞事件驱动（epoll）模型**，是 Linux 生产环境中最主流的静态资源服务器与反向代理网关。

### 方式 A：使用 Docker 快速拉起 Nginx 并映射端口

在开发和测试环境中，常用一条命令将容器内的 `80` 端口映射到宿主机的 `80` 端口：

```bash
# -d 表示后台守护运行，-p <宿主机端口>:<容器内端口>
docker run -d --name web-nginx -p 80:80 nginx:alpine

# 查看运行状态与端口映射
docker ps --filter name=web-nginx
```

```text
CONTAINER ID   IMAGE          COMMAND                  CREATED         STATUS         PORTS                NAMES
c8f21a9e04b1   nginx:alpine   "/docker-entrypoint.…"   8 seconds ago   Up 7 seconds   0.0.0.0:80->80/tcp   web-nginx
```

> 💡 **端口映射细节**：`-p 80:80` 默认等价于 `-p 0.0.0.0:80:80`，会在宿主机所有网卡上暴露 `80` 端口（且 Docker 会直接往 iptables `DOCKER` 链写 DNAT 规则，可能绕过 Ubuntu `ufw`！）。如果只想供本机访问，务必显式绑定回环：`-p 127.0.0.1:8080:80`。

### 方式 B：在 Linux 宿主机通过 systemd 原生运行

```bash
# Ubuntu / Debian 安装并启动 Nginx
sudo apt update && sudo apt install -y nginx
sudo systemctl enable --now nginx
sudo systemctl status nginx --no-pager
```

## 解剖 Nginx 核心配置结构

无论是宿主机安装还是官方镜像，Nginx 的配置目录都遵循清晰的分层包含结构：

```text
/etc/nginx/
├── nginx.conf              # 主配置文件（worker_processes、events、http 全局块）
├── conf.d/                 # 推荐的模块化站点配置目录（*.conf 会被主配置 include）
│   └── default.conf
├── sites-available/        # Debian/Ubuntu 系习惯：所有可用站点配置
└── sites-enabled/          # 通过软链接启用 sites-available 中的配置
```

一个标准的 HTTP 虚拟主机配置（`/etc/nginx/conf.d/default.conf`）核心字段如下：

```nginx
server {
    listen       80;                 # 监听所有 IPv4 网卡的 80 端口（等价于 0.0.0.0:80）
    listen       [::]:80;            # 同时监听所有 IPv6 网卡的 80 端口
    server_name  example.com _;      # 匹配的 HTTP Host 域名；_ 通常用于兜底默认站点

    access_log   /var/log/nginx/access.log main;
    error_log    /var/log/nginx/error.log  warn;

    location / {
        root   /usr/share/nginx/html; # 静态文件根目录
        index  index.html index.htm;
    }

    # 生产常见：将 /api/ 前缀流量反向代理到仅监听本地回环的后端服务
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 生产变更铁律：先校验语法，再热重载

修改完配置后，**绝不要直接 `systemctl restart nginx`**（重启会中断正在处理的活跃连接，且语法错误会导致服务彻底起不来！）。标准做法是先 `nginx -t` 预检，再用 `reload` 优雅热加载：

```bash
# 1. 校验配置文件语法与路径有效性
sudo nginx -t

# 2. 向 Master 进程发送 SIGHUP，启动新 Worker 接管流量，老 Worker 处理完存量请求后优雅退出
sudo nginx -s reload
```

```text
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

## 验证本地与外部流量连通性

服务拉起后，遵循“由内到外”三步验证链路：

```bash
# 1. 确认内核监听套接字绑定在 0.0.0.0:80
sudo ss -tlnp 'sport = :80'

# 2. 本机回环测试 HTTP 状态码与响应头（-I 仅看响应头，-i 看头+正文）
curl -i http://127.0.0.1:80

# 3. 模拟外部客户端通过宿主机局域网/公网 IP 访问，并检查是否命中 Nginx 访问日志
curl -I http://192.168.10.20:80
tail -n 5 /var/log/nginx/access.log
```

典型 `curl -i` 响应如下：

```text
HTTP/1.1 200 OK
Server: nginx/1.27.2
Date: Thu, 17 Dec 2026 14:35:10 GMT
Content-Type: text/html
Content-Length: 615
Connection: keep-alive

<!DOCTYPE html>
<html>
<head><title>Welcome to nginx!</title></head>
...
```

> ⚠️ **排障避坑**：如果第 2 步 `curl http://127.0.0.1:80` 返回 `200 OK`，但第 3 步从另一台机器访问 `http://192.168.10.20:80` 超时，且 `access.log` 里完全没有新增请求记录，说明请求在抵达 Nginx 之前就被**宿主机防火墙或云安全组**拦截了——立刻去查 `ufw` / `firewalld` / 云控制台安全组入方向规则，不要白白反复折腾 Nginx 配置！
