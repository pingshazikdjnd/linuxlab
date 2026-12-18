> 📖 **阅读与对照模式**：沙盒无外网与 OpenSSH 客户端，本关聚焦 SCP/SFTP 加密通道、协议演进与生产排坑，建议结合本地终端对照演练。

## 从一次打满网卡与漏敲冒号的现场说起

凌晨排障时，有人不加限速直接用 `scp` 从线上节点拉取 20 GB 崩溃日志，瞬间把千兆业务网卡打满，引发周边服务 RPC 超时雪崩；还有人急着上传发布包敲了 `scp app.tar.gz ops@10.0.1.20`，漏掉末尾的冒号 `:`，命令竟安静返回 `0`——把包复制成了当前本地目录下名叫 `ops@10.0.1.20` 的普通文件。`scp` 与 `sftp` 看似只有一行语法，用好它们却需要摸透背后的 SSH 隧道机制与协议边界。

## 底层机制：SSH 加密隧道与 OpenSSH 9.0 演进

无论是 `scp` 还是 `sftp`，都不是独立裸跑的网络协议，而是复用 SSH（默认 TCP 22 端口）建立的安全通道：

1. **握手与密钥协商**：客户端与服务端通过 ECDH（如 Curve25519）完成密钥交换，协商本次会话的对称加密算法（如 ChaCha20-Poly1305 / AES-256-GCM）。
2. **主机身份校验（防 MITM）**：客户端比对服务端公钥指纹与本地 `~/.ssh/known_hosts`，拦截中间人劫持。
3. **身份认证与子通道**：通过公钥认证（推荐 `Ed25519`）或口令认证后，开启加密通道同步文件字节流与元数据（权限位、`mtime`/`atime`）。

### 穿透堡垒机的数据路径（`-J` / `ProxyJump`）

~~~text
  [ 本地终端 ] ══════ 端到端 SSH 加密通道（直达内网目标机）══════▶ [ 内网节点 10.0.5.12 ]
        │                                                               ▲
        └─────── 仅做 TCP 转发，不落盘、无法窥探明文 ────▶ [ 堡垒机 Bastion ] ─┘
~~~

### 传统 SCP 协议 vs OpenSSH 9.0+ SFTP 子系统

- **传统 SCP 协议（1983 年 `rcp` 遗产）**：连接后在远端静默拉起 `scp -t`（收）或 `scp -f`（发），依赖远端 Shell 展开路径和通配符，既存在文件名注入风险（CVE-2019-6111），也不支持标准目录查询与断点续传。
- **OpenSSH 9.0+（2022 年起）默认切换**：现代 Linux/macOS 中的 `scp` **底层默认改走 SFTP 二进制帧协议**，彻底告别远端 Shell 通配符注入；仅当对接未开启 `Subsystem sftp` 的老旧交换机或嵌入式固件时，才需要显式加 `-O` 回退传统 SCP 协议。

## SCP 高频参数矩阵与实战模板

`scp` 沿用与 `cp` 对称的“源 → 目标”语法，远程路径写作 `[user@]host:<path>`：

| 参数 | 含义与底层效果 | 生产关键提醒 |
| --- | --- | --- |
| `-P <port>` | 指定远端 SSH 端口 | **务必大写 `-P`**（小写 `-p` 是保留权限与时间戳） |
| `-p` | 保留权限位与时间戳 | 迁移脚本与配置时避免丢失可执行位 |
| `-i <key>` | 指定私钥文件 | 如 `-i ~/.ssh/prod_ed25519` |
| `-r` | 递归拷贝整个目录 | 默认会解引用并跟随符号链接（Symlink） |
| `-l <Kbit/s>` | 限制传输带宽上限 | **单位是 Kbit/s 而非 KB/s**；限速 10 MB/s 需写 `-l 81920` |
| `-C` | 开启 SSH 通道 gzip 流压缩 | 跨公网传纯文本日志提速显著；万兆内网或已压缩 `.tar.gz`/`.zst` 开 `-C` 反而白烧 CPU |
| `-J <jump>` | 经跳板机透传（`ProxyJump`） | 文件不落盘跳板机，端到端加密直达内网 |
| `-3` | 经由本机中转在两台无直连主机间传输 | 解决两台目标机网络隔离但本机均可达的场景 |
| `-O` | 强制回退传统 SCP 协议 | 对接 OpenWrt/老旧网络设备等无 `sftp-server` 远端 |

### 生产高频命令模板

```bash
# 1. 指定非标端口 + 私钥，上传发布包并保留权限
scp -P 2222 -i ~/.ssh/prod_ed25519 -p release.tar.gz ops@10.0.1.20:/opt/releases/

# 2. 限速拉取线上大日志（5 MB/s = 40960 Kbit/s，纯文本可开 -C 压缩）
scp -C -l 40960 ops@10.0.1.20:/var/log/nginx/access.log ./access_prod.log

# 3. 穿透堡垒机直传内网数据库节点，敏感文件不落地跳板机
scp -J ops@bastion.example.com:2222 ./schema.sql dbadmin@10.0.5.12:/tmp/

# 4. 递归上传目录（确认目录内无指向 / 的循环软链接）
scp -r ./configs/ ops@10.0.1.20:/etc/myapp/
```

