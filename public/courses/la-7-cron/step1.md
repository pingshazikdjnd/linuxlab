> 📖 **阅读与对照模式**：本关梳理生产 Linux 的 `crond` 调度架构、6 处任务分布地图与权限控制，日常排障或入侵巡查可直接照单核对。

凌晨三点备库告警没响，一周后真要恢复数据时才发现备份任务早就静默失效；或者一台被入侵的节点每次杀完挖矿进程，一分钟后就原地复活——想彻底掌控定时任务，第一步不是背时间表达式，而是摸清 `crond` 的唤醒机制和它藏在系统里的全部落盘点。

## 1. `crond` 底层唤醒与执行流

`crond`（Vixie Cron / Cronie）常驻后台，在每分钟的第 `00` 秒被内核时钟唤醒一次，跑完下面这条固定链路：

~~~text
  每分钟 :00 唤醒 crond ──▶ 检测任务文件 mtime/inotify（改完无需重启 crond）
         │
         ▼  命中当前 分/时/日/月/周
  fork() + setuid()/setgid() 切换为目标用户
         │
         ▼  注意：默认解释器是 /bin/sh，且只带极简 PATH，不加载 ~/.bashrc！
  /bin/sh -c "<command>" ──▶ 未重定向的 stdout/stderr 尝试走本地邮件投递或丢弃
~~~

这条执行链藏着两个极易踩中的真相：第一，执行外壳默认是精简的 **`/bin/sh`** 而非交互式 `bash`；第二，如果不显式重定向输出，报错信息可能直接被静默吞掉或把 `/var/spool/mail/` 塞爆。

## 2. 系统级 vs 用户级：全机 6 处任务藏身地图

排查“半夜是谁拉起了高负载任务”或清除挖矿木马持久化时，必须逐一核查这 **6 个位置**：

| 位置 | 层级 | 格式差异 | 管理方式与常见用途 |
| :--- | :--- | :--- | :--- |
| `/var/spool/cron/crontabs/<user>`（Debian/Ubuntu）；`/var/spool/cron/<user>`（RHEL/Rocky） | 用户级 | 5 段定时 + 命令（**无用户名列**） | 必须通过 `crontab -e` 编辑，勿手工改 spool 文件 |
| `/etc/crontab` | 系统级 | 5 段定时 + **用户名列** + 命令 | 系统全局总表，自带 `SHELL` 与 `PATH` 声明 |
| `/etc/cron.d/*` | 系统级 | 同 `/etc/crontab`（**含用户名列**） | **企业自动化部署首选**（Ansible/软件包独立落盘互不覆盖） |
| `/etc/cron.{hourly,daily,weekly,monthly}/` | 系统级 | 直接放可执行脚本（`+x`，**文件名禁带 `.sh` 等点号**，受 `run-parts` 约束） | `logrotate`、系统巡检、每日归档 |
| `anacron` (`/etc/anacrontab`) | 补跑引擎 | 按天/周周期，不苛求整点开机 | 针对非 7×24 运行主机补跑错过的周期任务 |
| `systemd timers` (`systemctl list-timers`) | 现代替代 | `.timer` + `.service` 单元 | 支持秒级精度、随机打散与 `journald` 统一日志 |

## 3. 日常高频管理与日志核查命令

```bash
# 查看当前用户的全部定时任务
crontab -l

# 安全编辑当前用户定时任务（保存退出时自动做语法校验）
crontab -e

# root 管理员查看或编辑指定业务账号（如 deploy）的定时任务
sudo crontab -u deploy -l
sudo crontab -u deploy -e

# 从 Git 版本控制的清单文件导入，避免手工盲改
crontab /opt/ops/crontab.prod

# 核查 cron 调度日志（确认任务究竟有没有触发）
sudo tail -n 50 /var/log/cron                      # RHEL / Rocky / CentOS
sudo grep CRON /var/log/syslog | tail -n 50        # Ubuntu / Debian
journalctl -u cron -u crond --since "2 hours ago"  # systemd 发行版通用
```

> ❌ **血泪反模式：手滑把 `crontab -e` 敲成 `crontab -r`！**
> 标准键盘上 **`e`**（编辑）与 **`r`**（**无确认直接清空整张任务表**）紧挨在一起，无数老手都曾一记回车蒸发掉几年积累的几十条定时任务！
> **防御规范**：
> 1. 在 `~/.bashrc` 配置 `alias crontab='crontab -i'`，强制删除前弹出确认提示。
> 2. 绝不把 `crontab -e` 当作唯一配置源——把团队任务全部进 Git，经 `/etc/cron.d/<project>` 发布部署，误删也能 1 秒重建。

## 4. 权限白名单加固：`/etc/cron.allow` 与 `/etc/cron.deny`

为防止低权服务账号（如 `www-data`）被攻破后种下持久化木马，应严格收敛定时任务使用权：
- 若 `/etc/cron.allow` 存在：仅名单内用户（与 `root`）允许使用 `crontab`，`/etc/cron.deny` 自动失效。
- 若仅存在 `/etc/cron.deny`：除黑名单外其余账号皆可使用。
- 生产加固基线建议创建 `/etc/cron.allow`，仅写入 `root` 与指定运维账号。

> 🧠 **核心直觉**：`crond` 每分钟切用户跑非交互 `/bin/sh`，管任务首选 Git 托管 `/etc/cron.d/`，查异常必须扫全 6 处落盘点与 `cron.allow` 权限边界。
