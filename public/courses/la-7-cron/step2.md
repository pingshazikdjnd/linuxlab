手工在终端运行 `/opt/backup.sh` 稳稳通过，写进 `crontab` 后却一连几天悄无声息零产物；更惊险的是，某条每分钟跑一次的数据同步脚本遇上数据库抖动变慢，新旧实例一分钟叠一个，10 分钟就把 64 核宿主机拖进 OOM。90% 的定时任务事故都不在时间语法，而在**隐蔽字符、极简环境与并发重入**。

## 1. 五段式时间表达式与高频写法

用户级 `crontab` 每行由 **5 个时间字段 + 执行命令** 组成：

~~~text
┌───────────── 分钟 (0 - 59)
│ ┌───────────── 小时 (0 - 23)
│ │ ┌───────────── 日期 (1 - 31)
│ │ │ ┌───────────── 月份 (1 - 12)
│ │ │ │ ┌───────────── 星期 (0 - 7，0 与 7 均代表周日)
│ │ │ │ │
* * * * *  <command to execute>
~~~

核心操作符：`*`（任意值）、`,`（离散列表，如 `1,15`）、`-`（区间，如 `1-5`）、`/`（步进频率，如 `*/5`）。

| 表达式 | 含义 | 典型生产场景 |
| :--- | :--- | :--- |
| `*/5 * * * *` | 每 5 分钟一次（00, 05, 10...） | 健康巡检、指标采集上报 |
| `0 3 * * *` | 每天凌晨 `03:00` | 数据库物理备份、冷数据归档 |
| `30 2 * * 0` | 每周日凌晨 `02:30` | 全量快照、历史大表整理 |
| `0 9-18 * * 1-5` | 周一至周五朝九晚六整点 | 工作时段业务报表推送 |
| `0 0 1 * *` | 每月 1 日零点 | 月度账单汇总、日志月归档 |
| `@reboot` | 机器开机 `crond` 启动时跑一次 | 开机自检（另支持 `@daily`、`@hourly` 等宏） |

> ⚠️ **三大最隐蔽的 Cron 语法暗坑**
> 1. **“日期”与“星期”同时指定是逻辑或（OR），不是与（AND）！**
>    `0 3 15 * 1` 的意思是“每月 15 号 **或者** 每个周一”凌晨 3 点都会跑！若真要“既是 15 号又是周一”，必须在命令中加条件：`0 3 15 * * [ "$(date +\%u)" = "1" ] && /opt/task.sh`。
> 2. **在 crontab 行内写未转义的 `%` 会被当场截断为换行符！**
>    直接写 `$(date +%F)` 会直接报错失效——`cron` 规范把未转义的 `%` 解析为 stdin 换行符，必须转义成 `\%`（`$(date +\%F)`）或封装进独立 `.sh` 脚本文件调用。
> 3. **切忌上百台机器齐刷刷对齐在 `0 0 * * *`**：同一秒冲击数据库或接口会人为制造“惊群效应（Thundering Herd）”，可在脚本开头加随机延迟或改用 `systemd timer` 的 `RandomizedDelaySec=`。

## 2. 经典魔咒：“手动正常，放进 crontab 就失败”

遇到这种灵异现象，九成逃不出这三条环境差异：
1. **极简 `PATH`**：`crond` 绝不会加载 `~/.bashrc` 或 `/etc/profile`，默认 `PATH` 往往只有寒酸的 `/usr/bin:/bin`，装在 `/usr/local/bin`、`~/.nvm`、`~/.pyenv`、`/sbin` 下的命令统统报 `command not found`。
2. **工作目录固定为家目录 `$HOME`**：脚本里若写了 `./config.yaml` 等相对路径，进 `cron` 后立刻找不到文件。
3. **默认解释器是 `/bin/sh`**：Debian/Ubuntu 下指向精简的 `dash`，直接在 crontab 行里写 Bash 专属语法（`[[ ... ]]`、数组、`source`）会直接语法报错。

## 3. 生产防雪崩：用 `flock -n` 给任务加互斥锁

> ❌ **高危反模式：高频任务不加锁，任由慢任务并发叠加**
> 设为每分钟执行的同步脚本平时跑 10 秒，某天因下游抖动拖到 5 分钟——结果第 2、3、4、5 分钟 `crond` 照常拉起新实例，并发滚雪球堆到上百个，把连接池和宿主机内存彻底拖垮。

✅ **终极解药：内核级文件锁 `flock -n`**
- `-n`（`--nonblock`）：锁已被上一轮未完实例持有时，新触发的任务**立即静默退出，绝不排队堆积**。
- 哪怕进程被 `kill -9` 强杀或异常崩溃，内核会自动关闭 fd 并释放 `flock` 锁——彻底避免手工 `touch /tmp/task.lock` 留下僵尸锁文件导致后续任务永久罢工。

## 4. 生产级 `/etc/cron.d/order-backup` 黄金模板

显式声明 `SHELL` / `PATH`、套上 `flock -n` 防重入、全用绝对路径并将 `stdout`/`stderr` 完整落盘：

```cron
# /etc/cron.d/order-backup
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
MAILTO=""

# 每天凌晨 02:15 以 ops 身份执行，用 flock 防止重入，完整收集输出与报错日志
15 2 * * * ops /usr/bin/flock -n /var/lock/order-backup.lock /opt/scripts/backup_orders.sh >> /var/log/order-backup.log 2>&1
```

对应的防御性脚本 `/opt/scripts/backup_orders.sh`：

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /opt/scripts

echo "[$(date '+%F %T')] Backup started (PID=$$)"
# ... 实际备份逻辑 ...
echo "[$(date '+%F %T')] Backup finished successfully"
```

> 🧠 **核心直觉**：让定时任务在生产稳如磐石的四件套是：显式 `PATH` + 绝对路径 + `flock -n` 互斥锁 + `>> log 2>&1` 完整留痕。

<details class="micro-quiz">
<summary>🤔 现场微思考：把 <code>0 2 * * * tar -cf /backup/app-$(date +%F).tar /app</code> 写进用户 crontab，在终端单独跑后面的 <code>tar</code> 命令完全正常，为什么凌晨 2 点却始终报错失败？</summary>

罪魁祸首是 `date +%F` 里那个**未转义的百分号 `%`**。在 `crontab` 语法规范中，命令行里未加反斜杠的 `%` 会被 `crond` 翻译成换行符，且其后的所有字符会被当作标准输入喂给前半段命令——于是实际执行被腰斩成了不完整的 `tar -cf /backup/app-$(date +`，必然报错。写成 `$(date +\%F)` 或把命令封装进独立 `.sh` 脚本即可根治。

</details>
