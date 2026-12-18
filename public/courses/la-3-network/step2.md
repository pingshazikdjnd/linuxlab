> ⚠️ **环境适配**：当前离线实验机内置 `netstat`，初始化脚本已在回环地址启动示例监听（TCP `8080`、UDP `5353`），未预装 `ss`。本步先用 `netstat -tuln` 与 `/proc/net/tcp` 完成实操排障，再对照生产首选 `ss -tulnp` 与完整 TCP 状态机。

服务进程明明稳稳跑着，本机 `curl localhost:8080` 也秒回 200，可外部浏览器与负载均衡健康检查却一律报 `Connection refused`——别急着背锅给防火墙，先看一眼监听表：多半是程序只绑在了 `127.0.0.1:8080`，压根没向外部网卡敞开门。

无论是“端口连不上”“端口被神秘进程占着”还是压测时爆出 `Cannot assign requested address`，排障第一现场都是内核维护的**传输层套接字（Socket）状态表**。

## 1. 实战 A：用 `netstat -tuln` 审计监听端口

运行经典组合 `-tuln`，仅筛选处于监听态的 TCP / UDP 套接字：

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

盯紧每一列背后的运维含义：
- **`-t` / `-u`**：只看 TCP 与 UDP，过滤掉大量本地 UNIX Domain Socket 噪音。
- **`-l`（Listening）**：只看服务端监听套接字；想看全量活跃连接可改用 `-tan`。
- **`-n`（Numeric）**：**强制纯数字显示 IP 与端口，彻底禁止反向 DNS 查询**。
- **`Local Address` 绑定地址（安全与排障头号焦点）**：
  - `127.0.0.1:8080`：仅接收本机回环流量，任何外部主机都连不进来；
  - `0.0.0.0:8080`（或 IPv6 `:::8080`）：监听所有网卡。对 Redis、MySQL、Elasticsearch 等内部组件裸绑 `0.0.0.0` 且无防火墙隔离，属于重大安全事故！
- **`Recv-Q` / `Send-Q`**：在 `LISTEN` 状态下，`Recv-Q` 表示全连接队列（Accept Queue）中等待应用 `accept()` 取走的积压连接数；若持续逼近队列上限，说明应用层来不及消费新连接，会导致客户端握手超时或收到 RST。（注意：`ss -lnt` 中的 `Send-Q` 会直接显示全连接队列上限 `backlog`，而传统 `netstat` 对 `LISTEN` 套接字的 `Send-Q` 恒显示为 `0`。）

## 2. 实战 B：直读内核原始套接字表 `/proc/net/tcp`

`netstat` 在十万级并发机器上慢如蜗牛，根源正是它要逐行扫描纯文本的 **`/proc/net/tcp`**（加 `-p` 时还要遍历整个 `/proc/<PID>/fd/` 反查 inode 对应进程）。直接翻开这张内核底表：

```bash
cat /proc/net/tcp
```{{exec}}

**预期输出 / 观察要点**：

~~~text
  sl  local_address rem_address   st tx_queue rx_queue ... uid timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 ...   0       0 47 ...
~~~

极简容器镜像里连 `netstat`/`ss` 都没有时，手解 `/proc/net/tcp` 就是你的救命绝活：
1. **`0100007F`**（x86 小端序 32 位十六进制 IP）：按字节倒读 `7F.00.00.01` → 十进制 **`127.0.0.1`**。
2. **`1F90`**（大端序十六进制端口）：`0x1F90` = `1 × 4096 + 15 × 256 + 9 × 16` = **`8080`**。
3. **`st = 0A`**：十进制 `10`，对应内核 `tcp_states.h` 中的 **`TCP_LISTEN`**（`01` = `ESTABLISHED`，`06` = `TIME_WAIT`，`08` = `CLOSE_WAIT`）。

## 3. 生产对照：为什么现代主机全面改用 `ss`？

