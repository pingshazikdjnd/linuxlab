明明把公钥一字不差地粘进了远端 `~/.ssh/authorized_keys`，一连 `ssh` 却依旧固执地弹出密码提示——折腾半小时翻开服务端认证日志才恍然大悟：不过是因为同事顺手把用户家目录改成了 `chmod 775`，踩中了 `sshd` 的 `StrictModes` 静默拦截红线。

## 1. 标准公钥分发：首选 `ssh-copy-id`

避免手工复制粘贴引发断行破坏公钥，优先使用 `ssh-copy-id` 自动建目录、修权限并去重追加：

```bash
# 将指定公钥安全写入远端 ops 用户的 ~/.ssh/authorized_keys
ssh-copy-id -i ~/.ssh/id_ed25519.pub -p 22 ops@10.0.1.50
```

若本机或极简环境缺少 `ssh-copy-id`，可用 `umask 077` 原子管道手工落盘，杜绝文件刚创建时的宽松权限窗口：

```bash
cat ~/.ssh/id_ed25519.pub | ssh ops@10.0.1.50 \
  'umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys'
```

## 2. 排错铁律：`sshd` 的 `StrictModes` 权限红线

`sshd` 默认开启 `StrictModes yes`，验签前会逐层审核家目录、`.ssh/` 与 `authorized_keys` 的**属主与写权限**——只要同组（group）或其他人（other）有写权限，`sshd` 就认定公钥可能已被旁人篡改，**静默跳过公钥认证并回退密码登录**：

| 路径 | 允许权限 | 八进制 | 关键说明 |
| :--- | :--- | :---: | :--- |
| 远端家目录 `~`（如 `/home/ops`） | `drwx------` 或 `drwxr-xr-x` | `700` / `755` | **严禁 `777` 或 `g+w`（如 `775`）**，否则整套公钥认证静默失效 |
| `~/.ssh/` 目录 | `drwx------` | **`700`** | 仅属主可读/写/进入 |
| `~/.ssh/authorized_keys`（服务端） | `-rw-------` | **`600`** | 仅属主可读写 |
| `~/.ssh/id_ed25519`（客户端私钥） | `-rw-------` | **`600`** | 权限过宽（如 `644`）客户端直接报错 `UNPROTECTED PRIVATE KEY FILE` 拒用 |
| `~/.ssh/config`（客户端配置） | `-rw-------` | **`600`** | 防止旁人篡改跳板机或注入恶意 `ProxyCommand` |

排障双板斧：客户端加 **`-vvv`** 看协商全过程，服务端直查认证日志揪出拒绝理由：

```bash
# 客户端观察是否出现 "Offering public key" 与 "Server accepts key"
ssh -vvv ops@10.0.1.50

# 服务端直出精确拒因（典型：Authentication refused: bad ownership or modes for directory /home/ops）
sudo grep -i sshd /var/log/auth.log | tail -n 20   # Debian / Ubuntu
sudo grep -i sshd /var/log/secure | tail -n 20     # RHEL / Rocky
```

## 3. `~/.ssh/config` 工程化：跳板穿透与连接多路复用

管理数十台不同端口、不同私钥且需经堡垒机中转的服务器时，把连接拓扑统一声明在本地 **`~/.ssh/config`**（权限 `600`）：

```sshconfig
# 全局默认：保活防 NAT 断连 + 连接多路复用（同主机二次打开毫秒级直通）
Host *
    ServerAliveInterval 30
    ServerAliveCountMax 3
    IdentitiesOnly yes
    ControlMaster auto
    ControlPath ~/.ssh/cm-%r@%h:%p
    ControlPersist 10m

# 1. 公网堡垒机
Host bastion
    HostName 203.0.113.10
    User ops
    Port 2222
    IdentityFile ~/.ssh/id_ed25519_bastion

# 2. 内网业务机群：经 ProxyJump 透明穿透堡垒机，私钥绝不落地堡垒机
Host prod-web-*
    User deploy
    IdentityFile ~/.ssh/id_ed25519_prod
    ProxyJump bastion

Host prod-web-01
    HostName 10.0.20.11

Host prod-web-02
    HostName 10.0.20.12
```

配置完毕后，连穿透跳板机的内网节点也只需一句短命令（`scp` / `rsync` / `sftp` 全部自动继承）：

```bash
ssh prod-web-01
```

> ❌ **高危安全反模式：在跳板机上开启 `ForwardAgent yes`（`ssh -A`）**
> 开启 Agent 转发后，跳板机上会暴露你的 `SSH_AUTH_SOCK` 套接字——跳板机的 `root` 或被攻陷的同用户进程可以直接借你的代理签发登录请求，横移到你名下所有内网核心服务器！现代 OpenSSH 一律使用 **`ProxyJump`（`-J`）**，由本地端到端直连目标机握手，跳板机只看到无法解密的 TCP 密文流。

## 4. 服务端 `/etc/ssh/sshd_config` 最小攻击面加固

务必在**新开终端实测公钥登录 100% 成功**后，再收紧 `/etc/ssh/sshd_config`：

~~~text
PermitRootLogin prohibit-password   # 禁止 root 密码登录（更严可直接设 no）
PasswordAuthentication no           # 彻底关闭密码认证，终结暴力破解
PubkeyAuthentication yes            # 仅允许公钥认证
MaxAuthTries 3                      # 限制单连接认证尝试次数
~~~

```bash
# 变更 sshd 配置保命铁律：先 -t 查语法，reload 后保活当前窗口，另开新窗口验证登录！
sudo sshd -t && sudo systemctl reload sshd
```

> 🧠 **核心直觉**：免密失败先查 `700`/`600` 权限与服务端日志，多机跳板用 `ProxyJump` 绝不留密钥在跳板机，改 `sshd_config` 永远保活旧窗口再验新连接。

<details class="micro-quiz">
<summary>🤔 现场微思考：通过公网跳板机连接内网数据库节点时，为什么安全团队明令禁止 <code>ssh -A</code>（Agent Forwarding），而强制要求改用 <code>ProxyJump</code>（<code>ssh -J</code>）？</summary>

使用 `ssh -A` 时，你的本地 `ssh-agent` 会被映射成一个位于跳板机 `/tmp/ssh-*/agent.*` 的 UNIX 套接字；一旦跳板机被攻破或管理员存在恶意，对方就能直接利用该套接字替你完成身份签名，悄无声息横向登录你拥有权限的任意内网机器。而 `ProxyJump` 仅让跳板机做纯 TCP 端口转发，你与目标内网机之间的加密与挑战签名完全在端到端隧道内完成，跳板机既碰不到私钥也借不到代理。

</details>
