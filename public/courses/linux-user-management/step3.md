在生产服务器上长期直接以 `root` 身份敲命令是极高风险的操作——一次手滑的 `rm -rf` 或错误的权限归属就能瘫痪整台机器。规范的多用户运维模型是：**日常以普通账号登录，通过 `su -` 完整切换隔离身份，或通过 `sudo` 按最小权限精确提权并留存完整审计日志**。

## 底层原理一：`su` 与 `su -` 的环境变量隔离差异

| 对比维度 | 非登录切换 `su <user>` | 完整登录切换 `su - <user>`（等价 `su -l`） |
| --- | --- | --- |
| UID / GID | 切换为目标用户 | 切换为目标用户 |
| 当前工作目录 (`$PWD`) | **停留在原目录**（如 `/root`） | 自动切换到目标家目录（如 `/home/devops`） |
| 环境变量 (`$PATH` / `$HOME`) | **继承父 Shell 的大部分环境变量** | 重置为干净的目标用户环境，并重新加载 `/etc/profile` 与 `~/.profile` |
| 生产风险 | 容易把 `root` 的自定义 `$PATH`、代理或敏感 env 泄漏给业务进程 | **推荐标准**：干净复现目标用户的真实运行环境 |

## 实操一：直观对比 `su` 与 `su -` 的上下文差异

使用 `-c` 在不离开当前 `root` 终端的前提下，先后以非登录模式和完整登录模式（`-`）在 `devops` 身份下打印用户、当前目录与 `$HOME`：

```bash
su -c 'echo "non-login: user=$(whoami) pwd=$(pwd) home=$HOME"' devops
```{{exec}}

```bash
su - devops -c 'echo "login(-):  user=$(whoami) pwd=$(pwd) home=$HOME"'
```{{exec}}

**预期输出与观察要点**：
- 第一条（无 `-`）：`user=devops`，但 **`pwd=/root`**——仍然滞留在 `root` 的工作目录中；
- 第二条（带 `-`）：登录模式会加载目标用户的登录配置并重设身份环境（`user=devops`）。
- > ⚠️ **本镜像 `/etc/profile` 说明**：本精简镜像默认 `/etc/profile` 中硬编码了 `mount -a` 与 `HOME='/root/'`，因此执行 `su - devops` 时屏幕上可能伴随 `mount: you must be root` 或 `can't cd to /root/` 提示并保留 `HOME=/root/`；而在标准生产 Linux 发行版（Debian/Ubuntu/RHEL）上，`su - devops` 会干净地切换到 `pwd=/home/devops` 且 `home=/home/devops`。

## 实操二：交互式切换进 `devops` 会话再安全退回 `root`

现在交互式进入 `devops` 的登录 Shell（注意左侧提示符由 `#` 变为普通用户的 `$`），确认身份与目录后，执行 `exit` 退回 `root`：

```bash
su - devops
```{{exec}}

```bash
whoami && pwd && id
```{{exec}}

```bash
exit
```{{exec}}

**预期输出与观察要点**：
- 进入 `devops` 后，`whoami` 返回 `devops`，`pwd` 返回 `/home/devops`，`id` 显示 `uid=1050(devops)`；
- 执行 `exit` 后立刻回到 `root` 会话（可再敲 `whoami` 确认已恢复为 `root`）。

> ⚠️ **验收前请先退回 `root`**：本步验收探针会检测当前会话是否已通过 `exit` 返回 `root`（`UID = 0`），请确保执行完 `exit` 后再点击「验证本步」。

## 底层原理二：生产提权与审计引擎 `sudo` 深度解析

> 💡 **GNU/Linux 生产环境对照**：当前精简镜像默认即为 `root` 且未内置 `sudo`；在所有正规企业 Linux 生产服务器上，`root` 密码严格封存或禁止 SSH 直接登录（`PermitRootLogin no`），运维人员一律通过 **`sudo`** 执行特权操作。

### 为什么 `sudo` 彻底取代了共享 `root` 密码？

1. **无需共享 `root` 密码**：用户只需输入**自己的密码**（并通过 `/etc/sudoers` 鉴权），人员离职时只需禁用该个人账号，无需轮换全集群 `root` 密码。
2. **细粒度最小权限（Least Privilege）**：可精确限定“谁、在哪些主机、以什么身份、只能执行哪几条绝对路径命令”。
3. **强制审计留痕（Audit Trail）**：每一次 `sudo` 调用（成功或越权失败）都会将**原始用户、TTY、工作目录、目标身份与完整命令参数**写入系统审计日志（Debian/Ubuntu 为 `/var/log/auth.log`，RHEL/CentOS 为 `/var/log/secure` 或 `journalctl -t sudo`）。

### `/etc/sudoers` 规则解剖与高频命令参考

```bash
# 1. 查看当前账号被授予了哪些 sudo 权限（上线排障/安全审计必查）
sudo -l

# 2. 以指定应用账号（而非 root）执行单条维护命令
sudo -u www-data /usr/bin/php /var/www/artisan cache:clear

# 3. 切入干净的 root 登录 Shell（类似 su -，但走 sudo 鉴权并记审计日志）
sudo -i

# 4. 永远通过 visudo 编辑策略（退出前自动语法校验，防止改坏锁死全机提权！）
visudo -f /etc/sudoers.d/devops-nginx
```

一条标准的 `/etc/sudoers.d/devops-nginx` 规则格式如下（文件权限必须为 **`0440`**）：

```text
# 允许 devops 免密且仅能重载/检查 nginx，无权执行其他 root 命令
devops  ALL=(root)  NOPASSWD: /usr/sbin/nginx -t, /bin/systemctl reload nginx
```

## 生产安全红线与高危反模式

> ❌ **高危反模式：在 `sudoers` 中授予可交互逃逸程序（GTFOBins）的 `root` 权限**
> 许多管理员以为“只让开发人员用 `sudo vim /etc/nginx/nginx.conf` 或 `sudo less /var/log/messages` 很安全”。大错特错！在 `vim` 或 `less` 内部输入 **`:!sh`**，即可在 `root` 权限下瞬间弹出一个完整的 **`root` Shell**！类似可逃逸的命令还有 `find`（`-exec /bin/sh`）、`awk`、`python`、`tar`、`env`。
> **安全替代**：限制编辑特定配置文件时必须使用专门的 **`sudoedit`（即 `sudo -e`）**——它以临时拷贝方式在**普通用户权限**下启动编辑器，保存退出后再由 `sudo` 安全写回原文件，彻底杜绝编辑器提权逃逸！
