## 从一次“改配置直接 `restart` 导致全站中断”说起

运维改完一条 Nginx 反向代理规则后，没校验语法就直接执行了 `systemctl restart nginx`。结果配置里少了个分号，旧进程被强杀、新进程起不来，几千条正在进行的 HTTP 连接当场断开，原本零停机的日常变更演变成线上故障。

## 部署 Nginx：容器化 vs 宿主机原生运行

Nginx 基于 **Master-Worker 多进程异步非阻塞事件驱动（epoll）模型**，是生产环境最主流的静态服务器与反向代理网关。

### 1. 容器快速启动与宿主机原生启动

```bash
# 方式 A：Docker 映射宿主机 80 端口到容器 80 端口
docker run -d --name web-nginx -p 80:80 nginx:alpine
docker ps --filter name=web-nginx

# 方式 B：Ubuntu / Debian 宿主机原生安装并通过 systemd 托管
sudo apt update && sudo apt install -y nginx
sudo systemctl enable --now nginx
```

~~~text
CONTAINER ID   IMAGE          STATUS         PORTS                NAMES
c8f21a9e04b1   nginx:alpine   Up 7 seconds   0.0.0.0:80->80/tcp   web-nginx
~~~

## 解剖 Nginx 配置结构与热重载铁律

无论原生安装还是容器镜像，Nginx 配置均遵循清晰的分层结构：

~~~text
/etc/nginx/
├── nginx.conf              # 主配置（worker_processes、events、http 全局块）
├── conf.d/                 # 模块化站点目录（主配置默认 include *.conf）
│   └── default.conf
├── sites-available/        # Debian/Ubuntu 习惯：全部可用站点配置
└── sites-enabled/          # 通过软链接启用的站点配置
~~~

一份典型生产虚拟主机配置（静态托管 + 反代本地回环后端）：

```nginx
server {
    listen       80;                 # 监听全部 IPv4 网卡 80 端口（等价 0.0.0.0:80）
    listen       [::]:80;            # 同时监听全部 IPv6 网卡 80 端口
    server_name  example.com _;

    access_log   /var/log/nginx/access.log main;
    error_log    /var/log/nginx/error.log  warn;

    location / {
        root   /usr/share/nginx/html;
        index  index.html;
    }

    # 将 /api/ 反向代理到仅监听本机回环的后端服务
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 生产变更铁律：先 `nginx -t` 预检，再 `reload` 优雅热加载

```bash
# 1. 预检全部配置语法与证书/路径有效性
sudo nginx -t

# 2. 向 Master 发送 SIGHUP：新 Worker 接管新连接，老 Worker 处理完存量请求后优雅退出
sudo nginx -s reload
```

~~~text
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
~~~

## 由内到外三步验证连通性

```bash
# 1. 核对内核监听套接字是否落在 0.0.0.0:80
sudo ss -tlnp 'sport = :80'

# 2. 本机回环测试状态码与响应头
curl -i http://127.0.0.1:80

# 3. 通过宿主机局域网/公网 IP 模拟外部访问，并观察访问日志是否命中
curl -I http://192.168.10.20:80
tail -n 5 /var/log/nginx/access.log
```

~~~text
HTTP/1.1 200 OK
Server: nginx/1.27.2
Content-Type: text/html
Connection: keep-alive
~~~

## 高危反模式与生产避坑

> ❌ **高危反模式：Docker `-p 80:80` 隐式绕过 `ufw` 暴露公网，或修改 Nginx 配置直接 `restart`**
> 1. Docker 的 `-p 80:80` 默认等价 `-p 0.0.0.0:80:80`，且会直接往 iptables `DOCKER` 链写入 DNAT 规则，**绕过 Ubuntu `ufw` 防火墙直接暴露到公网**！只供本机访问的容器务必写 `-p 127.0.0.1:8080:80`。
> 2. 修改配置后务必走 **`nginx -t && nginx -s reload`**，杜绝 `restart` 带来的连接中断与语法宕机风险。

> ⚠️ **生产避坑：本机 `curl 127.0.0.1` 返回 `200`，外部访问却超时且 `access.log` 无记录**
> 日志里毫无痕迹，铁证说明请求根本没到达 Nginx，在半路就被宿主机防火墙或云安全组 `DROP` 了。立刻排查安全组入方向规则与 `ufw`/`firewalld`，别在 Nginx 配置里白费力气。

> 🧠 **核心直觉**：Web 服务排障坚持“由内到外”逐层剥离，Nginx 变更严守 `nginx -t` 预检 + `reload` 平滑切换，容器映射永远先想清要不要锁死 `127.0.0.1`。