在完整发行版上，**`ss`**（Socket Statistics）已全面取代 `netstat`：它绕开纯文本 `/proc`，直接经 **Netlink（`NETLINK_SOCK_DIAG`）** 以二进制结构体拉取内核套接字状态。同样 10 万条 TCP 连接，`netstat` 可能卡住十几秒甚至拖高 CPU，而 `ss` 几十毫秒即可返回：

~~~bash
# 查看所有 TCP/UDP 监听端口及对应进程（root 下 -p 显示 PID 与程序名）
ss -tulnp

# 内核态过滤表达式（比管道 grep 快一个数量级）
ss -tan state established '( dport = :3306 or sport = :3306 )'

# 一眼汇总全局各 TCP 状态连接数（高并发瓶颈定位第一条命令）
ss -s

# 透视队列积压、拥塞控制算法（cubic/bbr）、RTT 与重传计数
ss -tinp 'sport = :443'
~~~

## 4. TCP 状态机与高并发故障速查

| 状态 | 内核码 | 产生阶段 | 线上数量飙高时的根因与对策 |
| :--- | :---: | :--- | :--- |
| `LISTEN` | `0A` | 服务端 `listen()` 后等待握手 | 用 `ss -lnt` 关注 `Recv-Q` 是否逼近 `Send-Q`（队列上限；`netstat` 下 `Send-Q` 恒为 `0`），全连接队列溢出需调大 `net.core.somaxconn` 与应用 backlog |
| `SYN_RECV` | `03` | 收到 `SYN` 回发 `SYN+ACK`，等最后 `ACK` | 瞬间激增常为 **SYN Flood 攻击**或半连接丢包；确认 `net.ipv4.tcp_syncookies=1` 已开启 |
| `ESTABLISHED` | `01` | 三次握手完成，活跃通信中 | 飙高需核查连接池泄漏或是否撞上 `ulimit -n` 文件描述符上限 |
| `TIME_WAIT` | `06` | **主动关闭连接方**发出最后 `ACK` 后等 `2MSL`（Linux 固定 60s） | 大量短连接（如反代未开 HTTP keepalive）会耗尽本地临时端口；优先开启长连接复用并按需启用 `tcp_tw_reuse=1`（勿用已废弃的 `tcp_tw_recycle`） |
| `CLOSE_WAIT` | `08` | **被动关闭方**收到对端 `FIN`，但**本机代码迟迟没调 `close()`** | **几乎 100% 是业务代码连接泄漏**（如读完 HTTP 响应没关 Body），必须修代码，调内核参数治标不治本 |

> ❌ **高危排障反模式：忘记加 `-n`**
> 在 DNS 异常或无内网 PTR 反解析的机器上执行 `netstat -tul` 或 `ss -tul`（缺 `-n`），工具会对每个 IP 发起阻塞式反向 DNS 查询，命令卡死数分钟。**无论敲 `netstat`、`ss` 还是 `iptables`，永远养成自带 `-n` 的肌肉记忆。**

> 🧠 **核心直觉**：端口排查先看 `Local Address` 确认是否错绑 `127.0.0.1`，再看 `Recv-Q` 与 TCP 状态分布锁定是网络队列瓶颈还是业务代码泄漏。

<details class="micro-quiz">
<summary>🤔 现场微思考：压测时服务端爆出上万条 <code>CLOSE_WAIT</code> 连接并最终句柄耗尽，调大 <code>tcp_tw_reuse</code> 或缩短 <code>TIME_WAIT</code> 超时能缓解吗？</summary>

**完全无效！** `TIME_WAIT` 出现在**主动关闭方**、由内核定时器在 60 秒后自动回收；而 `CLOSE_WAIT` 出现在**被动关闭方**——对端早已发来 `FIN`，内核正死等本机应用程序调用 `close()` 释放套接字。只要业务代码存在连接泄漏（如未关闭 HTTP Response Body 或未归还连接池），这些 `CLOSE_WAIT` 会一直挂到进程重启为止，唯一根治办法是排查并修复泄漏代码。

</details>
