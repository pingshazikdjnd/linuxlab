> 📖 **阅读与对照模式**：本关从控制终端与 `SIGHUP` 断线杀进程内核机理讲起，系统对比 `nohup`、`screen` 与 `tmux` 持久化架构及高频快捷键。

正在通过 SSH 执行一个耗时 3 小时的线上数据库 Schema 变更，公司 Wi-Fi 突然闪断 10 秒——重新连回主机一看，迁移进程早已半途暴毙，表结构卡在半截进退两难！毁掉这次变更的元凶，正是 Linux 从早期电传打字机时代沿用至今的 **`SIGHUP`（Signal Hang Up，线路挂断信号）** 机制。

## 1. 底层原理解密：SSH 断开瞬间内核做了什么？

~~~text
  [普通 SSH 会话：断网即团灭]
  sshd (Session Leader) ── PTY (/dev/pts/0) ──▶ bash ──▶ python migrate.py
        │
        └─ 网络断开 → sshd 关闭 PTY 主端 → 内核向关联进程组群发 SIGHUP
           → python migrate.py 收到 SIGHUP，默认动作 = 立即终止！

  [tmux / screen 持久化架构：C/S 解耦，断网零影响]
  sshd ──▶ tmux client (轻量前端视图，断网只死它)
               │  (UNIX Domain Socket: /tmp/tmux-1000/default)
               ▼
  PID 1 ──▶ tmux server (经 setsid() 脱离登录会话的常驻后台守护进程)
               ├── Window 0 ── PTY (/dev/pts/3) ──▶ bash ──▶ python migrate.py
               └── Window 1 ── PTY (/dev/pts/4) ──▶ bash ──▶ tail -f app.log
~~~

**架构精髓**：
- **`tmux` / `screen` 是典型的客户端-服务端（C/S）终端多路复用器**。
- 真正持有伪终端（PTY）并看管业务进程的，是已通过 `setsid()` 彻底脱离当前 SSH 会话的 **`tmux server`**。
- SSH 闪断或合盖休眠时，死掉的只是薄薄一层 `tmux client` 前端；`tmux server` 里的所有窗口、分屏、运行中任务与输出历史**丝毫无损**，换台电脑重连后一条 `tmux attach` 就能无缝接回现场。

## 2. 选型决策：`&` vs `nohup` vs `screen` vs `tmux` vs `systemd`

| 工具 | 断线保活 | 事后重新交互/看进度 | 多窗口/分屏 | 生产推荐场景 |
| :--- | :---: | :---: | :---: | :--- |
| `cmd &` | ❌ 断网即死 | — | ❌ | 仅限当前会话内几秒~几分钟的临时后台任务 |
| `nohup cmd > log 2>&1 &` | ✅ 忽略 `SIGHUP` | ❌ 只能 `tail -f log` | ❌ | 一次性无人值守短周期脚本 |
| **`tmux`**（现代首选） | ✅ 完美持久化 | ✅ 随时 `attach` 接管 | ✅ 极强分屏与脚本化 | **高危变更、数据迁移、交互式排障、多机并行监控** |
| `screen`（老牌兼容） | ✅ 完美持久化 | ✅ 随时 `-r` 接管 | ⚠️ 较弱 | 老旧嵌入式设备、串口调试（`screen /dev/ttyUSB0 115200`） |
| `systemd` service | ✅ 随机器重启自愈 | 日志进 `journalctl` | — | **7×24 长期线上微服务（严禁用 tmux 跑正式业务！）** |

## 3. 现代首选：`tmux` 全生命周期高频命令

