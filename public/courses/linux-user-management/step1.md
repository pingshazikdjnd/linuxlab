有次外包同学离职，运维随手跑了 `userdel` 删掉账号却没清理磁盘上的遗留脚本；一个月后新入职同事建号时恰好复用了同一个 UID，竟自动继承了前任所有机密备份的读写权。追根溯源，因为 Linux 内核从来不认“用户名”，文件 Inode 和进程凭证里存的全是数字 **UID（User ID）** 与 **GID（Group ID）**：`UID = 0` 握有全机最高权限，日常运维与业务进程必须隔离在非零 UID 中以贯彻最小权限原则。

> ⚠️ **本机环境适配说明**：当前精简 BusyBox 镜像未包含 GNU shadow-utils 的 `useradd` / `userdel` / `usermod` 与 `sudo`，但完整内置了 **BusyBox `adduser`、`deluser`、`passwd` 与 `su`**。本关以本机原生命令完整实操多用户生命周期，并在每一步对照主流 GNU/Linux 发行版的生产标准写法。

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

- **字段 2**（口令哈希/状态）最为关键：
  - `$6$...` / `$y$...` / `$1$...`：加盐哈希密文（SHA-512 / yescrypt / MD5）；
  - `!` 或 `*`：账户无可用口令或已**锁定**（无法密码登录，但仍可能支持 SSH 公钥登录）；
  - **空字符串 `::`**：**极度危险**，意味着允许无密码直接登录！
- **字段 3～8**：依次为上次改密距 1970-01-01 的天数、最短改密间隔、口令有效期上限、过期前提醒天数、过期宽限期与账号绝对过期日。

## 实操一：使用 BusyBox `adduser -D` 创建指定 UID 的账户

在 BusyBox 中，`-D` 表示**暂不交互设置口令**（适合自动化脚本），`-u 1050` 指定 UID。创建 `devops` 并立即核查 `id` 与两个系统账号文件：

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

创建一个临时测试账户 `temp_qa`，再使用 `deluser` 注销账号并手动清理残留家目录 `/home/temp_qa`：

```bash
adduser -D temp_qa && grep '^temp_qa:' /etc/passwd
```{{exec}}

```bash
deluser temp_qa && rm -rf /home/temp_qa && (grep '^temp_qa:' /etc/passwd || echo "temp_qa 已彻底移除")
```{{exec}}

**预期输出与观察要点**：
- BusyBox 1.21.1 的 `deluser` 会从 `/etc/passwd`、`/etc/shadow`、`/etc/group` 中移除记录，但**不会自动删除 `/home/temp_qa`**，因此手动追加 `rm -rf /home/temp_qa` 彻底收尾；
- 最终输出 `temp_qa 已彻底移除`，而 `devops` 保留供下一步继续演练。

> 💡 **GNU/Linux 生产环境对照**：在 Ubuntu/RHEL/CentOS 生产主机中，自动化脚本首选底层非交互命令 `useradd` / `userdel`：
> ```bash
> # 创建带家目录(-m)、指定 UID(-u) 与 Bash(-s) 的普通运维账户
> useradd -m -u 1050 -s /bin/bash devops
> # 创建不可登录的系统服务账号(-r 系统账户、-M 不建家目录、nologin)
> useradd -r -M -s /sbin/nologin app_worker
> # 彻底删除用户并同时清理家目录与邮件池(-r)
> userdel -r temp_qa
> ```

## 生产避坑与高危反模式

> ❌ **高危反模式：手动 `vi /etc/passwd` 或草率删号遗留孤儿文件**
> 直接手改 `/etc/passwd` 漏写一个冒号就可能导致全机认证崩溃（生产务必用带锁和语法校验的 `vipw`）。此外，员工离职时优先**锁定账号 + 吊销 SSH 公钥**并排查其名下遗留文件，不要立刻草率 `userdel`，防止后续新号复用同一 UID 意外继承前任私密文件权限。

> 🧠 **核心直觉**：Linux 内核只认数字 UID/GID 而非用户名，`/etc/passwd` 与 `/etc/shadow` 只是用户态的映射与凭证账本；建号定好最小边界、删号务必清干净孤儿资产。

<details class="micro-quiz">
<summary>🤔 现场微思考：删除用户 <code>temp_qa</code> 后，他曾在 <code>/data/reports</code> 下创建的一份日志没有跟着删掉；此时执行 <code>ls -l /data/reports</code>，属主列会显示什么？这为什么是一个高危安全隐患？</summary>

`ls -l` 查不到对应的用户名映射，会直接把原来的**纯数字 UID**（例如 `1051`）显示在属主列，这就是孤儿文件（Unowned File）。一旦日后新建账号恰好被分配了同一个 UID `1051`，新用户就会在毫无察觉的情况下自动获得这份历史私密文件的完整属主权限；生产删号前务必先用 `find / -nouser` 或 `find / -user <name>` 审计并转移/清理归属。

</details>
