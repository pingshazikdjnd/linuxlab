> 📖 **阅读与对照模式**：本精简机无 `sshd` 与 PAM 审计栈。本关拆解 `wtmp`/`btmp` 二进制账本与爆破溯源，请在常规主机对照。

## 凌晨安全告警：陌生境外 IP 登录过生产机 `root`，怎么 5 分钟摸清全貌？

凌晨 03:25，安全平台弹出一条高危告警：**`prod-web-04 检测到非常用地 root SSH 登录`**。等你切上机器时，对方可能已经退出了。他什么时候进来的？停了多久？之前试了多少次密码爆破？日志有没有被擦过？

在 Linux 中，只要开启 SSH（`sshd`）或本地控制台登录，PAM 认证栈就会同步把登录事件写进结构化的 **`struct utmp` 二进制审计账本**（它们不是纯文本，直接 `cat` 会乱码，必须用专用审计命令解读），并与明文认证日志、远端日志中心共同构成完整的入侵溯源排查链：

~~~text
  SSH (sshd) / 本地控制台登录 ──▶ PAM 认证栈与登录进程
         │
         ├── 登录成功 ──▶ /run/utmp        (当前在线会话，tmpfs 重启清空)   ──▶ who / w 实时抓现行
         │           ├──▶ /var/log/wtmp    (历史成功登录 & reboot/crash)   ──▶ last -aF / last -x
         │           └──▶ /var/log/lastlog (全系统各 UID 末次登录稀疏账本)  ──▶ lastlog
         │
         └── 密码失败 ──▶ /var/log/btmp    (历史爆破失败记录，权限 0600)    ──▶ lastb -a 揪出 Top 攻击 IP
                                                                                     │
         ┌───────────────────────────────────────────────────────────────────────────┘
         ▼  防篡改交叉印证铁律（防黑客用 utmpdump 或 > wtmp 擦除本地脚印！）
  本地明文日志：/var/log/auth.log (Ubuntu/Debian) | /var/log/secure (RHEL/Rocky) | journalctl -u sshd
         └──▶ 最终铁证：远端集中日志平台 (ELK / Loki / SIEM 中攻击者无法篡改的异地副本)
~~~

### Linux 四张核心二进制审计账本速查

| 审计文件 | 记录内容 | 对应查询命令 | 权限与一线运维大坑 |
| --- | --- | --- | --- |
| **`/run/utmp`**（旧 `/var/run/utmp`） | **当前在线**登录会话 | `who`、`w`、`users` | 存放在内存 `tmpfs`，主机一重启即清零 |
| **`/var/log/wtmp`** | **历史成功登录**、登出与 `reboot`/`shutdown` | `last` | 只追加写入；若 `wtmp begins` 时间异常靠后，高度疑似被清空擦脚印 |
| **`/var/log/btmp`** | **历史登录失败**与爆破尝试 | `lastb`（需 root） | 权限严格为 `0600`（防普通用户窥探别人误输在用户名框的密码！）；公网机若缺 `logrotate` 极易被爆破撑爆数 GB 磁盘 |
| **`/var/log/lastlog`** | 每个系统 UID 的**最后一次登录** | `lastlog` | 稀疏文件！遇超大 UID 时 `ls -lh` 看似几百 GB，实占磁盘看 `du -sh` 极小 |

## 成功登录足迹与异常重启溯源：`last`

```bash
# 查看最近 20 条成功登录：-a 把完整 IP 置尾列（防 IPv4/IPv6 截断！），-F 显示含年份与秒的完整时间
last -a -F -n 20

# 仅聚焦排查高危账号（如 root）的历史登录记录
last -a -n 20 root

# 追溯系统异常重启与关机时间线（排查半夜主机宕机 / Panic / 电源掉电必备）
last -x reboot shutdown | head -n 15

# 读取已轮转归档的历史 wtmp 文件（回溯上周或上月的潜伏入侵记录）
last -f /var/log/wtmp.1 -a | head -n 30
```

典型输出与取证要点：

~~~text
root     pts/1        Tue Dec 17 03:18:41 2026 - Tue Dec 17 03:24:12 2026  (00:05)     185.220.101.42
ops      pts/0        Mon Dec 16 14:10:02 2026   still logged in                      10.20.3.15
reboot   system boot  Sun Dec 15 09:00:11 2026   still running                        5.15.0-91-generic
~~~

**重点盯防三大异常红灯**：
1. **非工作时间 + 陌生公网 IP**：如凌晨 3 点 `root` 从境外 IP 连入 `pts/1`，即便只停留 5 分钟也足够植入持久化后门；
2. **`crash` 标记**：会话结束位显示 `crash` 而非登出时刻，说明系统发生过非正常断电、硬重启或 Kernel Panic；
3. **`wtmp begins ...` 时间戳断层**：运行了一年的机器底部却显示 `wtmp begins` 在 10 分钟前，十有八九遭遇了 `> /var/log/wtmp` 毁尸灭迹。

## 暴力破解溯源与 Top 攻击源统计：`lastb`

公网暴露 22 端口的机器每天动辄承受数万次僵尸网络 SSH 密码爆破，用 `lastb` 串联文本管道三秒锁死攻击源与弱口令风险：

```bash
# 查看最近 20 次失败登录尝试
lastb -a -n 20

# 统计暴力破解频次最高的 Top 15 攻击源 IP
lastb -a | awk 'NF>2 && $1!="btmp" {print $NF}' | sort | uniq -c | sort -nr | head -n 15

# 统计攻击者最常撞库的用户名字典（核查是否存在未禁密码登录的弱口令业务账号）
lastb | awk 'NF>2 && $1!="btmp" {print $1}' | sort | uniq -c | sort -nr | head -n 10
```

> 💡 **交叉印证防篡改原则**：熟练攻击者常借 `utmpdump` 定点篡改或清空 `/var/log/wtmp`。安全审计绝不能只信 `last`，务必同时核对本地明文认证日志（`/var/log/auth.log` / `/var/log/secure` / `journalctl -u sshd`）及远端集中式日志平台（ELK / Loki / SIEM）的不可篡改副本。

> 🧠 **核心直觉**：`last -aF` 查成功足迹与异常重启，`lastb` 揪爆破源头，一旦发现 `wtmp` 时间断层立刻转向明文 `auth.log`/`secure` 与远端 SIEM 交叉取证。
