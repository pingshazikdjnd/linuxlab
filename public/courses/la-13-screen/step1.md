> 📖 **阅读与对照模式**：当前精简离线镜像未安装 `tmux` 与 GNU `screen`。本关从 Linux 控制终端与 `SIGHUP` 断线杀进程内核原理讲起，系统对比 `nohup`、`screen` 与现代生产首选 `tmux` 的客户端-服务端持久化架构及高频快捷键对照。

正在通过 SSH 升级线上数据库 Schema 或跑一个耗时 3 小时的全量数据迁移，突然公司 Wi-Fi 断了一下或者笔记本合盖休眠——重新连上服务器一看，任务居然半途暴毙、数据库还卡在半中间！这种运维噩梦的元凶，正是 Linux 继承自电传打字机时代的 **`SIGHUP`（Signal Hang Up，电话线挂断）** 机制。

## 1. 底层原理解密：SSH 断开时内核到底做了什么？

```text
  [普通 SSH 会话]
  sshd (Session Leader) ── PTY (/dev/pts/0) ──▶ bash ──▶ python migrate.py
        │
        └─ 网络断开 → sshd 关闭 PTY 主端 → 内核向控制终端关联的前台/后台进程组群发 SIGHUP
           → python migrate.py 收到 SIGHUP，默认动作 = 立即终止！

  [tmux / screen 持久化会话架构]
  sshd ──▶ tmux client (轻量前端视图)
               │  (UNIX Domain Socket: /tmp/tmux-1000/default)
               ▼
  PID 1 ──▶ tmux server (常驻后台守护进程，独立 setsid() 新会话)
               ├── Window 0 ── PTY (/dev/pts/3) ──▶ bash ──▶ python migrate.py
               └── Window 1 ── PTY (/dev/pts/4) ──▶ bash ──▶ tail -f app.log
```

**架构精髓**：
- **`tmux` / `screen` 是典型的客户端-服务端（C/S）终端多路复用器**。
- 真正持有伪终端（PTY）并托管业务进程的，是已经通过 `setsid()` 彻底脱离你当前 SSH 登录会话的 **`tmux server` 后台进程**。
- 当你的 SSH 断开时，死掉的只是薄薄一层 `tmux client` 前端；`tmux server` 与里面所有的 Shell、分屏窗格、正在跑的迁移脚本甚至滚屏输出历史**毫发无损、继续运行**！等你换一台电脑重新 SSH 进来，执行 `tmux attach` 就能无缝接回刚才的画面继续操作。

## 2. 选型决策：`nohup` vs `screen` vs `tmux` vs `systemd`

| 工具 | 断线保活 | 事后重新交互/看进度 | 多窗口/分屏 | 生产推荐场景 |
| :--- | :---: | :---: | :---: | :--- |
| `cmd &` | ❌ 断网即死 | — | ❌ | 仅限当前会话内几秒~几分钟的临时后台任务 |
| `nohup cmd > log 2>&1 &` | ✅ 忽略 `SIGHUP` | ❌ 只能 `tail -f log` | ❌ | 一次性无人值守短周期脚本 |
| **`tmux`**（现代首选） | ✅ 完美持久化 | ✅ 随时 `attach` 接管 | ✅ 极强分屏与脚本化 | **高危变更、数据迁移、交互式排障、多机并行观察** |
| `screen`（老牌兼容） | ✅ 完美持久化 | ✅ 随时 `-r` 接管 | ⚠️ 较弱 | 老旧嵌入式设备、串口调试（`screen /dev/ttyUSB0 115200`） |
| `systemd` service | ✅ 随机器重启自愈 | 日志进 `journalctl` | — | **7×24 长期线上业务进程（切忌用 tmux 跑正式生产微服务！）** |

## 3. 现代首选：`tmux` 核心全生命周期命令流

```bash
# 1. 创建一个带语义名称的会话（永远给会话起名，别留一堆无意义的 0、1、2！）
tmux new -s db-migrate

# 2. 在会话内启动耗时任务后，按快捷键 Ctrl+b 松手再按 d（Detach 安全脱离）
#    模拟终端输出：[detached (from session db-migrate)]

# 3. 断网重连或换电脑后，列出服务器上当前存活的全部会话
tmux ls
# 模拟输出：db-migrate: 2 windows (created Thu Dec 17 09:30:12 2026)

# 4. 毫秒级接回原会话现场（-t 指定目标会话名）
tmux attach -t db-migrate

# 5. 强行抢占已在另一台电脑打开的会话（-d 自动踢掉旧客户端防止屏幕尺寸被压扁）
tmux attach -d -t db-migrate

# 6. 任务彻底完成后销毁指定会话
tmux kill-session -t db-migrate
```

## 4. `tmux` vs `screen` 高频快捷键权威对照

`tmux` 默认前缀键（Prefix）是 **`Ctrl+b`**（先同时按 `Ctrl+b`，**松开双手**，再按功能键）；`screen` 默认前缀键是 **`Ctrl+a`**。

| 操作意图 | `tmux`（前缀 `Ctrl+b`） | `screen`（前缀 `Ctrl+a`） |
| :--- | :--- | :--- |
| **新建命名会话** | `tmux new -s <name>` | `screen -S <name>` |
| **列出所有会话** | `tmux ls` | `screen -ls` |
| **安全脱离（任务继续跑）** | `Ctrl+b` 然后 `d` | `Ctrl+a` 然后 `d` |
| **重新接回会话** | `tmux attach -t <name>` | `screen -r <name>`（强制抢占 `-d -r`） |
| **新建标签窗口 / 切换窗口** | `Ctrl+b c` / `Ctrl+b n` 或 `0..9` | `Ctrl+a c` / `Ctrl+a n` 或 `0..9` |
| **左右分屏 / 上下分屏** | `Ctrl+b %` / `Ctrl+b "` | `Ctrl+a \|` / `Ctrl+a S` |
| **在分屏窗格间切换焦点** | `Ctrl+b` + 方向键 | `Ctrl+a Tab` |
| **进入滚屏历史 / 复制模式** | `Ctrl+b [`（方向键/PageUp 翻页，`q` 退出） | `Ctrl+a [`（`Esc` 退出） |
| **将当前窗格临时全屏放大/还原** | `Ctrl+b z`（排障看长日志神技！） | 无原生对应 |

> ⚠️ **高频操作避坑指南**
> 1. **切勿在 `tmux` 里按 `Ctrl+d` 或敲 `exit` 以为是在“退出挂后台”！** `exit` 会关闭窗口内的 Shell 进而**直接杀掉整个窗口和任务**！真正把会话留到后台运行必须按 **Detach（`Ctrl+b` → `d`）**。
> 2. **不要用 `tmux` 长期托管正式生产 Web/DB 服务**：`tmux` 进程挂了不会自动拉起，服务器重启后整个会话树也会清空。长期服务必须交给 `systemd` 或容器编排平台管理；`tmux` 只服务于**人肉介入的运维操作与长周期一次性作业**。
> 3. **翻页看历史输出卡住？** 在 `tmux` 中默认鼠标滚轮或终端滚动条无法直接翻历史，必须按 `Ctrl+b [` 进入 Copy Mode 翻页（或在 `~/.tmux.conf` 中加上 `set -g mouse on` 开启鼠标滚轮与点击切分屏）。
