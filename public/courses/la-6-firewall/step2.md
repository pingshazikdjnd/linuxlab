远程连着生产服务器准备收紧防火墙，刚敲下 `iptables -P INPUT DROP` 或 `iptables -F`，回车一响 SSH 终端瞬间僵死——你亲手把自己锁死在 22 端口之外，只能联系机房接 KVM 或去云控制台找 VNC 救急。编写生产防火墙策略，**规则顺序、容器路径与防锁死保险**缺一不可。

## 1. 有状态防火墙白名单范式

生产服务器的 `INPUT` 链强烈建议遵循**白名单 + 连接追踪**（`conntrack`）基线：

```bash
# 1. 放行回环接口 lo（严禁漏配，否则本机进程通信与本地 DNS/数据库全瘫痪）
sudo iptables -A INPUT -i lo -j ACCEPT

# 2. 放行已建立及关联回包（否则本机主动 curl / apt 更新的响应包会被 INPUT 拦下）
sudo iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# 3. 仅允许内网跳板机网段访问 SSH 22 端口
sudo iptables -A INPUT -p tcp -s 10.0.10.0/24 --dport 22 -j ACCEPT

# 4. 对外放行 HTTPS 443 新建连接
sudo iptables -A INPUT -p tcp --dport 443 -m conntrack --ctstate NEW -j ACCEPT

# 5. 紧急封禁攻击源 IP（必须用 -I 插到放行规则之前！）
sudo iptables -I INPUT 1 -s 203.0.113.88 -j DROP

# 6. 按行号精准删掉某条旧规则（先配合 --line-numbers 查清编号）
sudo iptables -D INPUT 5
```

### 避坑核心：为什么紧急封禁必须用 `-I` 而不是 `-A`？

> ❌ **经典翻车：封了个寂寞**
> 遭受扫描攻击时顺手敲 `iptables -A INPUT -s 203.0.113.88 -j DROP`，攻击流量却丝毫未减！原因是 `-A` 把规则追加到了链尾，而前面第 4 条早已写着 `ACCEPT tcp dpt:443`——攻击流量在第 4 条就放行退链，根本走不到链尾的 `DROP`！
> 紧急止血必须用 **`-I INPUT 1`** 插到放行规则之前；若攻击者已有存量长连接，还需确保插在 `ESTABLISHED` 规则之前，或配合 `conntrack -D -s <IP>` 踢断旧会话。

## 2. 规则持久化与容器宿主机禁忌

`iptables` 命令只修改**内核内存中的运行态规则**，服务器重启即全数清零，变更确认后必须落盘持久化：

```bash
# Debian / Ubuntu 系：持久化到 /etc/iptables/rules.v4
sudo apt install -y iptables-persistent
sudo netfilter-persistent save
# 等价手工保存与恢复
sudo sh -c 'iptables-save > /etc/iptables/rules.v4'
sudo iptables-restore < /etc/iptables/rules.v4

# RHEL / Rocky / CentOS 系：通常由 firewalld 托管；裸用 iptables-services 时：
sudo service iptables save    # 写入 /etc/sysconfig/iptables
```

> ⚠️ **与 Docker / Kubernetes 共存时的两大禁忌**
> Docker 与 `kube-proxy` 会动态往 `nat` 表与 `FORWARD` 链写入大量规则（如 `DOCKER`、`DOCKER-USER`、`KUBE-SERVICES`）：
> 1. **严禁**在运行 Docker 的宿主机随意执行 `iptables -F` 或重启传统 `iptables` 服务，这会瞬间摧毁所有容器端口映射与跨容器网络。
> 2. 拦截公网访问容器暴露端口时，规则不能写在 `INPUT` 链，而必须写入 Docker 预留的 **`DOCKER-USER`** 链。

## 3. 远程变更保命 SOP：三道保险防锁死 SSH

> ❌ **高危反模式：未放行 22 端口前先切默认策略 `-P INPUT DROP`，或在策略为 `DROP` 时直接执行 `iptables -F`**
> 清空所有放行规则的瞬间默认 `DROP` 立即接管，你的 SSH 控制通道将在 0.1 秒内彻底失联。

远程调防火墙前，务必先挂上“死人开关（Dead Man's Switch）”——若 3 分钟内你被锁在外面没能取消定时器，系统自动回滚旧规则救你一命：

```bash
# 1. 变更前立刻全量备份
sudo iptables-save > /tmp/iptables.backup

# 2. 用 nohup 启动 3 分钟自动回滚保命任务（必须免疫 SSH 断线触发的 SIGHUP！）
sudo nohup sh -c 'sleep 180 && iptables-restore < /tmp/iptables.backup' >/dev/null 2>&1 &
ROLLBACK_PID=$!
# 备选更稳妥写法（若已安装 at）：echo "iptables-restore < /tmp/iptables.backup" | sudo at now + 3 minutes

# 3. 永远先放行 ESTABLISHED 与 22 端口，最后一步才改默认策略为 DROP
sudo iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 22 -j ACCEPT
sudo iptables -P INPUT DROP

# 4. 保持当前窗口不断，另开一个全新 SSH 窗口实测能正常登录！确认无误后解除回滚：
sudo kill $ROLLBACK_PID
```

> 🧠 **核心直觉**：改生产防火墙永远“先备份挂回滚、先放行后关门、紧急封禁用 `-I` 置顶”，验证新 SSH 窗口可连后再落盘持久化。

<details class="micro-quiz">
<summary>🤔 现场微思考：在宿主机 <code>INPUT</code> 链第 1 行添加了 <code>iptables -I INPUT 1 -p tcp --dport 8080 -j DROP</code>，为什么外网依然能畅通无阻地访问宿主机上 <code>docker run -p 8080:80</code> 映射的容器？</summary>

因为 Docker 端口映射在 **`PREROUTING` 链的 `nat` 表**就通过 DNAT 把数据包的目标 IP 改写成了容器内网地址（如 `172.17.0.2:80`）。紧接着内核做路由判决时发现目标不再是宿主机本机，数据包直接拐进 **`FORWARD` 链**，压根不会经过 `INPUT` 链！要限制外部访问 Docker 映射端口，必须把拦截规则加在 Docker 专供管理员插队的 **`DOCKER-USER`** 链中。

</details>
