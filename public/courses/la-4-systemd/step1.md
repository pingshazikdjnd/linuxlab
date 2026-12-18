> 📖 **阅读与对照模式**：本关聚焦生产 Linux 的 `systemd` PID 1 架构、Unit 状态解码与依赖编排原则，建议在本地 WSL2 或测试机同步对照。

服务 Unit 里明明写着 `Requires=postgresql.service`，每次主机重启业务却依旧报 `Connection refused` 崩溃；更棘手的是，有人一不小心写出循环依赖，整台服务器开机卡死 90 秒才被迫跳过。踩进这类坑，往往是因为把 `systemd` 还当成串行启动脚本，没看透它**基于内核 cgroups 的声明式状态机与并发编排引擎**本质。

## 1. 为何 `systemd` 彻底淘汰了 SysVinit？

| 维度 | 传统 SysVinit (`/etc/init.d/*`) | 现代 `systemd` (PID 1) |
| :--- | :--- | :--- |
| **启动方式** | 串行执行 Shell 脚本，开机缓慢 | 基于依赖图谱与 **Socket Activation（套接字按需激活）** 高度并发拉起 |
| **进程追踪** | 依赖脆弱的 `/var/run/*.pid` 文件，子进程双重 `fork` 后极易脱管 | 借助内核 **cgroups** 把服务及全部派生子进程装进独立分组，零漏网之鱼 |
| **故障自愈** | 崩溃后无人接管，需额外挂 `supervisord` / `monit` | 原生支持 `Restart=on-failure`、`WatchdogSec` 心跳探测与重启限流 |
| **资源隔离** | 几乎无内置能力 | Unit 内直接声明 `MemoryMax`、`CPUQuota`、`ProtectSystem=strict` 沙箱 |

## 2. 一切皆 Unit：核心单元类型全景

`systemd` 将系统管理的全部资源统一抽象为 **Unit（单元）**，以后缀区分职责：

| Unit 类型 | 典型示例 | 核心职责 |
| :--- | :--- | :--- |
| `.service` | `nginx.service`、`sshd.service` | 常驻守护进程或一次性任务（最常用，命令中可省 `.service`） |
| `.socket` | `docker.socket`、`sshd.socket` | 预先监听端口/UNIX 套接字，有请求进来时按需拉起对应 `.service` |
| `.target` | `multi-user.target`、`graphical.target` | 逻辑同步里程碑（取代旧 Runlevel，用于成组编排依赖） |
| `.timer` | `logrotate.timer` | 替代 `cron` 的高精度定时器（支持随机打散、失败入 `journald`） |
| `.mount` | `var-lib-docker.mount` | 对应 `/etc/fstab` 生成的挂载点单元 |
| `.slice` | `system.slice`、`user.slice` | 映射到内核 cgroup 资源配额树 |

## 3. 解码 `systemctl status` 的关键信息

排查生产服务异常的第一条命令，永远是 `systemctl status <unit>`：

```bash
systemctl status nginx.service
```

典型生产输出：

~~~text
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
~~~

重点盯紧四个维度：
1. **`Loaded`（配置装载态）**：给出 Unit 路径及自启状态（`enabled` / `disabled` / `masked`）。看到 **`static`** 说明该 Unit 无 `[Install]` 段，只能被其他单元依赖拉起，无法单独 `enable`。
2. **`Active`（运行时状态）**：同时看主态与括号子态——`active (running)`（常驻存活）、`active (exited)`（`Type=oneshot` 执行完正常退出）、`activating (auto-restart)`（正在崩溃重启循环！）、`failed (Result: exit-code)`。
3. **`CGroup` 进程树**：清晰列出 Master 与全部 Worker；执行 `systemctl stop` 时，systemd 会向整个 CGroup 统一发信号，杜绝孤儿残留。
4. **尾部摘要日志**：自动摘录自 `journald` 的最近 10 行，通常直接点明退出码或配置报错行号。

## 4. 探查全局状态、依赖图谱与开机耗时

```bash
# 揪出整台主机所有失败的单元（巡检与开机排障首选）
systemctl --failed

# 列出所有运行中的 service 单元
systemctl list-units --type=service --state=running

# 可视化查看某服务的完整依赖树
systemctl list-dependencies nginx.service

# 反向查询：谁依赖了 network-online.target？
systemctl list-dependencies --reverse network-online.target

# 诊断重启缓慢：按耗时降序揪出拖后腿的单元与关键路径
systemd-analyze blame | head -n 10
systemd-analyze critical-chain
```

### 避坑核心：`Requires`/`Wants` 与 `After`/`Before` 完全正交

~~~text
  依赖关系 (拉不拉起对方)                  启动顺序 (谁先谁后启动)
  ┌─────────────────────────┐             ┌─────────────────────────┐
  │ Wants=db     (弱依赖)    │   相互独立   │ After=db   (等对方就绪) │
  │ Requires=db  (强依赖)    │  ◀════════▶ │ Before=app (排在对方前) │
  └─────────────────────────┘             └─────────────────────────┘
  只写 Requires=db 不写 After=db ──▶ 两个服务依然并发启动，业务瞬间连库被拒！
~~~

> ❌ **高频反模式：只写 `Requires=` 却漏写 `After=`，或滥用 `network.target`**
> 1. `Requires=` 只管“拉起联动”不管先后顺序：业务服务若要等数据库就绪再启，必须**同时声明** `After=postgresql.service` 与 `Wants=postgresql.service`（或 `Requires=`）。
> 2. `network.target` 只表示网络栈已初始化、**不保证网卡已经拿到 IP**；需要确保网卡与路由可用时，应依赖 `network-online.target`（同时写 `After=` 与 `Wants=`）。

> 🧠 **核心直觉**：`systemd` 用 cgroups 管死整棵服务进程树，且把“依赖谁（Wants/Requires）”与“等谁先启（After/Before）”彻底解耦，缺一不可。
