> ⚠️ **本机兼容提示（适配实操）**：当前精简虚拟机内置了 `netstat` 且初始化脚本已在回环地址启动了示例监听端口（TCP `8080`、UDP `5353`），但未安装 `iproute2` 中的 `ss`。本步先用 `netstat -tuln` 与内核 `/proc/net/tcp` 完成真实端口排障实操，再深入对照现代生产首选 `ss -tulnp` 与完整 TCP 状态机。

服务启动了却连不上、端口被神秘进程占用、或者高并发压测时突然大量报 `Cannot assign requested address`——排查这些故障的核心入口，就是检查主机上的**传输层套接字（Socket）状态表**。

## 1. 实战 A：用 `netstat -tuln` 审计本机监听端口

执行经典组合参数 `-tuln`，仅列出处于监听态的 TCP/UDP 套接字：

```bash
netstat -tuln
```{{exec}}

**预期输出 / 观察要点**：

~~~text
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State
tcp        0      0 127.0.0.1:8080          0.0.0.0:*               LISTEN
udp        0      0 127.0.0.1:5353          0.0.0.0:*
~~~

每个标志位与输出列都暗藏玄机：
- **`-t` / `-u`**：分别筛选 TCP 与 UDP 套接字，屏蔽大量本地 UNIX Domain Socket 干扰。
- **`-l`（Listening）**：只看处于监听状态的服务器套接字；去掉 `-l`（或改为 `-a`）会列出全部已建立连接。
- **`-n`（Numeric）**：**强制以纯数字显示 IP 与端口，禁止反向 DNS 解析与 `/etc/services` 端口名映射**。
- **`Local Address` 绑定地址差异（安全与排障第一关注点）**：
  - `127.0.0.1:8080`：仅监听本地回环接口，外部主机绝对无法访问！线上新手部署完服务发现“本机 `curl localhost:8080` 正常、外部全拒绝”，十有八九是服务只绑了 `127.0.0.1`。
  - `0.0.0.0:8080`（或 IPv6 `:::8080`）：监听本机**所有网卡**。对于 Redis、MySQL 等内部组件，暴露到 `0.0.0.0` 且无防火墙是重大安全事故！
- **`Recv-Q` / `Send-Q`（在 `LISTEN` 状态下含义不同！）**：对于 `LISTEN` 套接字，`Recv-Q` 表示当前全连接队列（Accept Queue）中等待应用 `accept()` 取走的连接数；若持续堆积甚至打满，说明应用层处理不过来，会触发静默丢包或连接重置。

## 2. 实战 B：直击内核原始套接字表 `/proc/net/tcp`

`netstat` 之所以在百万并发连接机器上极慢，正是因为它需要逐行读取并解析纯文本的 **`/proc/net/tcp`**（同时若加了 `-p`，还要遍历整个 `/proc/<PID>/fd/` 目录反查 inode 对应的进程！）。亲自看一眼内核暴露的原始表项：

```bash
cat /proc/net/tcp
```{{exec}}

**预期输出 / 观察要点**：

~~~text
  sl  local_address rem_address   st tx_queue rx_queue ... uid timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 ...   0       0 47 ...
~~~

手工解码第一条记录（Linux 排障硬核技能——容器极简镜像连 `netstat`/`ss` 都没有时，这就是你的救命稻草）：
1. **`0100007F`**（x86 小端序 32 位十六进制 IP）：按字节倒序读取 `7F.00.00.01` → 十进制就是 **`127.0.0.1`**。
2. **`1F90`**（大端序十六进制端口）：`0x1F90` = `1 × 4096 + 15 × 256 + 9 × 16 + 0` = **`8080`**。
3. **`st = 0A`**：十进制为 `10`，对应 Linux 内核头文件 `include/net/tcp_states.h` 中的 **`TCP_LISTEN`**（`01` = `ESTABLISHED`，`06` = `TIME_WAIT`，`08` = `CLOSE_WAIT`）。

## 3. 深入对照：现代生产首选 `ss`（Socket Statistics）

在完整 Linux 发行版上，**`ss`** 已经全面取代 `netstat`。`ss` 通过 **Netlink (`NETLINK_SOCK_DIAG` / `tcp_diag` 内核模块)** 直接以二进制结构体从内核读取套接字表，无需格式化解析上万行文本：在 10 万条 TCP 连接的生产节点上，`netstat` 可能需要跑 10 秒甚至卡死，而 `ss` 只需几十毫秒。

~~~bash
# 查看所有 TCP/UDP 监听端口及对应进程（root 下 -p 显示 PID 与程序名）
ss -tulnp

# 按端口或状态精确过滤（内置内核态过滤表达式，比管道 grep 快一个数量级）
ss -tan state established '( dport = :3306 or sport = :3306 )'

# 一眼汇总全局各 TCP 状态的连接数量分布（排障高并发瓶颈第一条命令）
ss -s

# 查看详细的队列积压、拥塞控制算法（cubic/bbr）、RTT 与重传计数
ss -tinp 'sport = :443'
~~~

## 4. TCP 状态机与高并发故障速查

掌握 `ss -tan` / `netstat` 中最常引发线上告警的 5 个核心 TCP 状态：

| 状态 | 内核码 | 产生阶段 | 线上数量飙高时的根因与对策 |
| :--- | :---: | :--- | :--- |
| `LISTEN` | `0A` | 服务端 `listen()` 后等待握手 | 正常服务态；关注 `Recv-Q` 是否逼近 `Send-Q`（全连接队列溢出需调大 `net.core.somaxconn` 与应用 backlog） |
| `SYN_RECV` | `03` | 收到客户端 `SYN` 并回发 `SYN+ACK`，等待第三次握手 `ACK` | 瞬间激增常为 **SYN Flood 攻击** 或客户端丢包；确认 `net.ipv4.tcp_syncookies=1` 已开启 |
| `ESTABLISHED` | `01` | 三次握手完成，活跃通信中 | 飙高需核查连接池泄漏或是否达到 `ulimit -n` 文件描述符上限 |
| `TIME_WAIT` | `06` | **主动关闭连接一方**发送最后 `ACK` 后等待 `2MSL`（Linux 固定 60s） | 大量短连接（如 Nginx 反代未开 HTTP keepalive）会耗尽本地临时端口（`ip_local_port_range`）。应开启长连接复用与 `tcp_tw_reuse=1`（切勿在新内核盲目设置早已废弃的 `tcp_tw_recycle`） |
| `CLOSE_WAIT` | `08` | **被动关闭一方**收到对端 `FIN`，但**本机应用程序迟迟未调用 `close()`** | **几乎 100% 是业务代码 Bug（连接泄漏）！** 如 HTTP Client 读取响应后未关闭 Body 或未释放连接，只能修代码，调内核参数治标不治本 |

> ❌ **紧急排障高危反模式：忘记加 `-n`**
> 在 DNS 服务器故障或内网无反向 PTR 记录的生产主机上，执行 `netstat -tul` 或 `ss -tul`（缺 `-n`）会导致工具对每一个连接 IP 发起阻塞式反向 DNS 查询，命令卡死数分钟。**无论用 `netstat`、`ss` 还是 `iptables`，永远养成自带 `-n` 的肌肉记忆。**
