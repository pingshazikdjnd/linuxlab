> 📖 **阅读与对照模式**：当前精简内核镜像未加载 `ip_tables` / `nf_tables` 防火墙内核模块，也未安装 `iptables` / `nft`。本关深度剖析 Linux 内核 Netfilter 钩子架构、四表五链匹配流程与生产环境规则审计方法（同时涵盖现代 `nftables` / `firewalld` / `ufw` 演进关系）。

在 Linux 网络安全体系中，人们常说的“防火墙”在内核底层其实是 **Netfilter** 子系统。`iptables`（以及新一代的 `nftables`、`firewalld`、`ufw`）都只是运行在用户态的配置工具——它们负责把管理员写好的规则下发到内核空间；真正以纳秒级速度逐包拦截、放行或做 NAT 地址改写的，是嵌入在内核 TCP/IP 协议栈中的 **5 个 Netfilter 钩子点（Hooks）**。

## 1. 数据包在内核里的“四表五链”流转路径

理解数据包穿行内核时的精确顺序，是写出正确防火墙规则与 NAT 转发规则的唯一捷径：

```text
                      ┌───────────────┐
                      │  本机用户态进程 │
                      └───────┬───────┘
                        ▲     │
                 [INPUT]│     │[OUTPUT]
                        │     ▼
 网卡进包 ──▶ [PREROUTING] ──▶ (路由判决) ──▶ [FORWARD] ──▶ [POSTROUTING] ──▶ 网卡出包
                                               ▲                  ▲
                                               └──── 转发流量 ─────┘
```

### 五条内置链（Chains = 5 个内核钩子点）

| 链名 | 触发时机 | 常见职责 |
| :--- | :--- | :--- |
| `PREROUTING` | 数据包刚进网卡、**尚未做路由判决** | DNAT（端口映射/目标地址改写，如 K8s NodePort / 负载均衡） |
| `INPUT` | 路由判决后确认**目的地址是本机** | **宿主机入站防护核心**：决定哪些端口/源 IP 允许访问本机服务 |
| `FORWARD` | 路由判决后确认目的地址不是本机、**需要转发** | 路由器、Docker 容器网桥（`docker0`）或 NAT 网关的跨网段隔离 |
| `OUTPUT` | 由**本机进程主动产生**的出站包 | 限制本机反弹 Shell 或禁止外连恶意 C2 服务器 |
| `POSTROUTING` | 路由判决完成、**即将从网卡发出前** | SNAT / `MASQUERADE`（容器或内网机器共享宿主机公网 IP 上网） |

### 四张功能表（Tables，同一钩子点按优先级从高到低执行）

1. **`raw`**（最高优先级）：决定是否跳过连接追踪（`NOTRACK`），高并发 DDoS 防护或 LVS 场景用于避免 `nf_conntrack` 表被打爆。
2. **`mangle`**：修改 IP 包头标记（TTL、TOS、DSCP、内核内部 `MARK`，用于策略路由）。
3. **`nat`**：网络地址与端口转换（DNAT / SNAT / MASQUERADE），**注意：同一连接只有首包经过 `nat` 表，后续包由 `conntrack` 状态表直接改写**。
4. **`filter`**（默认表，不加 `-t` 即操作此表）：执行包过滤决策——`ACCEPT`（放行）、`DROP`（静默丢弃，对端只能苦等超时）、`REJECT`（明确回送 ICMP/TCP RST 拒绝报文）。

## 2. 生产级规则审计：一次看清计数器、行号与默认策略

排查“服务端口已经监听但外部连不上”时，第一时间审计防火墙规则。务必加上 `-n`（禁用 DNS 反查）、`-v`（显示命中的数据包/字节计数器与网卡）以及 `--line-numbers`（显示规则序号）：

```bash
# 审计默认 filter 表全部规则（最常用黄金组合）
sudo iptables -L -n -v --line-numbers

# 审计 nat 表（排查 Docker / Kubernetes 端口转发与 SNAT 故障必查）
sudo iptables -t nat -L -n -v --line-numbers

# 以最接近实际脚本的原生命令格式导出当前整张防火墙规则（无截断、最适合 diff 与备份）
sudo iptables-save
```

典型生产审计输出与解码：

```text
Chain INPUT (policy DROP 1842 packets, 98340 bytes)
num   pkts bytes target     prot opt in     out     source               destination
1    42190 5820K ACCEPT     all  --  lo     *       0.0.0.0/0            0.0.0.0/0
2   891204  412M ACCEPT     all  --  *      *       0.0.0.0/0            0.0.0.0/0            ctstate RELATED,ESTABLISHED
3      312 18720 ACCEPT     tcp  --  eth0   *       10.0.0.0/8           0.0.0.0/0            tcp dpt:22
4    58901 3534K ACCEPT     tcp  --  eth0   *       0.0.0.0/0            0.0.0.0/0            tcp dpt:443
5       94  5640 DROP       all  --  *      *       203.0.113.88         0.0.0.0/0
```

读懂这份输出的三个核心细节：
- **从上往下“首次匹配即终止”（First-Match Wins）**：一旦某条规则命中并跳到终结目标（`ACCEPT`/`DROP`/`REJECT`），后续规则直接跳过！因此把 `RELATED,ESTABLISHED` 放在最前面能命中 99% 的活跃连接，极大降低内核逐条遍历 CPU 开销。
- **`pkts / bytes` 计数器是排障神器**：连续执行两次 `iptables -L INPUT -nv`，如果某条 `DROP` 规则或 `policy DROP` 后的计数器随你的测试请求同步递增，就能 100% 实锤是哪一条规则拦住了流量！
- **`iptables` 与 `nftables` 的演进**：RHEL 8+、Debian 10+、Ubuntu 22.04+ 已将内核引擎升级为 `nftables`（`nft list ruleset`），`iptables` 命令多通过 `iptables-nft` 兼容层映射到同一套内核表；而 `ufw`（Ubuntu）与 `firewalld`（RHEL）则是更上层的区域/策略封装前端。

> ❌ **高危反模式：在生产环境执行 `iptables -L` 不带 `-n`**
> 当规则里包含数十条外网黑名单 IP 时，不加 `-n` 会对每个 IP 发起同步 PTR 反向 DNS 查询，轻则卡顿数十秒，若内网 DNS 恰好不可达则直接挂死终端。**排障永远写 `iptables -L -n -v` 或 `iptables-save`。**
