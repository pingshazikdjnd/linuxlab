一次发版把空指针堆栈打进了死循环，半天内 `/var/log/journal` 膨胀到 30 GB 写满根分区；值班同学一慌直接敲了 `rm -rf /var/log/journal/*`，结果 `df -h` 显示磁盘依旧 100% 占满，数据库照样写不进数据。会查日志只是前半段，能安全清理与设死配额护栏才是生产过关标准。

## 1. 按服务单元联动聚焦与实时追踪

排查微服务链路故障时，别在全局日志里大海捞针，直接锁定 1~2 个关联 Unit 联合实时追踪：

```bash
# 查看 nginx 最后 50 行（-e 直接跳到末尾）
journalctl -u nginx.service -n 50 -e

# 同时实时追踪两个关联服务（按微秒级内核时间戳严丝合缝交错呈现！）
journalctl -u nginx.service -u php-fpm.service -f

# 锁定某服务最近 10 分钟的 err 日志，并用正则过滤关键字
journalctl -u order-api --since "10 minutes ago" -p err -g "timeout|refused"

# 按内核可信元数据字段精准检索（排查指定 PID / 进程名 / 用户）
journalctl _PID=1042
journalctl _COMM=sshd --since today
journalctl _UID=1000 --since "1 hour ago"
```

多服务联合追踪示例输出：

~~~text
Dec 17 10:21:08 prod-web-01 nginx[1042]: 2026/12/17 10:21:08 [error] 1043#1043: *8912 connect() failed (111: Connection refused) while connecting to upstream
Dec 17 10:21:08 prod-web-01 php-fpm[1890]: [17-Dec-2026 10:21:08] WARNING: [pool www] server reached pm.max_children setting (50), consider raising it
~~~

把 `-u nginx` 和 `-u php-fpm` 合并进同一条 `-f` 命令后，“上游 `php-fpm` 进程池打满 → `nginx` 报 502 / Connection refused”的因果链一目了然。

## 2. 日志盘爆满的紧急止血与长期治理

> ❌ **高危反模式：直接执行 `rm -rf /var/log/journal/*` 救急**
> 正在写入的 `systemd-journald` 依然握着活跃 `.journal` 文件的打开句柄（inode 未释放），暴力 `rm` 不仅**无法立即归还磁盘空间**（经典 `df` 满而 `du` 小的幽灵占用），还可能撕裂二进制索引结构。

### 紧急在线止血：`--rotate` + `--vacuum-*`

标准做法是先通知 `journald` 切分当前活跃日志为归档文件，再按体积、保留天数或文件数量优雅回收：

```bash
# 1. 评估当前二进制日志总磁盘占用
journalctl --disk-usage
# 示例输出：Archived and active journals take up 4.8G in the file system.

# 2. 先触发归档轮转（--vacuum 只回收已归档文件，活跃文件必须先 rotate）
sudo journalctl --rotate

# 3. 紧急瘦身三选一：按总空间 / 按保留天数 / 按文件个数回收
sudo journalctl --vacuum-size=500M
sudo journalctl --vacuum-time=7d
sudo journalctl --vacuum-files=5

# 4. 校验剩余日志文件完整性
journalctl --verify
```

### 长治久安：在 Drop-in 配置里设死容量与速率护栏

主机初始化基线（Ansible / Terraform）里就应把日志配额和防风暴限流锁死，避免单一应用刷屏拖垮整台宿主机：

```ini
# /etc/systemd/journald.conf.d/99-quota.conf
[Journal]
Storage=persistent
# 持久化日志上限 2GB，并保证所在分区至少留出 4GB 空闲空间
SystemMaxUse=2G
SystemKeepFree=4G
# 单个归档文件最大 100M，最长保留 14 天
SystemMaxFileSize=100M
MaxRetentionSec=14day
# 启用压缩（LZ4/ZSTD），通常可节省 70%~85% 磁盘空间
Compress=yes
# 防日志风暴限流：同一服务每 30 秒最多收 10000 条，超限丢弃并记数
RateLimitIntervalSec=30s
RateLimitBurst=10000
```

应用配置并复核占用：

```bash
sudo systemctl restart systemd-journald
journalctl --disk-usage
```

> 🧠 **核心直觉**：多服务排错靠 `-u A -u B -f` 拼出完整因果链，清理日志靠 `--rotate` 配 `--vacuum-*` 优雅回收，永不手工 `rm` 活跃 `.journal` 文件。

<details class="micro-quiz">
<summary>🤔 现场微思考：磁盘告警时直接执行 <code>sudo journalctl --vacuum-size=200M</code>，为什么日志占用有时依然停在 1.5 GB 几乎没降下来？</summary>

因为 `--vacuum-*` **只会清理已经归档（Archived）的历史日志文件**，绝不会动正在写入的活跃文件（Active Journal，如 `system.journal`）。如果大量日志恰好堆积在尚未切分的活跃文件里，必须先执行 `sudo journalctl --rotate` 强制将其封存归档并新建空活跃文件，随后再跑 `--vacuum-size=200M` 才能立刻把空间释放出来。

</details>
