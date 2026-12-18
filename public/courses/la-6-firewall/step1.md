> 📖 **阅读与对照模式**：本关拆解生产 Linux 内核 Netfilter 四表五链与 `iptables` 规则审计，同时对照现代 `nftables` / `firewalld` 演进关系。

服务明明监听在 `0.0.0.0:443`，外部访问却只剩无尽超时，连一个 `Connection refused` 都不回——别急着反复重启进程，先看一眼防火墙计数器：十有八九是一条靠前的 `DROP` 规则，正在内核协议栈里以纳秒级速度默默吞掉数据包。

在 Linux 安全体系中，真正的“防火墙引擎”是内核态的 **Netfilter** 子系统。`iptables`（以及新一代 `nftables`、`firewalld`、`ufw`）都是用户态规则下发工具；实际逐包拦截、放行与改写 NAT 地址的，是嵌入内核 TCP/IP 协议栈中的 **5 个 Netfilter 钩子点（Hooks）**。

## 1. 数据包在内核里的“四表五链”流转路径

看清数据包穿行内核时的精确拐点，是写对防火墙与 NAT 规则的唯一捷径：

~~~text
                        ┌───────────────┐
                        │  本机用户态进程 │
                        └───────┬───────┘
                          ▲     │
                   [INPUT]│     │[OUTPUT]
                          │     ▼
 网卡进包 ──▶ [PREROUTING] ──▶ (路由判决) ──▶ [FORWARD] ──▶ [POSTROUTING] ──▶ 网卡出包
                                               ▲                  ▲
  同一钩子点表执行优先级：raw ─▶ mangle ─▶ nat ─▶ filter           └─ 转发/容器流量路径
~~~

### 五条内置链（Chains = 5 个内核钩子点）

| 链名 | 触发时机 | 核心职责 |
| :--- | :--- | :--- |
| `PREROUTING` | 报文刚进网卡、**尚未做路由判决** | DNAT（端口映射与目标地址改写，如 K8s NodePort、Docker `-p` 映射） |
| `INPUT` | 路由判决后确认**目的地址是本机** | **宿主机入站防护核心**：决定哪些源 IP 与端口可访问本机服务 |
| `FORWARD` | 路由判决后确认目的不是本机、**需要转发** | 路由器、Docker 容器网桥（`docker0`）或 NAT 网关的跨网段隔离 |
| `OUTPUT` | 由**本机进程主动发出**的出站包 | 管控主机外连，阻断反弹 Shell 或恶意 C2 外联 |
| `POSTROUTING` | 路由判决完成、**即将从网卡离开前** | SNAT / `MASQUERADE`（容器或内网节点共享宿主机公网 IP 上网） |

### 四张功能表（Tables，按优先级从高到低执行）

1. **`raw`**（最高优）：决定是否跳过连接追踪（`NOTRACK`），高并发网关或 LVS 场景用于防止 `nf_conntrack` 状态表被打爆。
2. **`mangle`**：改写 IP 包头（TTL、TOS、DSCP）或打内核 `MARK` 标签配合策略路由。
3. **`nat`**：地址与端口转换（DNAT / SNAT / MASQUERADE）；**同一连接仅首包走 `nat` 表**，后续包直接由 `conntrack` 状态表快速改写。
4. **`filter`**（默认表，省略 `-t` 即操作它）：执行最终放行/拦截决策——`ACCEPT`（放行）、`DROP`（静默丢弃，对端只能苦等超时）、`REJECT`（明确回送 ICMP/TCP RST 拒绝）。

## 2. 生产级规则审计：一次看全计数器、行号与策略

排查流量被拦时，第一时间用 `-n`（禁用 DNS 反查）、`-v`（显示命中包数/字节数与网卡）及 `--line-numbers`（显示序号）全面审计：

```bash
# 审计默认 filter 表全部规则（黄金组合）
sudo iptables -L -n -v --line-numbers

# 审计 nat 表（排查 Docker / Kubernetes 端口映射与 SNAT 必查）
sudo iptables -t nat -L -n -v --line-numbers

# 以最接近脚本的原始语法导出全量规则（无截断、最适合 diff 与变更前备份）
sudo iptables-save
```

典型生产审计输出：

~~~text
Chain INPUT (policy DROP 1842 packets, 98340 bytes)
num   pkts bytes target     prot opt in     out     source               destination
1    42190 5820K ACCEPT     all  --  lo     *       0.0.0.0/0            0.0.0.0/0
2   891204  412M ACCEPT     all  --  *      *       0.0.0.0/0            0.0.0.0/0            ctstate RELATED,ESTABLISHED
3      312 18720 ACCEPT     tcp  --  eth0   *       10.0.0.0/8           0.0.0.0/0            tcp dpt:22
4    58901 3534K ACCEPT     tcp  --  eth0   *       0.0.0.0/0            0.0.0.0/0            tcp dpt:443
5       94  5640 DROP       all  --  *      *       203.0.113.88         0.0.0.0/0
~~~

读懂输出的三个关键细节：
- **首次匹配即终止（First-Match Wins）**：规则从上到下顺序扫描，命中任意终结目标（`ACCEPT`/`DROP`/`REJECT`）立刻退出当前链。把 `RELATED,ESTABLISHED` 置顶可让 99% 活跃连接第一跳即放行，大幅降低 CPU 开销。
- **`pkts / bytes` 计数器是实锤神器**：连续执行两次 `iptables -L INPUT -nv`，若某条 `DROP` 或 `policy DROP` 的计数器随你的测试包同步递增，就能 100% 锁定拦路规则。
- **向 `nftables` 演进**：RHEL 8+、Debian 10+、Ubuntu 22.04+ 已将内核引擎升级为 `nftables`（`nft list ruleset`），`iptables` 多经 `iptables-nft` 兼容层下发到同一套内核表；`ufw` 与 `firewalld` 则是更上层的策略封装前端。

> ❌ **高危反模式：生产环境敲 `iptables -L` 忘加 `-n`**
> 当规则表存有几十条外网黑名单 IP 时，不加 `-n` 会逐条发起同步反向 PTR 解析，轻则终端卡死几十秒，内网 DNS 抖动时直接挂死会话。**排障永远自带 `-n` 或直接看 `iptables-save`。**

> 🧠 **核心直觉**：数据包按 Netfilter 钩子穿行四表五链、链内按顺序“首次匹配即停”，盯紧 `iptables -L -nv` 计数器就能一眼坐实流量死在哪一条规则上。
