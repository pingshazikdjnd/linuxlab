> 📖 **阅读与对照模式**：当前离线实验机使用极简 Buildroot + BusyBox `init` 引导，内核未启用 cgroups 且未安装 `systemd` 套件。本关专注剖析现代主流发行版（RHEL / Rocky / Ubuntu / Debian）的 `systemd` 核心架构、Unit 依赖图谱与标准运维命令对照；如需动手演练，可在本地 WSL2（启用 systemd）或云主机上同步操作。

自 RHEL 7 与 Ubuntu 16.04 以来，**`systemd`** 已全面取代传统的串行 Shell 脚本式 SysVinit，成为绝大多数生产 Linux 的 **PID 1** 初始化系统与服务管理框架。理解 `systemd` 的关键在于跳出“它只是启动脚本集合”的旧观念——它本质上是**基于内核 cgroups 的声明式状态机与并发编排引擎**。

## 1. 为何 `systemd` 彻底淘汰了 SysVinit？

| 维度 | 传统 SysVinit (`/etc/init.d/*`) | 现代 `systemd` (PID 1) |
| :--- | :--- | :--- |
| **启动方式** | 串行执行 Shell 脚本，开机慢 | 基于依赖图谱与 **Socket Activation（套接字按需激活）** 高度并发启动 |
| **进程追踪** | 依赖脆弱的 `/var/run/*.pid` 文件，子进程双重 `fork` 后极易脱离监管 | 利用 Linux 内核 **cgroups（控制组）** 将服务及其全部派生子进程装进独立层级，零漏网之鱼 |
| **故障自愈** | 进程崩溃后无人接管，需外挂 `supervisord` / `monit` | 原生支持 `Restart=on-failure`、`WatchdogSec` 心跳探测与启动限流 |
| **资源隔离** | 几乎无内置能力 | 直接在 Unit 文件声明 `MemoryMax`、`CPUQuota`、`ProtectSystem=strict` 等沙箱限制 |

## 2. 一切皆 Unit：核心单元类型全景

在 `systemd` 眼中，操作系统管理的所有对象都被统一抽象为 **Unit（单元）**，以后缀区分职责：

| Unit 类型 | 典型示例 | 核心职责 |
| :--- | :--- | :--- |
| `.service` | `nginx.service`、`sshd.service` | 后台守护进程或一次性执行任务（最常见，命令中可省略 `.service`） |
| `.socket` | `docker.socket`、`sshd.socket` | 预先监听端口/UNIX 套接字，有连接进来时按需拉起对应 `.service` |
| `.target` | `multi-user.target`、`graphical.target` | 逻辑同步里程碑（类似旧时代的 Runlevel 运行级别，用于成组组织依赖） |
| `.timer` | `logrotate.timer` | 替代 `cron` 的高精度定时器（支持单调时钟、随机抖动、失败记入 journald） |
| `.mount` | `var-lib-docker.mount` | 对应 `/etc/fstab` 生成的文件系统挂载点管理 |
| `.slice` | `system.slice`、`user.slice` | 映射到内核 cgroup 资源配额层级树 |

## 3. 解码 `systemctl status` 的每一行关键信息

排查任何生产服务异常的第一条命令，永远是 `systemctl status <unit>`：

```bash
systemctl status nginx.service
```

典型生产输出与深度解码：

```text
● nginx.service - A high performance web server and a reverse proxy server
     Loaded: loaded (/lib/systemd/system/nginx.service; enabled; preset: enabled)
     Active: active (running) since Thu 2026-12-17 08:12:04 CST; 3h 22min ago
       Docs: man:nginx(8)
   Main PID: 1042 (nginx)
      Tasks: 5 (limit: 4915)
     Memory: 14.8M
        CPU: 1.420s
     CGroup: /system.slice/nginx.service
             ├─1042 "nginx: master process /usr/sbin/nginx -g daemon on; master_process on;"
             ├─1043 "nginx: worker process"
             └─1044 "nginx: worker process"

Dec 17 08:12:04 prod-web-01 systemd[1]: Starting A high performance web server...
Dec 17 08:12:04 prod-web-01 systemd[1]: Started A high performance web server.
```

重点盯紧四个维度：
1. **`Loaded`（配置装载态）**：显示 Unit 文件路径及开机自启状态（`enabled` / `disabled` / `masked`）。若看到 **`static`**，说明该 Unit 无 `[Install]` 段，只能被其他 Unit 依赖拉起，不能单独 `enable`。
2. **`Active`（运行时状态）**：区分外层大态与括号子态——例如 `active (running)`（常驻存活）、`active (exited)`（`Type=oneshot` 一次性脚本执行成功）、`activating (auto-restart)`（正陷入崩溃重启循环！）、`failed (Result: exit-code)`。
3. **`CGroup` 进程树**：清晰呈现该服务掌控的 Master + 所有 Worker 进程；执行 `systemctl stop` 时，systemd 会向整个 CGroup 里的所有进程发信号，彻底杜绝僵尸残余。
4. **尾部摘要日志**：自动截取自 `journald` 的最近 10 行记录，往往直接暴露退出码或配置语法错误。

## 4. 探查全局状态与依赖图谱

```bash
# 一眼揪出当前整台主机所有崩溃/失败的单元（巡检与开机排障首选）
systemctl --failed

# 列出所有运行中的 service 单元
systemctl list-units --type=service --state=running

# 可视化查看某服务的完整依赖树（理解为何它总在网络就绪前启动失败）
systemctl list-dependencies nginx.service

# 反向查询：哪些单元依赖了 network-online.target？
systemctl list-dependencies --reverse network-online.target

# 诊断开机启动慢：列出耗时最长的服务排行（找出拖慢重启的罪魁祸首）
systemd-analyze blame | head -n 10
systemd-analyze critical-chain
```

### 理解最容易踩坑的依赖指令：`Requires` / `Wants` vs `After` / `Before`

> ⚠️ **关键架构原则：依赖关系与启动顺序完全正交！**
> 在 `systemd` 中：
> - **`Wants=` / `Requires=`** 只决定**“要不要一起拉起”**（`Wants` 为弱依赖，对方失败不影响自己；`Requires` 为强依赖，对方失败自己也终止），**不保证先后顺序**！
> - **`After=` / `Before=`** 只决定**“谁先谁后启动”**，但不触发拉起对方。
> - 因此，如果业务服务必须等数据库先就绪再启动，Unit 中必须**同时声明** `After=postgresql.service` 和 `Wants=postgresql.service`（或 `Requires=`）。只写 `Requires=` 而不写 `After=`，两个服务仍会并发启动导致连接被拒！
