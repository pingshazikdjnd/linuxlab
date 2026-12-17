> ⚠️ **本机环境适配说明**：当前精简 BusyBox 镜像未包含 GNU shadow-utils 的 `useradd` / `userdel` / `usermod` 与 `sudo`，但完整内置了 **BusyBox `adduser`、`deluser`、`passwd` 与 `su`**。本关以本机原生命令完整实操多用户生命周期，并在每一步对照主流 GNU/Linux 发行版的生产标准写法。

Linux 是彻底的多用户分时操作系统。内核本身并不认识“用户名”，它只认进程凭证里的 **UID（User ID）** 与 **GID（Group ID）**：`UID = 0` 拥有内核全权（`root`），普通应用与运维账号必须隔离在非零 UID 中以贯彻最小权限原则。

## 核心数据库文件解剖：`/etc/passwd` 与 `/etc/shadow`

### 1. `/etc/passwd`（所有用户可读 `0644`，7 个冒号分隔字段）

~~~text
devops : x : 1050 : 1050 : Linux User,,, : /home/devops : /bin/sh
  [1]   [2]  [3]    [4]        [5]              [6]          [7]
~~~

| 字段 | 含义 | 生产关键细节 |
| --- | --- | --- |
| 1 用户名 | 登录名 | 仅作人类可读映射，内核实际以 UID 鉴权 |
| 2 密码占位 | 固定为 `x` | 真实密码哈希已抽离至仅 `root` 可读的 `/etc/shadow` |
| 3 UID | 用户数字 ID | `0`=root；`1–999`=系统服务账号；`1000+`=普通交互账号 |
| 4 主 GID | 初始主用户组 ID | 新建文件默认归属此主组 |
| 5 GECOS | 备注信息 | 姓名、部门或服务描述 |
| 6 家目录 | `$HOME` 路径 | 登录时自动切换的工作目录 |
| 7 登录 Shell | 交互解释器 | 系统服务账号常设为 `/sbin/nologin` 或 `/bin/false` 禁止交互登录 |

### 2. `/etc/shadow`（严格权限 `0600` / `0640`，9 个冒号分隔字段）

~~~text
devops : ! : 20500 : 0 : 99999 : 7 : : :
  [1]   [2]   [3]   [4]   [5]   [6] 7 8 9
~~~

- **字段 2（口令哈希/状态）** 最核心：
  - `$6$...` / `$y$...` / `$1$...`：加盐哈希密码（SHA-512 / yescrypt / MD5）；
  - `!` 或 `*`：账户无可用口令或已**锁定**（无法通过密码登录，但仍可能支持 SSH 公钥登录）；
  - **空字符串 `::`**：**极度危险**，表示允许无密码直接登录！
- **字段 3～8**：依次为上次改密距 1970-01-01 的天数、最短改密间隔、口令有效期上限、过期前提醒天数、过期宽限期与账号绝对过期日。

## 实操一：使用 BusyBox `adduser -D` 创建指定 UID 的账户

在 BusyBox 中，`-D` 表示**暂不交互设置口令**（适合脚本自动化创建），`-u 1050` 指定 UID。创建 `devops` 并立即核查 `id` 与两个系统账号文件：

```bash
adduser -D -u 1050 devops && id devops
```{{exec}}

```bash
grep '^devops:' /etc/passwd /etc/shadow
```{{exec}}

**预期输出与观察要点**：
- `id devops` 显示 `uid=1050(devops) gid=1050(devops)`；
- `/etc/passwd` 中第 2 字段为 `x`、第 6 字段为 `/home/devops`、第 7 字段为 `/bin/sh`；
- `/etc/shadow` 中第 2 字段为 `!`（因为用了 `-D` 尚未设密）。

## 实操二：演练临时账户注销与残留家目录清理

创建一个临时测试账户 `temp_qa`，再使用 `deluser` 注销账号并清理残留家目录 `/home/temp_qa`：

```bash
adduser -D temp_qa && grep '^temp_qa:' /etc/passwd
```{{exec}}

```bash
deluser temp_qa && rm -rf /home/temp_qa && (grep '^temp_qa:' /etc/passwd || echo "temp_qa 已彻底移除")
```{{exec}}

**预期输出与观察要点**：
- BusyBox 1.21.1 的 `deluser` 会从 `/etc/passwd`、`/etc/shadow`、`/etc/group` 中移除记录，但**不会自动删除 `/home/temp_qa`**，因此手动追加 `rm -rf /home/temp_qa` 彻底收尾；
- 最终输出 `temp_qa 已彻底移除`，而 `devops` 保留供下一步继续使用。

> 💡 **GNU/Linux 生产环境对照**：在 Ubuntu/RHEL/CentOS 生产主机中，自动化脚本首选底层非交互命令 `useradd` / `userdel`：
> ```bash
> # 创建带家目录(-m)、指定 UID(-u) 与 Bash(-s) 的普通运维账户
> useradd -m -u 1050 -s /bin/bash devops
> # 创建不可登录的系统服务账号(-r 系统账户、-M 不建家目录、nologin)
> useradd -r -M -s /sbin/nologin app_worker
> # 彻底删除用户并同时清理家目录与邮件池(-r)
> userdel -r temp_qa
> ```

> ❌ **高危反模式：手动 `vi /etc/passwd` 或误删正在运行进程的 UID**
> 直接手改 `/etc/passwd` 漏写一个冒号就可能导致全机登录认证崩溃（生产必须用 `vipw` 带锁与语法校验编辑）；此外，员工离职时优先**锁定账号 + 吊销 SSH 公钥**并排查其遗留文件属主，不要盲目立刻 `userdel` 导致新用户复用同一 UID 意外继承前任私密文件权限！
