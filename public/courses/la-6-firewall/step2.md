> 📖 **阅读与对照模式**：本节聚焦生产环境编写安全防火墙策略的正确顺序、`-I` 与 `-A` 的关键区别、规则持久化方案，以及远程 SSH 改防火墙时如何 100% 避免把自己锁在门外。

## 1. 精准放行与封锁：有状态防火墙标准范式

生产服务器的 `INPUT` 链强烈建议采用**“白名单思维 + 连接追踪（conntrack）”**：

```bash
# 1. 放行本地回环接口 lo（严禁遗漏，否则本机进程间通信、本地数据库/DNS 解析全部瘫痪）
sudo iptables -A INPUT -i lo -j ACCEPT

# 2. 放行所有已建立连接及关联回包（否则本机发起 curl/apt 更新的响应包会被 INPUT 拦截！）
sudo iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# 3. 仅允许内网跳板机段访问 SSH 22 端口
sudo iptables -A INPUT -p tcp -s 10.0.10.0/24 --dport 22 -j ACCEPT

# 4. 对公网放行 HTTPS 443，同时限制单 IP 新建连接速率防 CC/爆破
sudo iptables -A INPUT -p tcp --dport 443 -m conntrack --ctstate NEW -j ACCEPT

# 5. 精准紧急封禁恶意扫描/攻击源 IP（注意必须用 -I 插到链顶或相关放行规则之前！）
sudo iptables -I INPUT 1 -s 203.0.113.88 -j DROP

# 6. 按行号精准删除某条旧规则（先用 --line-numbers 查编号）
sudo iptables -D INPUT 5
```

### 为什么紧急封禁 IP 必须用 `-I`（Insert）而不是 `-A`（Append）？

> ⚠️ **经典翻车场景：封了个寂寞**
> 许多运维在遭受攻击时习惯敲 `iptables -A INPUT -s 203.0.113.88 -j DROP`，结果发现攻击流量依然哗哗进来！
> 原因在于 `-A` 是追加到链尾：如果前面第 4 条规则已经写了 `ACCEPT tcp dpt:443`，来自 `203.0.113.88` 的 443 流量在第 4 条就已经匹配放行并退出链了，根本走不到链尾的 `DROP`！
> 紧急止血封禁源 IP 必须使用 **`-I INPUT 1`** 插到放行规则之前（且若已有存量恶意长连接，还要确保插在 `ESTABLISHED` 规则之前，或配合 `conntrack -D -s <IP>` 踢断旧连接）。

## 2. 规则持久化：别让一次重启清空整套防线

`iptables` 命令修改的只是**内核内存中的当前规则表**，服务器一旦重启就会全部丢失！不同发行版的持久化机制不同：

```bash
# Debian / Ubuntu 系：安装持久化组件并落盘到 /etc/iptables/rules.v4
sudo apt install -y iptables-persistent
sudo netfilter-persistent save
# 等价手工保存与恢复
sudo sh -c 'iptables-save > /etc/iptables/rules.v4'
sudo iptables-restore < /etc/iptables/rules.v4

# RHEL / Rocky / CentOS 系：通常由 firewalld 托管，若裸用 iptables-services：
sudo service iptables save    # 写入 /etc/sysconfig/iptables
```

> ⚠️ **与 Docker / Kubernetes 共存时的重大禁忌**
> Docker 与 kube-proxy 会动态往 `nat` 表和 `FORWARD` 链注入大量规则（如 `DOCKER`、`DOCKER-USER`、`KUBE-SERVICES`）。
> - **绝对不要**在跑着 Docker 的主机上随意执行 `iptables -F` 或 `systemctl restart iptables`——这会瞬间摧毁所有容器端口映射与跨容器网络！
> - 若要拦截公网访问 Docker 映射的端口（Docker 默认绕过宿主机 `INPUT` 链，走 `PREROUTING -> FORWARD`！），规则必须加在 **`DOCKER-USER`** 链中。

## 3. 远程运维保命指南：绝对避免“把自己锁在 SSH 门外”

> ❌ **史上最经典的机房买机票事故**
> 在远程 SSH 会话中，先敲了 `iptables -P INPUT DROP`（把默认策略改成全丢弃）或者先敲了 `iptables -F`（清空所有规则，而此时默认策略恰好已经是 `DROP`）——按下回车的 0.1 秒后，你的 SSH 终端彻底僵死，只能联系机房接 KVM 或去云控制台找 VNC 救援！

### 生产变更铁律（三道保险）

1. **先备份**：改之前先执行 `sudo iptables-save > /tmp/iptables.backup`。
2. **先挂自动回滚“死人开关”（Dead Man's Switch）**：利用 `at` 或后台定时命令，如果 3 分钟后你没来得及取消它（说明你被锁外面了），系统自动恢复旧规则并重置默认策略为 `ACCEPT`！

```bash
# 启动 3 分钟后自动恢复旧规则的保命后台任务
sudo sh -c 'sleep 180 && iptables-restore < /tmp/iptables.backup' &
ROLLBACK_PID=$!

# 执行你的危险防火墙调整（务必先放行 22 和 ESTABLISHED，再改默认策略为 DROP）
sudo iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 22 -j ACCEPT
sudo iptables -P INPUT DROP

# 另开一个新 SSH 窗口确认能正常登录！确认无误后，取消自动回滚任务：
sudo kill $ROLLBACK_PID
```

3. **先建放行规则，最后才改默认策略 `-P INPUT DROP`**，且清规则前先设 `-P INPUT ACCEPT`。
