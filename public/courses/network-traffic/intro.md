> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `nginx`、`httpd`、`docker` 与 `ss`/`curl`。本关从 Linux 内核网络协议栈的视角出发，彻底讲透服务监听地址（`127.0.0.1` vs `0.0.0.0`）、入站防火墙转发路径、Web 服务部署配置以及多服务端口冲突排障方法，建议在本机 Linux / WSL / 云主机同步验证。

## 一个外部请求如何抵达你的服务进程？

新手部署 Web 服务时最常遇到的问题是：“**明明进程已经启动了，为什么浏览器访问超时或直接被拒（Connection refused）？**”要秒级定位这类问题，脑中必须有一张清晰的 Linux 入站数据包全路径图：

```text
  外部客户端浏览器 (HTTP :80)
     │
     ▼
  [ 1. 云平台安全组 / 网络 ACL ]  ── 若未放行 TCP 80，包在进宿主机前就被丢弃 (表现为 Timeout)
     │
     ▼
  [ 2. 宿主机物理网卡 eth0 (如 192.168.10.20) ]
     │
     ▼
  [ 3. Linux 内核防火墙 (iptables / nftables / ufw / firewalld) ]  ── INPUT 链拦截 (DROP=超时 / REJECT=拒绝)
     │
     ▼
  [ 4. 内核 TCP 监听套接字 (Listening Socket) ]  ── 校验目标 IP:Port 是否匹配进程 bind 地址!
     │
     ▼
  [ 5. 用户态进程 (nginx / httpd / node / python) ]  ── accept() 接收连接并返回 HTTP 响应
```

只要按 `进程是否监听 → 监听地址对不对 → 本机环回通不通 → 宿主机防火墙放行没 → 云安全组放行没` 的五层顺序排查，任何网络不通问题都能水落石出。

## 核心概念：回环地址 `127.0.0.1` vs 全网卡 `0.0.0.0`

每个网络服务启动时，都会调用 `bind(IP, Port)` 系统调用向内核声明“我只接收发往哪个 IP 地址的数据包”。绑定地址选错，是外部访问失败的头号元凶：

| 绑定地址 | 含义 | 本机 `curl localhost` | 局域网 / 外网访问宿主机 IP | 典型用途 |
| :--- | :--- | :---: | :---: | :--- |
| **`127.0.0.1`**（IPv6 为 `::1`） | 仅绑定虚拟回环网卡 `lo` | 可达 | **直接拒绝（Connection refused）** | 仅限本机访问的数据库（Redis/MySQL）、被 Nginx 反代的内部后端服务 |
| **`0.0.0.0`**（IPv6 为 `::`） | 监听本机**全部网络接口**（含 `lo`、内网网卡、公网网卡） | 可达 | **可达**（受防火墙约束） | 对外暴露的 Web 入口（Nginx/HAProxy）、容器内主进程 |
| **指定内网 IP**（如 `10.0.1.15`） | 仅监听该张私网网卡 | 不可达 `127.0.0.1`，需访 `10.0.1.15` | 仅同私网/VPC 内可达 | 多网卡服务器中只对内网集群开放 RPC/管理端口 |

> ❌ **高频踩坑（容器与云主机最常见）**：
> 在 Docker 容器内启动前端开发服务器（如 Vite、Flask、FastAPI）时，框架默认常常监听 `127.0.0.1:8000`。哪怕你启动容器时写了 `-p 8000:8000`，从宿主机发进容器网卡 `eth0` 的流量依然会被拒绝！**容器内需要对外暴露的服务，进程自身必须绑定到 `0.0.0.0`（例如 `flask run --host=0.0.0.0`）。**

## 现代 Linux 端口监听与防火墙核验命令

现代 Linux 已使用更快的 **`ss`**（基于 Netlink 内核接口）全面取代老旧的 `netstat`：

```bash
# 查看所有正在监听的 TCP/UDP 端口及对应进程名与 PID（需 root 查看完整进程信息）
sudo ss -tulpn
```

典型输出如下：

```text
Netid  State   Recv-Q  Send-Q   Local Address:Port   Peer Address:Port  Process
tcp    LISTEN  0       511            0.0.0.0:80           0.0.0.0:*     users:(("nginx",pid=1421,fd=6),("nginx",pid=1420,fd=6))
tcp    LISTEN  0       128          127.0.0.1:6379         0.0.0.0:*     users:(("redis-server",pid=982,fd=6))
tcp    LISTEN  0       128            0.0.0.0:22           0.0.0.0:*     users:(("sshd",pid=811,fd=3))
tcp    LISTEN  0       511               [::]:80              [::]:*     users:(("nginx",pid=1421,fd=7),("nginx",pid=1420,fd=7))
```

一眼就能读出关键架构信息：
- `nginx` 监听在 `0.0.0.0:80` 与 `[::]:80`，同时接受本机与外部 IPv4/IPv6 流量。
- `redis-server` 仅监听在 `127.0.0.1:6379`，外部网络根本无法直接触碰它——这是非常健康的默认安全边界。

### 同步排查宿主机防火墙状态

```bash
# Ubuntu / Debian 系检查 ufw 防火墙规则
sudo ufw status verbose

# RHEL / Rocky / CentOS 系检查 firewalld 放行端口
sudo firewall-cmd --list-all

# 底层通用：查看内核 nftables 规则集（或旧版 iptables -L -n -v）
sudo nft list ruleset
```

> ⚠️ **诊断口诀（快速区分故障层级）**：
> - 客户端立刻返回 **`Connection refused`（RST 包）**：数据包已经顺利抵达目标主机，但目标端口上没有进程在对应网卡监听（或防火墙明确 `REJECT`）。
> - 客户端一直卡住直到 **`Connection timed out`**：数据包在半路被云安全组、路由器或防火墙 `DROP` 静默丢弃了，根本没走到应用进程。
