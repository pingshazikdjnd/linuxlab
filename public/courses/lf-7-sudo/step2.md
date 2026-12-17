在团队协作的生产服务器上，`su` 存在一个根本缺陷：**只要你想让某位同事重启一次 Nginx，就必须把整台机器的 `root` 密码告诉他**，既无法限制范围，也无法分清是谁干的。本步深入剖析 `sudo` 的最小权限安全架构，并用本机可用的 `su -c` 演练非交互式单命令身份切换。

### `sudo` 为什么是企业级提权标准

与 `su` 粗暴切换完整会话不同，`sudo`（Superuser DO）引入了**策略鉴权 + 精细审计**：
1. **无需共享 root 密码**：用户只需验证**自己的登录密码**（并在默认 5 分钟 `timestamp_timeout` 内缓存票据）；
2. **命令级最小权限**：可精确到只放行某一条带固定参数的二进制命令，而拒绝其他任何特权操作；
3. **强制审计留痕**：每次执行都会把原始发起者（`$SUDO_USER`）、目标身份、工作目录与完整命令行写入 `/var/log/auth.log`（Debian/Ubuntu）或 `/var/log/secure`（RHEL/CentOS）。

底层执行链依然依托 **SUID 位**：普通用户启动属主为 `root` 且带 `-rwsr-xr-x` 的 `/usr/bin/sudo` → 进程凭 `euid=0` 解析 `/etc/sudoers` 与 `/etc/sudoers.d/*` → 鉴权通过后调用 `setresuid()` 切至目标身份（默认 `root`，或 `-u` 指定的业务用户）→ `fork()`/`execve()` 运行单条受控命令。

### `/etc/sudoers` 策略语法深度拆解

标准规则采用四段式结构：

~~~text
授权主体      适用主机 = (可切换目标用户:目标组)    附加标签:  绝对路径命令清单
alice         ALL      = (postgres)                NOPASSWD: /usr/bin/pg_dump
%ops          ALL      = (root)                    /usr/bin/systemctl restart nginx
~~~

- **必须用 `visudo` 编辑**：切忌直接拿编辑器硬改 `/etc/sudoers`。`visudo` 会加排他锁并在保存前做严格语法校验——如果手抖写错一个逗号，直接保存会让整台服务器的 `sudo` 彻底罢工！生产上更推荐按服务拆分独立文件放入 `/etc/sudoers.d/app-deploy`（权限必须为 `0440`）。
- **必须写绝对路径**：防止攻击者篡改 `$PATH` 放进同名木马脚本来劫持特权执行。
- **自查权限清单**：在真实生产主机上，随时运行 `sudo -l` 即可查看当前账号被授予的精确命令白名单；以业务用户身份执行单条诊断命令则用 `sudo -u www-data <cmd>`。

> ❌ **两类致命配置反模式**：
> 1. `dev ALL=(ALL) NOPASSWD: ALL`：等价于把免密无限 `root` 交给开发账号，一旦凭据泄露整机瞬间沦陷。
> 2. **GTFOBins 提权逃逸陷阱**：给普通用户配置 `NOPASSWD: /usr/bin/vim`、`less`、`find` 或 `python3` 看似“只读/只编辑”，实则极度危险——在 `vim` 里输入 `:!sh`、在 `find` 里接 `-exec /bin/sh \;` 都能直接派生出一个完整的 `root` Shell！

### 本机实操：观察 SUID 位与 `su -c` 替代演示

> 💡 **GNU/Linux 生产环境对照**：当前 Buildroot/BusyBox 精简镜像未安装 `sudo`，在右侧终端我们可以直接观察多合一二进制文件的权限，并用 `su <user> -c` 演示与 `sudo -u <user>` 等效的单命令身份切换（同时对比带 `-` 与不带 `-` 对工作目录的影响）。

先查看 `/bin/su` 与 `/bin/busybox` 的链接和权限属性：

```bash
ls -l /bin/su /bin/busybox
```{{exec}}

预期输出（注意 `/bin/su` 是指向 `busybox` 的软链接；在完整发行版上 `/usr/bin/sudo` 与 `/bin/su` 均带有 `-rwsr-xr-x` 的 `s` 权限位）：

~~~text
-rwxr-xr-x    1 root     root        618424 ... /bin/busybox
lrwxrwxrwx    1 root     root             7 ... /bin/su -> busybox
~~~

接着分别用**不带 `-`** 和**带 `-`** 的 `su ... -c` 以 `newbie` 身份执行单条命令，并把输出写入 `/tmp/newbie_task.ok`：

```bash
su newbie -c 'id && pwd'
su - newbie -c 'id && pwd && id > /tmp/newbie_task.ok'
ls -l /tmp/newbie_task.ok && cat /tmp/newbie_task.ok
```{{exec}}

预期输出：

~~~text
uid=1000(newbie) gid=1000(newbie) groups=1000(newbie)
/root
uid=1000(newbie) gid=1000(newbie) groups=1000(newbie)
/home/newbie
-rw-r--r--    1 newbie   newbie          54 Dec 17 15:00 /tmp/newbie_task.ok
uid=1000(newbie) gid=1000(newbie) groups=1000(newbie)
~~~

对照两次输出可见：不带 `-` 时保留原环境，加上 `-` 后按登录 Shell 流程执行，而且新生成的 `/tmp/newbie_task.ok` 属主与属组确确实实是 `newbie`——这与生产中用 `sudo -iu newbie <cmd>` 以指定业务身份运行任务完全同源。

> ⚠️ **本镜像 `/etc/profile` 说明**：当前精简 Buildroot 镜像的 `/etc/profile` 默认写了 `mount -a` 和 `HOME='/root/'`，因此 `su - newbie` 可能会打印 `mount: you must be root` 或 `can't cd to /root/` 提示，这属于该极简镜像启动脚本特性，不影响 `uid=1000(newbie)` 身份切换与文件属主验证；在标准 GNU/Linux 服务器上，`su - newbie` 会干净进入 `/home/newbie`。
