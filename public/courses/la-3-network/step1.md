> ⚠️ **环境适配**：当前离线实验机无物理外网卡，初始化脚本已启用回环接口 `lo`（配置 `127.0.0.1/8` 与实验子网 `10.10.0.1/24`）并注入静态实验路由。实操使用原生 `ip` 与 `ping`，多网卡与 JSON 输出等完整发行版特性在下方同步对照。

刚上架的新节点连不上数据库，机房确认“配置已启、IP 没配错”，可出站流量全断——排查打开 `ip addr` 一看，网卡标志位有 `UP` 却唯独缺了 `LOWER_UP`（物理链路未连通），或者路由表里根本没有通往目标网段的出口。网络排障切忌盲猜，第一步永远是直接向内核核对**链路层、地址层与路由表**三道真相。

早期 Linux 依赖 `net-tools`（`ifconfig`、`route`、`arp`），通过古老的 **`ioctl()`** 逐项陷入内核查询，既不支持策略路由与多辅助 IP，也看不见容器时代的 Network Namespace。现代生产 Linux（RHEL 8+、Ubuntu 20.04+、Debian 11+）已全面切换至基于 **Netlink 套接字** 的 **`iproute2`** 套件，统一入口正是 `ip`。

## 1. 查看网络接口与 IP 地址配置

执行 `ip addr`（可简写为 `ip a`）一次看全二层链路状态与三层 IP 配置：

```bash
ip addr
```{{exec}}

**预期输出 / 观察要点**：

~~~text
1: lo: <LOOPBACK,UP,LOWER_UP> mtu 16436 qdisc noqueue
    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00
    inet 127.0.0.1/8 scope host lo
    inet 10.10.0.1/24 scope global lo
~~~

逐项解码关键状态位：
- **`<LOOPBACK,UP,LOWER_UP>`**：
  - `UP` 是**管理态（Admin UP）**，代表管理员通过 `ip link set ... up` 打开了逻辑开关；
  - `LOWER_UP` 是**物理链路态（Carrier UP）**，代表网线插妥、光模块有光或虚拟网桥已就绪。若出现 `UP` 却无 `LOWER_UP`，系统配置无罪，请直奔网线、交换机端口或宿主机网桥！
- **`mtu 16436`（最大传输单元）**：标准以太网 MTU 为 `1500` 字节；回环接口纯内存拷贝不走物理帧，MTU 极大（现代内核默认 `65536`）。VPN / VXLAN / 容器 Overlay 网络若未调小 MTU，极易引发“小包 `ping` 通、大包 TLS 握手卡死”的 PMTU 黑洞。
- **`inet 10.10.0.1/24`（CIDR 前缀）**：`/24` 表示前 24 位为网络号（掩码 `255.255.255.0`），后 8 位为主机号，共 `254` 个可用主机地址（`10.10.0.1` ~ `10.10.0.254`）。

### 生产服务器网卡命名演进：`eth0` 去哪了？

现代发行版通过 `systemd-udevd` 启用**可预测网络接口命名**，杜绝多网卡重启后因探测顺序抖动导致 `eth0`/`eth1` 互换、防火墙和路由全乱的事故：
- **`ens33`**：主板或虚拟化平台报告的 PCIe 热插拔槽位号 33（VMware / KVM 常见）。
- **`enp0s3`**：PCI 总线 `0`、插槽 `3` 上的以太网卡（`en` = Ethernet，`wl` = WLAN）。
- **`eno1`**：主板板载集成网卡 1 号（BIOS/固件索引）。

## 2. 查验内核路由表与最长前缀匹配

IP 标识主机身份，而内核路由表（FIB）决定每个出站包到底从哪张网卡交给哪台下一跳路由器。查看主路由表：

```bash
ip route
```{{exec}}

**预期输出 / 观察要点**：

~~~text
10.20.0.0/24 dev lo
~~~

出站数据包在内核里的查表路径如下：

~~~text
  出站 IP 包 ──▶ 策略规则 (ip rule)
                    ├── [1] local 表 (最高优：本机自有 IP 与 127.0.0.0/8，ip route 默认不显示)
                    ├── [2] main  表 (ip route 默认展示：按最长前缀匹配 /32 > /24 > /16 > default)
                    └── [3] default 表 ──▶ 均未命中则回 Network is unreachable
~~~

- **最长前缀匹配（Longest Prefix Match）**：目的 IP 同时匹配 `/24` 明细路由与 `default`（`0.0.0.0/0`）默认网关时，内核永远优先走更精确的 `/24`。
- **为何 `127.0.0.1/8` 没出现在 `ip route` 中？** 本机自有 IP 和回环网段由内核托管在优先级最高的 **`local` 表**里，而 `ip route` 默认只展示 **`main` 表**。

在完整发行版的生产服务器上，排障最省心的做法是直接让内核替你算一遍选路结果：

~~~bash
# 生产主机典型路由表
ip route
# default via 10.0.1.1 dev ens33 proto static metric 100
# 10.0.1.0/24 dev ens33 proto kernel scope link src 10.0.1.42 metric 100

# 排障必杀技：直接问内核“去 8.8.8.8 实际会选哪张网卡、哪个源 IP 和下一跳”
ip route get 8.8.8.8

# 自动化脚本友好：输出结构化 JSON（完整版 iproute2 支持）
ip -j addr show dev ens33
~~~

## 3. 验证三层连通性（ICMP 回环测试）

发送 3 个 ICMP Echo Request 验证本机回环协议栈工作正常（Linux 下 `ping` 默认无限发送，务必指定 `-c` 次数）：

```bash
ping -c 3 127.0.0.1
```{{exec}}

**预期输出 / 观察要点**：

~~~text
PING 127.0.0.1 (127.0.0.1): 56 data bytes
64 bytes from 127.0.0.1: seq=0 ttl=64 time=1.200 ms
...
3 packets transmitted, 3 packets received, 0% packet loss
~~~

> ❌ **线上常见排障反模式**
> 1. **把“`ping` 不通”等同于“业务不通”**：云安全组、SLB 与公网网关普遍静默丢弃 ICMP 防扫描，此时 `ping` 100% 丢包，但 TCP 80/443 业务完好无损。确认服务可达必须测试目标传输层端口。
> 2. **在运维脚本里解析 `ifconfig` 输出**：Alpine、Debian Minimal 与绝大多数容器镜像早已移除 `net-tools`，脚本迁移即报 `ifconfig: not found`。请彻底转向 `ip` 工具族。

> 🧠 **核心直觉**：排障网络层先看 `ip addr` 里的 `UP`/`LOWER_UP` 验链路，再看 `ip route` 按最长前缀确认出口，最后才用连通性工具做端到端验证。
