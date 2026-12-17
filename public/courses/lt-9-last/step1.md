> 📖 **阅读与对照模式**：当前精简单机虚拟机采用自动串口登录，未运行 `sshd`、PAM 认证栈，也没有维护生产级 `wtmp`/`btmp` 二进制审计日志与 `lastb`/`w` 命令。本关系统讲解 Linux 登录审计数据库的底层机制、暴力破解溯源命令以及安全取证注意事项。

## Linux 登录审计的三张核心二进制账本

当主机开启 SSH（`sshd`）或本地控制台登录时，PAM 认证模块和登录进程会自动将所有登录事件写入结构化的 **`struct utmp` 二进制记录文件**（注意：它们**不是**纯文本文件，直接 `cat` 或 `grep` 会输出乱码，必须用专用审计命令读取）：

| 审计文件 | 记录内容 | 对应查询命令 | 默认权限与运维陷阱 |
| --- | --- | --- | --- |
| **`/run/utmp`**（旧路径 `/var/run/utmp`） | **当前正处于在线状态**的登录会话 | `who`、`w`、`users` | 存放在内存 `tmpfs` 中，重启即清空 |
| **`/var/log/wtmp`** | **历史所有成功登录**、登出以及系统 `reboot` / `shutdown` 记录 | `last` | 只追加写入；若被清空或出现时间断层，高度疑似攻击者擦除脚印 |
| **`/var/log/btmp`** | **历史所有登录失败**（输错密码、爆破尝试）记录 | `lastb`（需 root） | 权限严格为 `0600`（防止普通用户偷窥别人误输在用户名栏里的密码！）；遭遇 SSH 爆破时若缺 `logrotate` 极易膨胀到数 GB 撑爆磁盘 |
| **`/var/log/lastlog`** | 每个系统 UID 的**最后一次登录**记录（稀疏文件） | `lastlog` | 遇到极大 UID（如 `nobody` / 域账号）时 `ls -lh` 看似几百 GB，实际 `du -sh` 很小 |

## 成功登录足迹与异常重启溯源：`last`

```bash
# 查看最近 20 条成功登录记录，-a 把完整来源 IP 放到最后一列（防止 IPv4/IPv6 被截断！），-F 显示含年份与秒的完整时间
last -a -F -n 20

# 仅排查某个高危账号（如 root）的登录历史
last -a -n 20 root

# 追溯系统异常重启与关机时间线（排查半夜主机宕机/内核 Panic/电源故障的必备命令）
last -x reboot shutdown | head -n 15

# 读取已轮转归档的历史 wtmp 文件（回溯上个月的入侵记录）
last -f /var/log/wtmp.1 -a | head -n 30
```

典型输出与取证要点：

```text
root     pts/1        Tue Dec 17 03:18:41 2026 - Tue Dec 17 03:24:12 2026  (00:05)     185.220.101.42
ops      pts/0        Mon Dec 16 14:10:02 2026   still logged in                      10.20.3.15
reboot   system boot  Sun Dec 15 09:00:11 2026   still running                        5.15.0-91-generic
```

**重点盯防三大异常信号**：
1. **非工作时间 + 陌生公网 IP**：如凌晨 3 点 `root` 从境外 IP 登录（`pts/1`），即便只停留了 5 分钟也足够植入后门！
2. **`crash` 标记**：若某次会话结束时间显示 `crash` 而非具体登出时间，说明系统发生了非正常断电、硬重启或 Kernel Panic。
3. **`wtmp begins ...` 时间异常靠后**：一台运行了一年的机器，`last` 底部却显示 `wtmp begins Tue Dec 17 03:20:00`，高度怀疑有人用 `> /var/log/wtmp` 擦除了日志！

## 暴力破解溯源与 Top 攻击源统计：`lastb`

公网暴露 22 端口的服务器每天可能承受数万次僵尸网络 SSH 密码爆破。用 `lastb` 配合文本管道瞬间揪出最猖狂的攻击 IP 与被猜解的用户名：

```bash
# 查看最近 20 次失败登录尝试
lastb -a -n 20

# 统计暴力破解频次最高的 Top 15 攻击源 IP
lastb -a | awk 'NF>2 && $1!="btmp" {print $NF}' | sort | uniq -c | sort -nr | head -n 15

# 统计攻击者最常尝试的用户名字典（核查是否存在未禁用密码登录的弱口令业务账号）
lastb | awk 'NF>2 && $1!="btmp" {print $1}' | sort | uniq -c | sort -nr | head -n 10
```

> 💡 **交叉印证防篡改（SRE 安全取证原则）**：
> 熟练的入侵者往往会通过 `utmpdump` 定点编辑或直接清空 `/var/log/wtmp` 来隐藏行踪。因此审计绝不能只信 `last`，必须同时交叉核对**明文认证日志**（Debian/Ubuntu 看 `/var/log/auth.log`，RHEL/CentOS/Rocky 看 `/var/log/secure`，systemd 环境看 `journalctl -u sshd`）以及远程集中式日志服务器（ELK / Loki / SIEM）中**攻击者无法本地篡改的副本**！