```bash
# 1. 新建具名会话（永远给会话起清晰名字，别留一堆无意义的 0、1、2）
tmux new -s db-migrate

# 2. 启动耗时任务后，按前缀键 Ctrl+b 松手再按 d（Detach 安全脱离）
#    终端提示：[detached (from session db-migrate)]

# 3. 断网重连或换机后，列出存活会话
tmux ls
# 示例输出：db-migrate: 2 windows (created Thu Dec 17 09:30:12 2026)

# 4. 毫秒级接回原现场（-t 指定目标会话名）
tmux attach -t db-migrate

# 5. 强行接管在另一台电脑忘记脱离的会话（-d 踢掉旧客户端防窗口被压扁）
tmux attach -d -t db-migrate

# 6. 变更彻底验收完毕后清理会话
tmux kill-session -t db-migrate
```

## 4. `tmux` vs `screen` 快捷键权威对照

`tmux` 默认前缀键（Prefix）是 **`Ctrl+b`**（同时按下后**松开双手**，再按功能键）；`screen` 默认前缀键是 **`Ctrl+a`**。

| 操作意图 | `tmux`（前缀 `Ctrl+b`） | `screen`（前缀 `Ctrl+a`） |
| :--- | :--- | :--- |
| **新建具名会话** | `tmux new -s <name>` | `screen -S <name>` |
| **查看全部会话** | `tmux ls` | `screen -ls` |
| **安全脱离（任务继续跑）** | `Ctrl+b` 然后 `d` | `Ctrl+a` 然后 `d` |
| **重新接回会话** | `tmux attach -t <name>` | `screen -r <name>`（抢占 `-d -r`） |
| **新建/切换标签窗口** | `Ctrl+b c` / `Ctrl+b n` 或 `0..9` | `Ctrl+a c` / `Ctrl+a n` 或 `0..9` |
| **左右 / 上下分屏** | `Ctrl+b %` / `Ctrl+b "` | `Ctrl+a \|` / `Ctrl+a S` |
| **分屏间切换焦点** | `Ctrl+b` + 方向键 | `Ctrl+a Tab` |
| **进入滚屏历史/复制模式** | `Ctrl+b [`（方向键/PageUp 翻页，`q` 退出） | `Ctrl+a [`（`Esc` 退出） |
| **单窗格临时全屏/还原** | `Ctrl+b z`（看超长报错日志神器） | 无原生对应 |

> ❌ **生产高频避坑指南**
> 1. **切勿在 `tmux` 里敲 `exit` 或按 `Ctrl+d` 当作“挂到后台”**：这会直接关闭窗口内的 Shell 并**顺手杀掉正在跑的任务**！安全挂后台必须按 **Detach（`Ctrl+b` → `d`）**。
> 2. **严禁用 `tmux` 长期托管正式生产 Web / DB 服务**：进程崩了不会自愈，宿主机重启后整棵会话树也会清空；长期常驻服务必须交给 `systemd` 或容器编排平台。
> 3. **滚轮翻不了历史输出？** `tmux` 默认接管终端缓冲区，按 `Ctrl+b [` 即可进入 Copy Mode 自由翻页（或在 `~/.tmux.conf` 写入 `set -g mouse on` 开启鼠标滚轮与点击切分屏）。

> 🧠 **核心直觉**：高危长耗时变更进 `tmux` 再动手——让独立 `setsid()` 的 `tmux server` 替你扛住网络闪断，把 `SIGHUP` 彻底挡在门外。

<details class="micro-quiz">
<summary>🤔 现场微思考：工程师在 <code>tmux</code> 会话里启动了数据迁移脚本，想退回外层终端去做别的事，结果习惯性按了 <code>Ctrl+d</code>（或敲了 <code>exit</code>），会发生什么？正确做法是什么？</summary>

按 `Ctrl+d` 或执行 `exit` 会向窗口内的 Shell 发送 EOF 使其正常退出；窗口关闭后，依附于该窗口 PTY 的迁移脚本会随之收到挂断信号而**直接中止**（如果是会话里最后一个窗口，整个 `tmux` 会话也会被销毁）。想把任务留在后台继续运行、只断开前端显示，必须先按前缀键 **`Ctrl+b`** 松手，再按 **`d`** 执行 **Detach（安全脱离）**。

</details>
