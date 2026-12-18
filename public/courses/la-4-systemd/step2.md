一次例行 `apt upgrade` 后，线上 Nginx 并发刚过 1024 就狂报 `Too many open files`——追查发现有人曾直接改过 `/usr/lib/systemd/system/nginx.service`，被软件包升级一把覆盖；另一台机器上自研服务配了无节制的 `Restart=always`，数据库一抖动便陷入每秒数次的重启风暴，把 CPU 和日志盘双双打爆。把服务交给 `systemd` 托管，必须同时掌握**无侵入覆盖**与**受控自愈**。

## 1. 服务生命周期全量控制矩阵

务必分清**当前运行态**（Runtime）与**开机自启态**（Boot-time）两条独立时间线：

```bash
# 当前运行时控制（仅影响本次开机，不改开机自启链接）
sudo systemctl start nginx              # 启动服务
sudo systemctl stop nginx               # 停止服务（先发 SIGTERM，超时后发 SIGKILL）
sudo systemctl restart nginx            # 先 stop 再 start（会短暂中断连接）
sudo systemctl reload nginx             # 执行 ExecReload 热加载配置，连接零中断
sudo systemctl reload-or-restart nginx  # 支持 reload 就热加载，否则降级 restart

# 开机自启控制（本质在 /etc/systemd/system/*.wants/ 下增删软链接）
sudo systemctl enable nginx             # 仅设开机自启，不立即启动
sudo systemctl enable --now nginx       # 运维首选：设自启并立即启动
sudo systemctl disable --now nginx      # 取消自启并立即停止

# 彻底封印冲突或高危服务（指向 /dev/null，连其他单元依赖也无法拉起）
sudo systemctl mask firewalld
sudo systemctl unmask firewalld
```

## 2. Unit 加载优先级与 Drop-in 无侵入覆盖

`systemd` 按优先级从高到低加载同名 Unit：
1. **`/etc/systemd/system/`**（最高优：管理员自定义与 Drop-in 覆盖，包升级绝不覆盖）
2. **`/run/systemd/system/`**（运行时动态生成，重启失效）
3. **`/usr/lib/systemd/system/`**（或 Debian 系 `/lib/systemd/system/`：软件包自带模板）

> ❌ **高危反模式：直接编辑 `/usr/lib/systemd/system/nginx.service`**
> 只要执行 `apt upgrade` 或 `dnf update`，包管理器会毫不留情覆盖软件包目录，你辛苦调大的 `LimitNOFILE=65535` 与自定义参数瞬间蒸发。
>
> ✅ **正确姿势：用 `systemctl edit` 生成 Drop-in 增量补丁**
> 执行 `sudo systemctl edit nginx.service` 会在 `/etc/systemd/system/nginx.service.d/override.conf` 写入增量片段，保存后自动重载，升级软件永不丢失。

## 3. 生产级自定义 `.service` 模板

托管自研 Go / Java / Python 微服务时，推荐以最小权限、受控自愈与资源护栏为基线（写入 `/etc/systemd/system/order-api.service`）：

```ini
[Unit]
Description=Order Payment API Service
After=network-online.target postgresql.service
Wants=network-online.target
# 5 分钟内连续崩溃 5 次则熔断，杜绝死循环重启风暴打爆 CPU 与日志盘
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
# simple: 前台阻塞运行（现代服务首选，切忌自行 daemonize）
# forking: 传统自行 fork 后台的守护进程，需配 PIDFile=
Type=simple
User=appuser
Group=appuser
WorkingDirectory=/opt/order-api
EnvironmentFile=-/etc/order-api/env.conf
ExecStart=/opt/order-api/bin/order-api --config /etc/order-api/prod.yaml
# 优雅停机宽限：先发 SIGTERM，给足 30 秒处理在途请求，超时再 SIGKILL
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=3s

# 资源与安全加固（生产必备）
LimitNOFILE=65535
MemoryMax=2G
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/log/order-api /var/lib/order-api

[Install]
WantedBy=multi-user.target
```

变更 Unit 后的标准生效三连（手工编辑后切忌漏掉 `daemon-reload`）：

```bash
# 1. 静态语法与路径检查（提前揪出拼写错误与失效指令）
systemd-analyze verify /etc/systemd/system/order-api.service

# 2. 通知 PID 1 重新扫描磁盘 Unit 定义（否则修改不会生效）
sudo systemctl daemon-reload

# 3. 设为自启并立即拉起，随即核验状态
sudo systemctl enable --now order-api.service
systemctl status order-api.service
```

> ⚠️ **生产避坑：慎用无熔断的 `Restart=always`**
> 配置文件写错或依赖库缺失时，`Restart=always` 会忽略退出语义疯狂重启。推荐改用 `Restart=on-failure` 并配合 `RestartSec=3s`、`StartLimitIntervalSec` 与 `StartLimitBurst` 给自愈装上保险丝。

## 4. 服务启动失败（`failed`）快速排障清单

| 常见退出码/现象 | 典型根因 | 排障命令 |
| :--- | :--- | :--- |
| `status=203/EXEC` | `ExecStart` 路径错、脚本缺 shebang、无 `+x` 权限或被 SELinux 拦截 | `ls -lZ <binary>`、`head -n 1 <script>` |
| `status=200/CHDIR` | `WorkingDirectory` 目录不存在或 `User=` 无权进入 | `sudo -u appuser ls -ld <dir>` |
| `status=217/USER` | 指定的 `User=` / `Group=` 在 `/etc/passwd` 中不存在 | `id appuser` |
| `Result: timeout` | `Type=forking` 但进程实际在前台未 fork（或反之），systemd 等满 90 秒超时强杀 | 核对 `Type=` 与程序实际运行方式 |
| `Result: oom-kill` | 触发内核 OOM Killer 或撞上 `MemoryMax` 上限 | `journalctl -u order-api -n 50` 与 `dmesg -T \| grep -i oom` |

> 🧠 **核心直觉**：改系统自带服务用 `systemctl edit` 写 Drop-in，写自研服务配齐 `Type=simple`、熔断重启与最小权限沙箱，改完先 `verify` 再 `daemon-reload`。

<details class="micro-quiz">
<summary>🤔 现场微思考：用 <code>systemctl edit foo.service</code> 在 Drop-in 里直接写了一行新的 <code>ExecStart=/opt/new-foo</code>，为什么 <code>daemon-reload</code> 后启动却报语法错误？</summary>

因为 `ExecStart=` 在 `systemd` 中属于**累加型列表指令**，Drop-in 里直接再写一行不会覆盖原值，而是把新命令追加到原 `ExecStart` 后面，而 `Type=simple` 服务只允许存在一条 `ExecStart`。正确写法是在新命令前先放一行空的 `ExecStart=` 清空继承列表，再写新的 `ExecStart=/opt/new-foo`。

</details>
