> 📖 **阅读与对照模式**：当前精简镜像未运行 `crond` 后台守护进程且缺少 `/var/spool/cron` 目录（直接执行 `crontab -l` 会报目录不存在）。本关系统梳理生产 Linux 的 `crond` 调度架构、系统级与用户级任务分布、权限控制与审计排障方法。

在 Linux 服务器上，数据库凌晨冷备、日志按天切分归档、SSL 证书自动续期、磁盘水位巡检，背后几乎都站着一位任劳任怨的幕后老兵——**`crond`**（Vixie Cron / Cronie 守护进程）。

## 1. `crond` 底层工作原理：每分钟唤醒一次

`crond` 启动后常驻后台，在每分钟的第 `00` 秒被内核时钟唤醒一次，执行以下动作：
1. 检查系统级与用户级计划任务文件（按文件 `mtime` 或 `inotify` 感知变更，**修改后无需重启 `crond`**）。
2. 将当前系统时间（分钟、小时、日、月、星期）与内存中的任务表逐条比对。
3. 命中后，通过 `fork()` + `setuid()`/`setgid()` 切换到目标用户身份，拉起 `/bin/sh -c "<command>"`（注意：默认是 **`/bin/sh`**，不是交互式 `bash`！）执行任务。
4. 若命令产生未重定向的 `stdout` / `stderr`，传统 `crond` 会试图通过本地 MTA（`sendmail`/`postfix`）把输出发邮件给任务所属用户；若未装邮件服务且日志未重定向，这些报错往往直接丢弃或塞爆 `/var/spool/mail/`。

## 2. 用户级 vs 系统级定时任务的分布地图

排查“半夜三点是谁跑了高负载脚本把 CPU 打满”或清理挖矿木马持久化驻留时，必须巡查**全部 6 个藏身之处**：

| 位置 | 层级 | 格式差异 | 管理方式与常见用途 |
| :--- | :--- | :--- | :--- |
| `/var/spool/cron/crontabs/<user>`（Debian/Ubuntu）；`/var/spool/cron/<user>`（RHEL/CentOS） | 用户级 | 5 个时间段 + 命令（**无用户名列**） | 必须用 `crontab -e` 编辑，勿直接 `vi` 改 spool 文件 |
| `/etc/crontab` | 系统级 | 5 个时间段 + **用户名列** + 命令 | 系统全局配置，自带 `SHELL`、`PATH` 定义 |
| `/etc/cron.d/*` | 系统级 | 同 `/etc/crontab`（**有用户名列**） | **企业自动化部署推荐位置**（RPM/DEB 包、Ansible 独立落盘互不覆盖） |
| `/etc/cron.{hourly,daily,weekly,monthly}/` | 系统级 | 直接放可执行脚本（权限 `+x`，**文件名不能带 `.sh` 点号**，受 `run-parts` 限制！） | `logrotate`、系统更新、每日清理 |
| `anacron` (`/etc/anacrontab`) | 补跑引擎 | 按天/周周期，不要求开机整点 | 针对非 7×24 开机的笔记本/测试机补跑错过的任务 |
| `systemd timers` (`systemctl list-timers`) | 现代替代 | `.timer` + `.service` 单元 | 支持秒级精度、随机打散（`RandomizedDelaySec`）、统一进 `journald` |

## 3. `crontab` 日常高频管理命令

```bash
# 查看当前用户的全部定时任务
crontab -l

# 使用默认编辑器安全编辑当前用户定时任务（保存退出时自动做语法校验！）
crontab -e

# root 管理员查看或编辑指定业务账号（如 deploy）的定时任务
sudo crontab -u deploy -l
sudo crontab -u deploy -e

# 从受版本控制（Git）管理的清单文件导入，代替手工编辑
crontab /opt/ops/crontab.prod

# 查看 cron 执行日志（排查任务到底有没有被触发）
# RHEL / Rocky / CentOS:
sudo tail -n 50 /var/log/cron
# Ubuntu / Debian:
sudo grep CRON /var/log/syslog | tail -n 50
# systemd 发行版通用:
journalctl -u cron -u crond --since "2 hours ago"
```

> ❌ **血泪教训：绝对警惕 `crontab -r` 误触！**
> 在标准 QWERTY 键盘上，字母 **`e`**（edit 编辑）与 **`r`**（remove **无任何确认直接清空整张定时任务表**！）紧挨在一起！无数资深运维都曾手滑敲成 `crontab -r` 瞬间蒸发几年积累的数十条计划任务。
> **防御最佳实践**：
> 1. 用 `crontab -i -r` 才会弹出删除确认提示，可在 `~/.bashrc` 中设置 `alias crontab='crontab -i'`。
> 2. 永远不要把 `crontab -e` 当作唯一配置源——把团队任务统一放入 Git 仓库，通过 `/etc/cron.d/<project>` 发布部署，删了也能 1 秒还原。

## 4. 访问权限控制：`/etc/cron.allow` 与 `/etc/cron.deny`

为防止普通账号或被入侵的低权服务账号（如 `www-data`）私自种下定时木马，系统通过黑白名单控制谁能使用 `crontab`：
- 若 `/etc/cron.allow` 存在：仅名单内的用户（和 `root`）允许使用 `crontab`，`/etc/cron.deny` 被忽略。
- 若 `/etc/cron.allow` 不存在而 `/etc/cron.deny` 存在：除黑名单外的所有用户皆可使用。
- 生产加固基线通常创建 `/etc/cron.allow`，仅写入 `root` 和必要的运维发布账号。