## SFTP 交互式传输与批处理

相比“一锤子买卖”的 `scp`，`sftp` 提供加密交互会话，**原生支持远端目录浏览、改名删文件以及断点续传（`reget`/`reput`）**，并且能被安全团队在 `/etc/ssh/sshd_config` 中用 `ForceCommand internal-sftp` + `ChrootDirectory` 锁死在指定沙盒目录内（禁止 Shell 登录）。

```bash
# 1. 连接交互式 SFTP（指定端口同样是大写 -P）
sftp -P 2222 -i ~/.ssh/prod_ed25519 ops@10.0.1.20

# 会话内双端命令（带 l 前缀操作本地，不带操作远端）：
# sftp> pwd / lpwd            # 查看远端 / 本地当前目录
# sftp> ls -lh / lls -lh      # 列出远端 / 本地文件
# sftp> cd /var/log / lcd /tmp
# sftp> get -r app_logs/      # 递归下载目录
# sftp> reget huge_dump.sql   # 断点续传下载（断线接着传）
# sftp> put -p release.tgz    # 上传并保留权限与时间戳
# sftp> bye                   # 退出会话
```

配合公钥免密登录时，还能用 `-b` 驱动无人值守批处理上传：

```bash
cat << 'EOF' > upload.batch
cd /opt/releases
put -p app-v2.3.tar.gz
ls -lh app-v2.3.tar.gz
bye
EOF
sftp -b upload.batch -P 2222 ops@10.0.1.20
```

## 工具选型对照：SCP vs SFTP vs Rsync

| 维度 | `scp` | `sftp` | `rsync -e ssh` |
| --- | --- | --- | --- |
| 底层通道 | SSH（OpenSSH 9+ 走 SFTP） | SSH SFTP 子系统 | SSH 隧道 |
| 断点续传 | 不支持（断线重来） | 支持（`reget`/`reput`） | 支持（`--partial` / `-P`） |
| 增量同步 | 全量重传 | 全量重传 | **块级增量差异同步** |
| 海量小文件 | 极慢（逐文件往返） | 较慢 | 较快（或 `tar \| ssh` 流式最快） |
| 保留软链接 | 否（默认解引用拷贝） | 视客户端而定 | **完整保留（`-a`）** |
| 最佳场景 | 临时传单个/少量中小文件 | 仅放行 SFTP 沙盒账号的合规传输、大文件续传 | 目录镜像同步、持续发布、大备份增量同步 |

## 生产环境四大高危避坑清单

> ❌ **高危避坑 1：远端 `~/.bashrc` 打印文字导致传输报错 `Received message too long`**
> 若远端账号的 `~/.bashrc` 或 `/etc/profile` 在非交互会话里输出了 `echo "Welcome"`，明文文本会直接混进 SSH 二进制协议流导致传输失败。执行 `ssh user@host true` 检查是否有非空输出即可一秒定位！

> ❌ **高危避坑 2：漏写远端路径的冒号 `:`**
> `scp app.tar.gz ops@10.0.1.20` 少敲了 `:/tmp/` 时命令不会报错，而是默默在本地生成一份名为 `ops@10.0.1.20` 的副本。

> ❌ **高危避坑 3：不限速拉大文件打爆网卡，或把 `-l` 当成 KB/s**
> 线上拉取大日志或备份务必限速，并牢记 `-l` 单位是 **Kbit/s**（1 MB/s = 8192 Kbit/s）；写 `-l 10240` 实际只给了约 1.25 MB/s。

> ⚠️ **性能避坑 4：海量小文件切忌直接 `scp -r`**
> 传输 10 万个几 KB 的小文件时，逐文件握手 RTT 会让 `scp -r` 慢到怀疑人生。优先用 `rsync -avz --bwlimit=10000`，或用管道边打包边流式传输、零临时落盘：
> ```bash
> tar -cf - ./many_small_files | gzip -1 | ssh ops@10.0.1.20 "gunzip | tar -xf - -C /opt/target"
> ```

> 🧠 **核心直觉**：单文件应急用 `scp`（牢记大写 `-P`、冒号 `:` 与 Kbit/s 限速 `-l`），合规沙盒与断点续传用 `sftp`，目录同步和海量小文件毫不犹豫上 `rsync` 或 `tar | ssh`。

<details class="micro-quiz">
<summary>🤔 现场微思考：在内网万兆集群里执行 <code>scp -C -l 10240 db_backup.tar.gz ops@10.0.1.20:/backup/</code>，结果传输速度卡在 1.2 MB/s 且 CPU 飙升，这两个参数各踩了什么坑？</summary>

同时踩了两个经典参数坑：第一，`-l` 的单位是 **Kbit/s** 而非 KB/s，`-l 10240` 换算后只有 `10240 / 8 = 1280 KB/s ≈ 1.25 MB/s`；第二，`db_backup.tar.gz` 本身已经过 gzip 压缩，再加 `-C` 强行二次流压缩几乎压不出体积，却白白吃满单核 CPU。万兆内网传压缩包应去掉 `-C`，并按实际期望带宽乘以 8192 计算 `-l` 值。

</details>
