十人团队共用一台生产机，如果每次重启 Nginx 都要把 `root` 密码发给大家，服务器很快就会变成“人人有最高权限、出事查不到是谁”的黑盒；反过来，若图省事在 `sudoers` 里给开发放行一条 `NOPASSWD: /usr/bin/vim`，其实也等于把整台机器的 `root` 钥匙白送了出去。

## `sudo` 为什么是企业级提权标准

相比 `su` 粗暴交出完整超级用户会话，`sudo`（Superuser DO）建立了**最小权限 + 逐条审计**的企业防线：
1. **无需共享 `root` 密码**：发起者只需验证**自己的登录密码**（默认在 5 分钟 `timestamp_timeout` 内缓存票据）；
2. **命令级精细放行**：可以精准限制“谁、在哪些主机上、以哪个身份、只能执行哪条带固定参数的绝对路径命令”；
3. **强制留痕可溯源**：每次调用都会将原始发起者（`$SUDO_USER`）、目标身份、工作目录与完整参数写入 `/var/log/auth.log`（Debian/Ubuntu）或 `/var/log/secure`（RHEL/CentOS）。

底层执行链依然依托二进制文件上的 **SUID 位**：

~~~text
普通用户执行 sudo <cmd>
  ──▶ /usr/bin/sudo (-rwsr-xr-x) 凭 SUID 临时获得 euid=0
  ──▶ 读取 /etc/sudoers 与 /etc/sudoers.d/* 逐条鉴权并记录审计日志
  ──▶ setresuid() 切至目标用户（默认 root 或 -u 指定账号）──▶ execve() 运行单条受控命令
~~~

## `/etc/sudoers` 策略语法深度拆解

标准授权规则采用四段式声明：

~~~text
授权主体      适用主机 = (可切换目标用户:目标组)    附加标签:  绝对路径命令清单
alice         ALL      = (postgres)                NOPASSWD: /usr/bin/pg_dump
%ops          ALL      = (root)                    /usr/bin/systemctl restart nginx
~~~

- **务必用 `visudo` 编辑**：严禁直接用普通编辑器硬改 `/etc/sudoers`。`visudo` 会加文件锁并在落盘前强制做语法检查——哪怕手抖漏了一个逗号，直接保存也会让整台机器的 `sudo` 彻底瘫痪！生产上推荐按业务拆分规则文件放入 `/etc/sudoers.d/<服务名>`（权限必须锁死为 `0440`）。
- **命令必须写绝对路径**：彻底杜绝攻击者篡改 `$PATH` 放置同名脚本劫持提权执行。
- **日常自查与切换业务账号**：生产机上随时运行 `sudo -l` 可查看自己被授予的精确命令白名单；以业务账号身份跑单条诊断命令则用 `sudo -u www-data <cmd>`。

> ❌ **两类致命配置反模式**：
> 1. `dev ALL=(ALL) NOPASSWD: ALL`：等价于给开发账号发免密无限 `root`，一旦私钥或堡垒机凭据泄露，整机瞬间失守。
> 2. **GTFOBins 提权逃逸陷阱**：给普通用户放行 `NOPASSWD: /usr/bin/vim`、`less`、`find` 或 `python3` 看似只做查看编辑，实则极度危险——在 `vim` 里敲 `:!sh`、在 `find` 后接 `-exec /bin/sh \;` 都能瞬间派生出完整的 `root` Shell！

## 本机实操：观察 SUID 位与 `su -c` 替代演示

> 💡 **GNU/Linux 生产环境对照**：当前 Buildroot/BusyBox 精简镜像未安装 `sudo`，在右侧终端我们先观察 `/bin/su` 与 `/bin/busybox` 的链接和权限，再用 `su <user> -c` 演练与 `sudo -u <user>` 等效的单命令身份切换（并对照有无 `-` 对工作目录的影响）。

先查看 `/bin/su` 与 `/bin/busybox` 的文件属性：

```bash
ls -l /bin/su /bin/busybox
```{{exec}}

**预期输出与观察要点**（本机 `/bin/su` 是指向 `/bin/busybox` 的软链接，可以看到 `/bin/busybox` 自身正是带有 `-rwsr-xr-x` 的 **SUID `s` 位**——在完整发行版上 `/usr/bin/sudo` 与 `/bin/su` 也同样靠这个 `s` 位临时获得 `euid=0`）：

~~~text
-rwsr-xr-x    1 root     root        506412 ... /bin/busybox
lrwxrwxrwx    1 root     root             7 ... /bin/su -> busybox
~~~

接着分别用**不带 `-`** 和**带 `-`** 的 `su ... -c` 以 `newbie` 身份运行单条命令，并将凭证输出写入 `/tmp/newbie_task.ok`：

```bash
su newbie -c 'id && pwd'
su - newbie -c 'id && pwd && id > /tmp/newbie_task.ok'
ls -l /tmp/newbie_task.ok && cat /tmp/newbie_task.ok
```{{exec}}

**预期输出与观察要点**：

~~~text
uid=1001(newbie) gid=1001(newbie) groups=1001(newbie)
/root
uid=1001(newbie) gid=1001(newbie) groups=1001(newbie)
/home/newbie
-rw-r--r--    1 newbie   newbie          54 Dec 17 15:00 /tmp/newbie_task.ok
uid=1001(newbie) gid=1001(newbie) groups=1001(newbie)
~~~

对照两次输出一目了然：不带 `-` 时保留了外层 `/root` 工作目录，加上 `-` 后则按登录 Shell 流程执行；且新生成的 `/tmp/newbie_task.ok` 属主与属组确确实实是 `newbie`——这与生产环境中用 `sudo -iu newbie <cmd>` 以指定业务身份运行任务完全同源。

> ⚠️ **本镜像 `/etc/profile` 说明**：如上一步所述，因本精简镜像 `/etc/profile` 默认含 `mount -a` 与 `HOME='/root/'`，`su - newbie` 可能附带 `mount: you must be root` 或 `can't cd to /root/` 提示，不影响 `uid=1001(newbie)` 身份切换与文件属主验证；标准 GNU/Linux 服务器上 `su - newbie` 会干净进入 `/home/newbie`。

<details class="micro-quiz">
<summary>🤔 现场微思考：为了方便值班同学只读排查日志，管理员用 visudo 放行了 NOPASSWD: /usr/bin/less /var/log/app.log。这条看似“只读”的规则为什么依然存在致命提权漏洞？</summary>

因为 `less` 内置了调用外部命令的交互入口——用户以 `root` 身份进入 `less` 界面后，只需输入 `!/bin/sh`（或按 `v` 唤起编辑器再执行外部 Shell），就能直接派生出一个完整的 `root` Shell，彻底绕开白名单限制（典型的 GTFOBins 逃逸）。生产上必须为这类交互工具加上 `NOEXEC` 标签禁止子进程派生，或改用无逃逸能力的受限封装脚本与集中日志平台。

</details>

> 🧠 **核心直觉**：企业级提权的核心是“最小命令白名单 + 可审计留痕”——改策略必用 `visudo`，审规则必防 `NOPASSWD: ALL` 与 GTFOBins 逃逸。
