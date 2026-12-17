> 📖 **阅读与对照模式**：本节详解生产环境中按服务单元（Unit）精准追踪日志、多条件交叉过滤，以及避免 `/var/log/journal` 撑爆根分区的容量治理规范。

## 1. 按服务单元精准聚焦与实时追踪

绝大多数业务排障只需锁定 1~2 个相关联的 Unit，避免被整台机器的海量系统噪声淹没：

```bash
# 查看 nginx 服务的最后 50 行日志（-e 直接跳到末尾）
journalctl -u nginx.service -n 50 -e

# 实时滚动追踪（等价于 tail -f），支持同时追踪多个关联服务！
journalctl -u nginx.service -u php-fpm.service -f

# 仅看某次发布后（最近 10 分钟）某服务的错误日志，并用正则过滤关键字
journalctl -u order-api --since "10 minutes ago" -p err -g "timeout|refused"

# 按内核自动记录的元数据字段精准匹配（排查某 PID 或某程序）
journalctl _PID=1042
journalctl _COMM=sshd --since today
journalctl _UID=1000 --since "1 hour ago"
```

模拟实时追踪输出：

```text
Dec 17 10:21:08 prod-web-01 nginx[1042]: 2026/12/17 10:21:08 [error] 1043#1043: *8912 connect() failed (111: Connection refused) while connecting to upstream
Dec 17 10:21:08 prod-web-01 php-fpm[1890]: [17-Dec-2026 10:21:08] WARNING: [pool www] server reached pm.max_children setting (50), consider raising it
```

可以看到同时传入 `-u nginx -u php-fpm -f` 后，两个服务的日志按微秒级内核时间戳严丝合缝地交错呈现——一眼就能锁定“上游 `php-fpm` 进程池打满 → `nginx` 报 502/Connection refused”的完整因果链！

## 2. 日志盘爆满的预防与紧急止血（磁盘配额治理）

> ❌ **真实线上事故与致命反模式**
> 某业务应用上线后陷入每秒千条异常堆栈刷屏，数小时内 `/var/log/journal` 膨胀到 30 GB 直接打满根分区 `/`！
> **绝对禁止**：粗暴执行 `rm -rf /var/log/journal/*`！正在写入的 `systemd-journald` 仍持有已删除文件的句柄（inode 未释放），不仅磁盘空间**不会立刻释放**（经典 `df` 满但 `du` 小的幽灵占用），还可能导致正在写入的二进制索引损坏。

### 正确做法 1：紧急在线安全清理（`--vacuum-*`）

先评估当前占用，再让 `journalctl` 优雅地执行日志轮转（`--rotate`）并按体积或时间回收归档文件：

```bash
# 1. 查看当前二进制日志总磁盘占用
journalctl --disk-usage
# 模拟输出：Archived and active journals take up 4.8G in the file system.

# 2. 先触发一次归档切分（只回收已归档文件，正在写入的活跃文件需先 rotate）
sudo journalctl --rotate

# 3. 紧急瘦身三选一：按总空间 / 按保留天数 / 按文件个数回收
sudo journalctl --vacuum-size=500M
sudo journalctl --vacuum-time=7d
sudo journalctl --vacuum-files=5

# 4. 校验剩余日志文件完整性
journalctl --verify
```

### 正确做法 2：长治久安——在 `/etc/systemd/journald.conf` 设死配额上限

生产服务器初始化（Ansible / Terraform 基线）时务必锁定日志配额与写入速率限制，杜绝单应用日志风暴拖垮整机：

```ini
# /etc/systemd/journald.conf.d/99-quota.conf
[Journal]
Storage=persistent
# 持久化日志最大不超过 2GB，且确保磁盘至少留出 4GB 空闲空间
SystemMaxUse=2G
SystemKeepFree=4G
# 单个归档文件最大 100M，最长保留 14 天
SystemMaxFileSize=100M
MaxRetentionSec=14day
# 启用压缩（LZ4/ZSTD），通常可节省 70%~85% 磁盘空间
Compress=yes
# 防日志风暴限流：同一服务每 30 秒最多收 10000 条，超限丢弃并记录丢弃计数
RateLimitIntervalSec=30s
RateLimitBurst=10000
```

应用配置（注意用 `restart` 或向 `systemd-journald` 发信号刷新）：

```bash
sudo systemctl restart systemd-journald
journalctl --disk-usage
```
