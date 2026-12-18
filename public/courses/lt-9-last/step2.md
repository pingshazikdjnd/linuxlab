## 入侵抓现行现场：`w` 里赫然出现陌生 IP 正在执行 `curl ... | sh`！

凌晨 03:21，你接到异常登录告警切上主机，第一时间敲下 `who -uH` 和 `w`，屏幕瞬间让人后背发凉——一个陌生境外 IP 正挂在 `pts/1` 上，`IDLE` 为 `0.00s`，`WHAT` 列赫然显示正在拉取远程木马脚本！

此时**切忌手抖直接 `reboot` 重启或胡乱 `rm -rf`**。先看清实时在线巡检命令，再严格照着 SRE 入侵应急响应链路沉着处置：

```bash
# 查看全部在线会话，-u 附加空闲时长(IDLE)与对应终端进程 PID，-H 显示表头
who -uH

# 查看更全的运行时状态（含最近启动时刻、运行级别与已退出的死进程项）
who -a

# 生产最常用：一屏看清系统 Load、全部在线用户、来源 IP 与此刻执行的前台命令(WHAT)
w
```

`w` 命令典型案发现场解剖：

~~~text
 03:21:15 up 42 days, 11:04,  2 users,  load average: 0.15, 0.12, 0.08
USER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU WHAT
ops      pts/0    10.20.3.15       09:15    1:20m  0.05s  0.01s -bash
root     pts/1    185.220.101.42   03:18    0.00s  1.42s  1.38s curl -fsSL http://... | sh
~~~

**四列秒判要点**：
- **`TTY`**：`tty1`–`tty6` / `ttyS0` 为本地键盘、带外管理卡（IPMI/iDRAC）或云控制台 VNC；`pts/0`、`pts/1` 为 SSH 远程创建的伪终端；
- **`IDLE`**：距上次键盘输入的空闲时长——`0.00s` 代表**入侵者此刻正在实时敲命令**；
- **`JCPU` / `PCPU`**：`JCPU` 为该终端下全部进程（含后台作业）累计 CPU；`PCPU` 为当前 `WHAT` 前台命令消耗的 CPU；
- **`WHAT`**：此刻正在运行的前台指令，已直接坐实正在投递恶意载荷。

## 入侵应急响应五步处置链（IR SOP）

> ❌ **致命新手反模式：发现入侵后立刻 `reboot` 重启，或把可疑脚本随手 `rm -rf`**
> 重启会在一秒内彻底抹掉内存里的无文件木马（`memfd`）、隐藏进程、C2 外连套接字与 `/run/utmp` 现场；更致命的是，只要持久化后门还在，开机 10 秒后木马就会自动满血重连！

~~~text
[ 确认存在非法在线会话或 root 疑似沦陷 ]
                  │
                  ▼  Step 1: 断网止血 + 冻结易失现场（先保证据，再动手）
       云安全组/交换机封禁全部出网与非白名单入网（仅保留你的跳板机通道）
       导出 w / last -aF / ps auxwf / ss -tulnp 到独立取证目录
                  │
                  ▼  Step 2: 精准踢出非法会话（核对 TTY，别踢了自己！）
       pkill -9 -t pts/1
                  │
                  ▼  Step 3: 地毯式清查五大持久化后门
       ├─ SSH 公钥：/root/.ssh/authorized_keys & 各用户 ~/.ssh/authorized_keys
       ├─ 影子特权账号：awk -F: '$3 == 0 {print $1}' /etc/passwd & /etc/sudoers.d/*
       ├─ 定时挖矿：/etc/crontab、/etc/cron.d/*、/var/spool/cron/*、systemctl list-timers
       ├─ 自启服务/脚本：/etc/systemd/system/、/etc/rc.local、~/.bashrc、/etc/profile.d/
       └─ Rootkit 劫持：/etc/ld.so.preload（被注入后会劫持 ps/ss 隐藏木马进程！）
                  │
                  ▼  Step 4: 假定机内全凭据已泄露 ──▶ 全量轮换密码/密钥/DB/AK-SK + SSH 加固
                  │
                  ▼  Step 5: 云原生终极铁律 ──▶ 留磁盘快照交安全取证，干净镜像重建（绝不带毒服役）
~~~

### 现场必备取证与清查命令包

```bash
# 1. 冻结易失取证快照（不要覆盖 /tmp，落盘到 root 专属取证目录）
mkdir -p /root/ir_evidence
w > /root/ir_evidence/w.txt
last -aF > /root/ir_evidence/last.txt
ps auxwf > /root/ir_evidence/ps.txt
ss -tulnp > /root/ir_evidence/ss.txt

# 2. 按伪终端号精准踢出非法会话（执行前用 tty 命令确认你自己的终端号！）
pkill -9 -t pts/1

# 3. 揪出除 root 外的 UID=0 隐藏特权账号
awk -F: '$3 == 0 {print $1}' /etc/passwd
```

**SSH 生产加固基线（`/etc/ssh/sshd_config`）**：全面禁用密码登录（`PasswordAuthentication no`）、禁止 root 密码直连（`PermitRootLogin prohibit-password`），并在云安全组层面把 22 端口严格收敛到堡垒机白名单。

<details class="micro-quiz">
<summary>🤔 现场微思考：凌晨收到异常登录告警，检查发现 <code>w</code> 里已经没有陌生会话，但 <code>last</code> 底部显示 <code>wtmp begins</code> 就在 15 分钟前。值班同学提议“攻击者已经走了，我们立刻 <code>reboot</code> 清掉可能残留的内存木马，然后继续让机器扛线上流量”。这个处置方案错在哪两处？</summary>

错在两点致命操作：**第一，立刻 `reboot` 会直接销毁内存中的隐藏进程、网络连接、无文件木马与 `/run/utmp` 现场**，让安全团队彻底失去溯源证据，且无法清除已写入磁盘的持久化后门（SSH 公钥、Cron、systemd、`/etc/ld.so.preload`），重启后木马会立刻复活；**第二，`wtmp` 已被篡改擦除说明 `root` 权限极可能沦陷，绝不能“带毒继续服役”**。正确做法是先隔离出网保留跳板通道并冻结证据、制作磁盘快照交安全取证、全量轮换机内涉及的数据库与云凭据，最后用干净镜像重新交付节点。

</details>

> 🧠 **核心直觉**：遇到入侵牢记“先断外网保现场，再踢会话查五大后门”；一旦 `root` 沦陷，永远留快照取证、全量换凭证并干净重建，绝不靠重启碰运气。
