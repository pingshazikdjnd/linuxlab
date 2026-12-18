> 📖 **阅读与对照模式**：本关剖析生产 Linux 中 `systemd-journald` 的二进制索引架构、跨重启溯源与级别降噪，传统系统可对照 `/var/log` 与 `dmesg`。

服务器凌晨异常重启，天亮登上去准备执行 `journalctl -b -1` 复盘宕机前的最后遗言，却只看到本次开机记录——原来系统默认把日志放在内存盘 `/run/log/journal`，一掉电事故现场瞬间清零。摸清 `systemd-journald` 的存储与索引机制，才能在真正出事时捞出铁证。

过去日志散落在 `/var/log/messages`、`/var/log/syslog`、`/var/log/auth.log` 与十几个应用目录，跨服务对齐时间线全靠人肉 `grep`。`systemd-journald` 将内核日志、启动早期日志、各服务标准输出/错误与传统 `syslog` 统一汇入带索引的结构化二进制日志引擎，而 **`journalctl`** 就是它的统一查询入口。

## 1. `journald` 二进制日志架构与三大优势

~~~text
  [内核 kmsg] ───┐
  [服务 stdout] ─┼──▶ systemd-journald ──▶ 内核 SCM_CREDENTIALS 验真 + 字段哈希索引
  [syslog 报文] ─┘           │
                             ├── Storage=volatile   ──▶ /run/log/journal/  (纯内存，重启清零！)
                             └── Storage=persistent ──▶ /var/log/journal/  (落盘持久，跨重启可查)
~~~

纯文本日志在 GB 级排障与安全审计中短板明显，`journald` 的二进制格式针对性解决了三个痛点：
1. **内核态可信元数据注入**：写入日志时，`journald` 通过 UNIX 套接字辅助数据（`SCM_CREDENTIALS`）向内核核实发送方的真实 `_PID`、`_UID`、`_GID`、`_EXE` 与 `_SYSTEMD_UNIT`，进程无法伪造身份字段。
2. **字段哈希索引 + `mmap` 跳表**：`.journal` 文件自带字段哈希表与时间戳二分索引，执行 `-u nginx -p err --since "1 hour ago"` 直接跳表命中，避免全盘线性扫描。
3. **防篡改密封（FSS）**：启用 `Seal=yes` 后周期性以单向哈希密钥链对历史块封签，事后改动任意字节都会被 `journalctl --verify` 揪出。

> ❌ **高频排障反模式：上线前不检查日志是否已持久化**
> 不少精简云镜像默认只写内存盘 **`/run/log/journal/`**，机器一宕机重启，OOM 与 Kernel Panic 现场全无踪影！生产初始化基线务必确认 `/var/log/journal/` 存在，且 `/etc/systemd/journald.conf` 设为 `Storage=persistent`（或 `auto`）。

## 2. 按引导周期（Boot ID）与时间窗精准切片

线上切忌裸敲 `journalctl`（从头翻几十万行毫无意义），先锁定“哪次开机”和“告警前后时间窗”：

```bash
# 1. 列出历次开机记录（Boot ID 与起止时间）
journalctl --list-boots
# 示例输出：
# -2 3a9f1c... Wed 2026-12-16 02:10:01 CST—Wed 2026-12-16 23:44:50 CST
# -1 8d2e7b... Wed 2026-12-16 23:45:12 CST—Thu 2026-12-17 03:18:02 CST
#  0 f41a09... Thu 2026-12-17 03:18:25 CST—Thu 2026-12-17 11:05:19 CST

# 2. 复盘“上一次异常宕机前”最后 100 行（追查 OOM / Panic 必杀技）
journalctl -b -1 -n 100 --no-pager

# 3. 查看本次开机内核日志（等价于带绝对时间戳的 dmesg）
journalctl -k -b 0

# 4. 按绝对时间或自然语言相对时间窗检索
journalctl --since "2026-12-17 09:00:00" --until "2026-12-17 09:15:00"
journalctl --since "15 minutes ago"
journalctl --since today
```

## 3. 按 Syslog 优先级降噪与结构化导出

`journalctl -p` 遵循 RFC 5424 的 8 级严重度，传入某级别时自动显示**该级别及更严重级别**的日志：

| 数值 | 关键字 | 含义与排障定位 |
| :---: | :--- | :--- |
| `0` | `emerg` | 系统不可用（Kernel Panic 级别） |
| `1` | `alert` | 必须立即人工介入 |
| `2` | `crit` | 严重故障（硬件/文件系统损坏） |
| `3` | `err` | **常规业务/服务报错（排障最常用基线）** |
| `4` | `warning` | 警告（配额逼近、降级重试） |
| `5` | `notice` | 正常但关键的状态变更 |
| `6` | `info` | 常规运行信息 |
| `7` | `debug` | 调试级海量细节 |

```bash
# 查看本次开机以来的全部 err 及以上错误（快速扫雷）
journalctl -b -p err

# 筛选 warning 到 err 区间，并附带解释目录（-x）
journalctl -b -p err..warning -x

# 输出结构化 JSON，方便交给 jq 提取或导入日志平台
journalctl -n 5 -o json-pretty
```

模拟 `-o json-pretty` 输出片段：

```json
{
  "__REALTIME_TIMESTAMP": "1797472324182045",
  "_SYSTEMD_UNIT": "nginx.service",
  "_PID": "1042",
  "_UID": "0",
  "PRIORITY": "3",
  "MESSAGE": "bind() to 0.0.0.0:80 failed (98: Address already in use)"
}
```

> 🧠 **核心直觉**：排障查日志先确认落盘持久化，再用 `-b` 锁开机周期、`--since` 框时间窗、`-p err` 降噪，几秒直达根因。
