> ⚠️ **本机兼容提示（适配实操）**：当前离线虚拟机无外部物理网卡，初始化脚本已为你启用本地回环接口 `lo`（配置 `127.0.0.1/8` 与实验子网地址 `10.10.0.1/24`）并注入一条静态实验路由。实操使用 BusyBox 原生 `ip` 与 `ping`，多网卡与 JSON 输出等完整发行版特性在下方同步对照。

早期 Linux 网络管理依赖 `net-tools` 套件（`ifconfig`、`route`、`arp`），它们通过上世纪的 **`ioctl()` 系统调用** 与内核通信，不仅每次查询需要反复陷入内核，还无法支持**策略路由（Policy Routing）**、**多 IP 辅助地址**和容器时代的 **Network Namespace（网络命名空间）**。现代生产 Linux（RHEL 8+、Ubuntu 20.04+、Debian 11+）已全面切换至基于 **Netlink 套接字** 的 **`iproute2`** 套件，核心入口即为 `ip` 命令。

## 1. 查看网络接口与 IP 地址配置

执行 `ip addr`（可简写为 `ip a`）查看当前主机全部二层链路与三层 IP 信息：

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

逐项解码内核网络栈状态：
- **`<LOOPBACK,UP,LOWER_UP>`**：
  - `UP` 是**管理态（Admin UP）**，表示你通过 `ip link set ... up` 启用了网卡；
  - `LOWER_UP` 是**物理链路态（Carrier UP）**，表示网线已插好、光模块有光或虚拟交换机端口已连通。线上出现 `UP` 但缺少 `LOWER_UP`，说明系统配置没问题，故障在网线、交换机端口或宿主机网桥！
- **`mtu 16436`（最大传输单元）**：标准以太网 MTU 为 `1500` 字节；回环接口纯内存拷贝不走物理帧，MTU 可设得很大（现代内核默认 `65536`）。VPN/VXLAN/Overlay 网络若未调小 MTU，极易引发“小包 `ping` 通、大包 TLS 握手卡死”的黑洞故障。
- **`inet 10.10.0.1/24`（CIDR 前缀）**：`/24` 表示前 24 位为网络号（掩码 `255.255.255.0`），后 8 位为主机号，共有 `2^8 - 2 = 254` 个可用主机地址（`10.10.0.1` ~ `10.10.0.254`）。

### 生产服务器网卡命名演进：`eth0` 去哪了？

现代发行版通过 `systemd-udevd` 启用了**可预测网络接口命名（Predictable Network Interface Names）**，防止多网卡机器重启后因内核探测顺序抖动导致 `eth0` 与 `eth1` 互换、引发流量全断：
- **`ens33`**：主板或虚拟化平台提供的 PCIe 热插拔槽位号 33（VMware / KVM 常见）。
- **`enp0s3`**：PCI 总线 `0`、插槽 `3` 上的以太网卡（`en`=Ethernet，`wl`=WLAN）。
- **`eno1`**：主板集成板载网卡 1 号（Firmware/BIOS 索引）。

## 2. 查验内核路由表（`main` 表与最长前缀匹配）

IP 地址标识了主机身份，而内核路由表（FIB，Forwarding Information Base）决定了每个出站 IP 包该从哪张网卡发给哪台下一跳路由器。查看主路由表：

```bash
ip route
```{{exec}}

**预期输出 / 观察要点**：

~~~text
10.20.0.0/24 dev lo
~~~

- 当内核转发数据包时，会对目的 IP 按**最长前缀匹配（Longest Prefix Match）**检索路由表：例如同时存在 `/24` 明细路由与 `default`（即 `0.0.0.0/0`）默认网关时，优先命中更精确的 `/24`。
- **为何 `127.0.0.1/8` 没有出现在 `ip route` 中？** Linux 内核实际维护多张策略路由表（`ip rule` 控制查询顺序）：本机自有 IP 与回环网段由内核自动写入优先级最高的 **`local` 路由表**，而 `ip route` 默认展示的是 **`main` 路由表**。

在完整发行版的生产服务器上，典型的 `ip route` 输出如下：

~~~bash
# 生产主机典型路由表与路径探测
ip route
# default via 10.0.1.1 dev ens33 proto static metric 100
# 10.0.1.0/24 dev ens33 proto kernel scope link src 10.0.1.42 metric 100

# 排障神技：直接询问内核“去往某目标 IP 实际会走哪张网卡和源 IP”
ip route get 8.8.8.8

# 脚本友好：输出结构化 JSON（完整版 iproute2 支持）
ip -j addr show dev ens33
~~~

## 3. 验证三层连通性（ICMP 回环测试）

发送 3 个 ICMP Echo Request 测试回环协议栈是否工作正常（Linux 下 `ping` 默认无限发送，务必指定 `-c` 次数）：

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

> ❌ **线上常见排障误区**
> 1. **“ping 不通就等于网络不通”**：许多云安全组、负载均衡或公网网关会显式丢弃 ICMP 协议包以防扫描，此时 `ping` 100% 丢包，但 TCP 80/443 业务完全正常。确认服务端口连通必须测对应传输层端口。
> 2. **在运维脚本中硬编码解析 `ifconfig`**：Alpine、Debian Minimal 及大量容器镜像默认已移除 `net-tools`，脚本迁移后直接报 `ifconfig: not found`。请统一使用 `ip` 工具族。
