> 📖 **阅读与对照模式**：本节继续以标准生产 Linux（带 `systemd`）为基准，详解服务生命周期控制、`daemon-reload` 与 `drop-in` 无侵入覆盖机制、生产级 `.service` 模板编写，以及线上常见排障套路。

## 1. 服务生命周期全量控制矩阵

务必分清**“当前运行态（Runtime）”**与**“开机自启态（Boot-time）”**两条独立时间线：

```bash
# 当前运行时控制（仅影响本次开机，不改开机自启链接）
sudo systemctl start nginx          # 启动服务
sudo systemctl stop nginx           # 停止服务（默认先发 SIGTERM，超时后发 SIGKILL）
sudo systemctl restart nginx        # 先 stop 再 start（会短暂中断连接）
sudo systemctl reload nginx         # 向主进程发送重载信号（ExecReload），实现配置热加载零中断
sudo systemctl reload-or-restart nginx  # 支持 reload 就热加载，否则安全降级为 restart

# 开机自启控制（本质是在 /etc/systemd/system/*.wants/ 下创建或删除软链接）
sudo systemctl enable nginx         # 设置开机自启（不会立即启动）
sudo systemctl enable --now nginx   # 运维最常用：同时设置开机自启并立即启动
sudo systemctl disable --now nginx  # 取消自启并立即停止

# 彻底封印高危/冲突服务（指向 /dev/null 的软链接，连其他服务依赖也无法拉起它）
sudo systemctl mask firewalld
sudo systemctl unmask firewalld
```

## 2. Unit 文件加载优先级与无侵入覆盖（Drop-in）

`systemd` 按以下优先级从高到低查找同名 Unit 文件：
1. **`/etc/systemd/system/`**（最高优先级：系统管理员自定义或覆盖配置，升级软件包绝不会被覆盖）
2. **`/run/systemd/system/`**（运行时动态生成，重启丢失）
3. **`/usr/lib/systemd/system/`**（或 Debian 系的 `/lib/systemd/system/`：软件包自带的默认模板）

> ❌ **高危反模式：直接编辑 `/usr/lib/systemd/system/nginx.service`**
> 一旦执行 `apt upgrade` 或 `yum update`，包管理器会无情覆盖 `/usr/lib/systemd/system/` 下的文件，导致你辛辛苦苦调大的 `LimitNOFILE=65535` 或自定义环境变量瞬间蒸发，引发线上业务雪崩！
>
> ✅ **最佳实践：使用 `systemctl edit` 创建 Drop-in 片段**
> 执行 `sudo systemctl edit nginx.service` 会自动在 `/etc/systemd/system/nginx.service.d/override.conf` 创建增量补丁，只需写入要覆盖的几行（修改 `ExecStart` 前需先写一行空的 `ExecStart=` 清空原列表），保存后自动触发重载。

## 3. 编写生产级自定义 `.service` 文件模板

将自研 Go / Java / Python 微服务托管给 `systemd` 时，推荐遵循以下最小权限与可观测性模板（保存至 `/etc/systemd/system/order-api.service`）：

```ini
[Unit]
Description=Order Payment API Service
After=network-online.target postgresql.service
Wants=network-online.target
# 5 分钟内连续崩溃超过 5 次则放弃重启，避免死循环打爆 CPU 与日志盘
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
# simple: 前台阻塞运行（推荐现代服务与容器化一致，切忌后台 daemonize）
# forking: 传统自行 fork 后台的守护进程，需配合 PIDFile=
Type=simple
User=appuser
Group=appuser
WorkingDirectory=/opt/order-api
EnvironmentFile=-/etc/order-api/env.conf
ExecStart=/opt/order-api/bin/order-api --config /etc/order-api/prod.yaml
# 优雅停止宽限期：先发 SIGTERM，等待 30 秒处理完在途请求再 SIGKILL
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

配置修改后的标准生效三连：

```bash
# 1. 静态校验 Unit 文件语法与路径（能提前揪出拼写错误和无效指令）
systemd-analyze verify /etc/systemd/system/order-api.service

# 2. 通知 PID 1 重新扫描磁盘上的 Unit 定义（否则新改动完全不生效！）
sudo systemctl daemon-reload

# 3. 启用开机自启并立即拉起，随后核对状态
sudo systemctl enable --now order-api.service
systemctl status order-api.service
```

## 4. 线上服务启动失败（`failed`）快速排障清单一览

当 `systemctl start` 报错 `Job for xxx.service failed` 时，按以下 4 步精准定位：

| 常见退出码/现象 | 典型根因 | 排障命令 |
| :--- | :--- | :--- |
| `status=203/EXEC` | `ExecStart` 路径写错、脚本缺少 `#!/bin/bash` shebang、无可执行权限 (`+x`)，或被 SELinux 拦截 | `ls -lZ <binary>`、`head -n 1 <script>` |
| `status=200/CHDIR` | `WorkingDirectory` 指定目录不存在或 `User=` 无权进入 | `sudo -u appuser ls -ld <dir>` |
| `status=217/USER` | Unit 中指定的 `User=` / `Group=` 在 `/etc/passwd` 中不存在 | `id appuser` |
| `Result: timeout` | `Type=forking` 但进程实际在前台运行未 fork（或反之），systemd 傻等 90 秒后超时杀掉进程 | 检查 `Type=` 与程序实际运行模式是否一致 |
| `Result: oom-kill` | 触发内核 OOM Killer 或超过 `MemoryMax` 上限 | `journalctl -u order-api -n 50` 与 `dmesg -T \| grep -i oom` |
