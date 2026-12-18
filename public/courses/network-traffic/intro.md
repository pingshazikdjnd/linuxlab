> 📖 **阅读与对照模式**：沙盒未内置 `nginx`、`httpd` 与 `ss`，本关从协议栈视角剖析端口监听、防火墙与冲突排障，建议本机对照。

## 从一次“明明进程在跑，外部却死活连不上”的排障说起

你在云主机或容器里拉起一个后端 API，本机 `curl http://localhost:8000` 响应飞快，安全组和 `-p 8000:8000` 也反复核对过，可外部浏览器一访问就立刻被拒或断开。最后敲下一条 `ss -tulpn`，真相才浮出水面——进程默认绑死在了回环网卡 `127.0.0.1:8000`，压根没监听外部网卡。

想秒级定位任何网络不通问题，脑中必须先装好一张 Linux 入站数据包五层路径图。

## 一个外部请求如何抵达你的服务进程？

~~~text
  外部客户端浏览器 (HTTP :80)
     │
     ▼
  [ 1. 云平台安全组 / 网络 ACL ]  ── 未放行 TCP 80 则进主机前就被丢弃（表现：Timeout）
     │
     ▼
  [ 2. 宿主机物理网卡 eth0 (如 192.168.10.20) ]
     │
     ▼
  [ 3. Linux 内核防火墙 (iptables / nftables / ufw / firewalld) ]  ── INPUT 链拦截（DROP=超时 / REJECT=拒绝）
     │
     ▼
  [ 4. 内核 TCP 监听套接字 (Listening Socket) ]  ── 核对目标 IP:Port 是否匹配进程 bind 地址！
     │
     ▼
  [ 5. 用户态进程 (nginx / httpd / node / python) ]  ── accept() 建连并返回 HTTP 响应
~~~

按 **进程是否监听 → 绑定地址对不对 → 本机回环通不通 → 宿主机防火墙放行没 → 云安全组放行没** 的五层顺序排查，99% 的网络黑洞都能在 2 分钟内水落石出。

## 核心机制：回环地址 `127.0.0.1` vs 全网卡 `0.0.0.0`

网络服务启动时调用 `bind(IP, Port)` 向内核声明接收范围，绑定地址直接决定了谁能触达它：

| 绑定地址 | 含义 | 本机 `curl localhost` | 外部访问宿主机 IP | 典型用途 |
| :--- | :--- | :---: | :---: | :--- |
| **`127.0.0.1`**（IPv6 `::1`） | 仅绑定虚拟回环网卡 `lo` | 可达 | **直接拒绝（Connection refused）** | 仅本机调用的数据库（Redis/MySQL）、躲在 Nginx 后的内部后端 |
| **`0.0.0.0`**（IPv6 `::`） | 监听本机**全部网络接口** | 可达 | **可达**（受防火墙约束） | 对外 Web 入口（Nginx/HAProxy）、容器内对外主进程 |
| **指定私网 IP**（如 `10.0.1.15`） | 仅监听该私网网卡 | 不可达 `127.0.0.1` | 仅同 VPC / 私网可达 | 多网卡主机上仅对内网集群开放的管理或 RPC 端口 |

## 现代 Linux 端口监听与防火墙核验命令

现代 Linux 已用基于 Netlink 内核接口的 **`ss`** 全面替代老旧的 `netstat`：

```bash
# 查看所有监听中的 TCP/UDP 套接字及对应进程与 PID（需 root 显示完整进程名）
sudo ss -tulpn
```

~~~text
Netid  State   Recv-Q  Send-Q   Local Address:Port   Peer Address:Port  Process
tcp    LISTEN  0       511            0.0.0.0:80           0.0.0.0:*     users:(("nginx",pid=1421,fd=6))
tcp    LISTEN  0       128          127.0.0.1:6379         0.0.0.0:*     users:(("redis-server",pid=982,fd=6))
tcp    LISTEN  0       128            0.0.0.0:22           0.0.0.0:*     users:(("sshd",pid=811,fd=3))
tcp    LISTEN  0       511               [::]:80              [::]:*     users:(("nginx",pid=1421,fd=7))
~~~

一眼看透架构安全边界：`nginx` 监听 `0.0.0.0:80` 对外提供 Web 入口，而 `redis-server` 牢牢锁在 `127.0.0.1:6379` 拒绝外部直连。

同步核查宿主机防火墙规则：

```bash
# Ubuntu / Debian 系
sudo ufw status verbose

# RHEL / Rocky / CentOS 系
sudo firewall-cmd --list-all

# 底层内核规则全量审计（旧内核可用 iptables -L -n -v）
sudo nft list ruleset
```

> 💡 **一秒区分故障层级的诊断口诀**：
> - 客户端立刻报 **`Connection refused`（收到 RST）**：包已抵达目标主机，但该网卡端口上无进程监听（或防火墙明确 `REJECT`）。
> - 客户端一直卡到 **`Connection timed out`**：包在半路被云安全组、路由器或防火墙 `DROP` 静默丢弃，根本没见到服务进程。

## 高危反模式与生产避坑

> ❌ **高危反模式：把 Redis / MySQL 直接绑在 `0.0.0.0` 且放行公网，或把容器对外服务默认绑在 `127.0.0.1`**
> 一头是致命漏洞：数据库监听 `0.0.0.0` 暴露公网几分钟就会遭勒索扫库；另一头是高频踩坑：容器内 Flask/Vite 默认监听 `127.0.0.1`，即使写了 `-p 8000:8000`，宿主机流量经容器 `eth0` 进入时仍会被拒，必须显式传 `--host 0.0.0.0`。
