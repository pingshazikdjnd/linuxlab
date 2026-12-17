在 Linux 多用户安全体系中，`root`（UID 0）拥有绕过大多数访问控制的绝对权力。日常操作应以普通用户身份进行，仅在必要时切换身份。本步通过创建低权限账号 `newbie` 并使用 `su` 切换登录，亲手验证内核进程凭证与权限隔离机制。

### 内核凭证模型：Real UID、Effective UID 与 SUID

Linux 内核通过三组核心 UID 追踪每个进程的身份：
- **Real UID (`ruid`)**：实际启动该进程的登录用户 ID；
- **Effective UID (`euid`)**：**内核做文件权限校验时真正参考的 ID**；
- **Saved Set-UID (`suid`)**：支持特权程序在降权与恢复之间切换。

当普通用户执行 `su` 时，由于 `/bin/su`（或其指向的多合一二进制）设置了 **SUID 权限位**且属主为 `root`，进程启动瞬间 `euid` 临时变为 `0`，得以读取仅 `root` 可读的 `/etc/shadow` 校验密码；验证通过后，`su` 调用 `setresuid()` / `setresgid()` 将进程凭证彻底切换为目标用户的 UID/GID，再 `execve()` 启动目标用户的 Shell。

> 💡 **GNU/Linux 生产环境对照**：当前 Buildroot/BusyBox 虚拟机未安装 shadow 套件的 `useradd`，改用 BusyBox 内置的 `adduser -D <用户>`（`-D` 表示跳过交互式设密，自动创建家目录并分配 `/bin/sh`）。在 Debian/Ubuntu/RHEL 生产服务器上通常使用 `useradd -m -s /bin/bash newbie`。

### 实战：创建普通用户并模拟完整登录切换

先创建 `newbie` 账号并查看分配到的 UID/GID：

```bash
adduser -D newbie && id newbie
```{{exec}}

预期输出（UID 通常从 `1000` 起分配）：

~~~text
uid=1000(newbie) gid=1000(newbie) groups=1000(newbie)
~~~

使用带横杠 `-` 的 `su - newbie` 切换身份（由于当前已经是 `root`，内核免密放行）：

```bash
su - newbie
```{{exec}}

预期变化：终端提示符从 `#`（超级用户）变为 `$`（普通用户），表明你已进入 `newbie` 的子 Shell。

现在以 `newbie` 身份查看自身凭证、工作目录，并尝试读取初始化好的 `600` 权限机密文件 `/tmp/root_secret.txt`：

```bash
id && pwd
cat /tmp/root_secret.txt || echo "权限受限：普通用户无法读取 root 私有文件"
```{{exec}}

预期输出：

~~~text
uid=1000(newbie) gid=1000(newbie) groups=1000(newbie)
/home/newbie
cat: can't open '/tmp/root_secret.txt': Permission denied
权限受限：普通用户无法读取 root 私有文件
~~~

测试完毕后，注销 `newbie` 子 Shell 退回到外层的 `root` 会话：

```bash
exit
```{{exec}}

预期变化：提示符重新变回 `#`（运行 `whoami` 会返回 `root`）。

### 致命细节：`su user` vs `su - user`

| 对比项 | `su newbie`（漏掉 `-`） | `su - newbie`（推荐，等价于 `su -l`） |
| :--- | :--- | :--- |
| 环境变量（`$HOME` / `$PATH`） | 沿用切换前用户的旧环境 | 完全重置为目标用户的干净环境 |
| 工作目录（CWD） | 停留在原目录 | 自动切换到目标用户的家目录 |
| Shell 类型 | 非登录 Shell | 启动完整登录 Shell（加载 `/etc/profile` 与 `~/.profile`） |

> ❌ **高危反模式 — 提权时省略 `-`**：普通用户执行 `su root` 漏掉 `-` 后，`$PATH` 往往仍缺少 `/sbin` 和 `/usr/sbin`，`$HOME` 甚至依然指向普通用户家目录——此时以 `root` 运行工具生成的缓存或配置会直接写进普通用户目录且属主变成 `root`，导致原用户后续再也无法读写自己的配置！无论切向 `root` 还是业务用户，永远优先使用 `su - <user>`。
