> 📖 **阅读与对照模式**：配置 SSH 免密登录时，新手最常遇到“明明把公钥拷过去了，登录却依然要求输入密码”。90% 的根因都是 **`sshd` 极其严苛的权限与属主安全校验**。本节带你彻底打通公钥分发、权限排错、`sshd_config` 加固与 `~/.ssh/config` 工程化。

## 1. 标准公钥分发：首选 `ssh-copy-id`

不要手工复制粘贴折行导致公钥损坏，标准分发工具 `ssh-copy-id` 会自动创建远端 `~/.ssh`、修正权限、去重追加公钥：

```bash
# 将指定公钥安全追加到远端服务器 ops 用户的 ~/.ssh/authorized_keys
ssh-copy-id -i ~/.ssh/id_ed25519.pub -p 22 ops@10.0.1.50
```

若目标环境无 `ssh-copy-id`，可用原子管道手工落盘（注意 `umask 077` 保证创建瞬间无宽松权限窗口）：

```bash
cat ~/.ssh/id_ed25519.pub | ssh ops@10.0.1.50 \
  'umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys'
```

## 2. 血泪必背：`sshd` 的 `StrictModes` 权限红线

`sshd` 默认启用 `StrictModes yes`。在核对公钥前，它会逐级检查从用户家目录到 `authorized_keys` 的**属主（Owner）**与**写权限**——只要**同组（group）或其他人（other）拥有写权限**，`sshd` 就会认为公钥可能被旁人篡改过，**静默跳过公钥认证并回退到密码登录**！

| 路径 | 必须权限 | 八进制 | 说明 |
| :--- | :--- | :---: | :--- |
| 远端家目录 `~`（如 `/home/ops`） | `drwx------` 或 `drwxr-xr-x` | `700` / `755` | **严禁 `777` 或 `g+w`（如 `775`）！** 否则整套公钥认证直接失效 |
| `~/.ssh/` 目录 | `drwx------` | **`700`** | 仅本人可读/写/进入 |
| `~/.ssh/authorized_keys`（服务端） | `-rw-------` | **`600`** | 仅本人可读写 |
| `~/.ssh/id_ed25519`（客户端私钥） | `-rw-------` | **`600`** | 权限过宽（如 `644`）客户端直接报错 `UNPROTECTED PRIVATE KEY FILE` 拒绝使用 |
| `~/.ssh/config`（客户端配置） | `-rw-------` | **`600`** | 防止他人篡改你的跳板机或 `ProxyCommand` 注入恶意命令 |

排障必杀技：公钥登录失败时，客户端加 **`-vvv`** 打印详细协商日志，同时在服务端看认证日志：

```bash
# 客户端观察是否出现 "Offering public key" 与 "Server accepts key"
ssh -vvv ops@10.0.1.50

# 服务端直接抓出精确拒绝原因（常见：Authentication refused: bad ownership or modes for directory /home/ops）
sudo grep -i sshd /var/log/auth.log | tail -n 20   # Debian/Ubuntu
sudo grep -i sshd /var/log/secure | tail -n 20     # RHEL/Rocky
```

## 3. `~/.ssh/config` 工程化：一键秒连、跳板机与多路复用

当你需要管理几十台分属不同集群、不同端口、不同私钥且需经堡垒机中转的服务器时，手工敲 `ssh -i ... -p ... -J ...` 既低效又易错。把所有连接拓扑声明在本地 **`~/.ssh/config`**（权限 `600`）中：

```sshconfig
# 全局默认参数：保活防 NAT 断连 + 连接多路复用（二次打开同一主机秒连！）
Host *
    ServerAliveInterval 30
    ServerAliveCountMax 3
    IdentitiesOnly yes
    ControlMaster auto
    ControlPath ~/.ssh/cm-%r@%h:%p
    ControlPersist 10m

# 1. 公网堡垒机（跳板机）
Host bastion
    HostName 203.0.113.10
    User ops
    Port 2222
    IdentityFile ~/.ssh/id_ed25519_bastion

# 2. 内网业务网段：通过 ProxyJump 透明穿透堡垒机，私钥全程不落地堡垒机！
Host prod-web-*
    User deploy
    IdentityFile ~/.ssh/id_ed25519_prod
    ProxyJump bastion

Host prod-web-01
    HostName 10.0.20.11

Host prod-web-02
    HostName 10.0.20.12
```

配置完成后，连穿透跳板机的内网机器也只需要一条极简命令：

```bash
ssh prod-web-01
# 甚至 scp / rsync / sftp 都会自动继承 ~/.ssh/config 的端口、私钥与 ProxyJump！
```

> ⚠️ **高危警示：`ForwardAgent yes` vs `ProxyJump`**
> 切忌在不受信任的跳板机上开启 `ForwardAgent yes`（`-A`）——跳板机上的 `root` 用户可以劫持你的 agent socket 反向借用你的私钥登录其他机器！现代 OpenSSH 应始终使用 **`ProxyJump`（`-J`）**，由本地端到端直接与最终目标机加密握手，跳板机仅转发密文 TCP 流，零密钥暴露风险。

## 4. 服务端 `/etc/ssh/sshd_config` 生产加固清单

确认新开终端免密登录**100% 验证通过**后，再对服务端 `/etc/ssh/sshd_config` 执行最小攻击面加固：

```text
PermitRootLogin prohibit-password   # 禁止 root 密码登录（更严格可直接设为 no）
PasswordAuthentication no           # 彻底关闭密码认证，终结暴力破解
PubkeyAuthentication yes            # 仅启用公钥认证
MaxAuthTries 3                      # 单连接最大认证尝试次数
```

```bash
# 变更 sshd 配置铁律：先 -t 校验语法，reload 后保持当前会话不断开，另开新窗口实测登录！
sudo sshd -t && sudo systemctl reload sshd
```
