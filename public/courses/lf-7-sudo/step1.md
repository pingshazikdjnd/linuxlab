不少工程师用 `su root` 提权干完活退回普通账号后，突然发现原本好好的工具频频报 `Permission denied`——翻开家目录一看，配置文件的属主竟全变成了 `root`！祸根往往只是提权时少敲了一个短横杠 `-`，把旧环境变量带进了特权会话。

## 内核凭证模型：Real UID、Effective UID 与 SUID

Linux 内核为每个进程维护三组核心身份凭证：
- **Real UID（`ruid`）**：实际发起该进程的登录用户 ID；
- **Effective UID（`euid`）**：**内核做文件权限与能力校验时真正拍板的 ID**；
- **Saved Set-UID（`suid`）**：供特权程序在临时降权与恢复特权之间安全切换。

普通用户执行 `su` 时，底层提权链路依托二进制文件上的 **SUID 特殊权限位**完成：

~~~text
普通用户 (ruid=1000) 启动 /bin/su（属主 root，带 SUID 位）
  ──▶ 进程瞬间获得 euid=0，得以读取仅 root 可读的 /etc/shadow 校验密码
  ──▶ 密码验证通过后调用 setresuid() / setresgid() 彻底切换凭证为目标用户
  ──▶ execve() 启动目标用户的 Shell 会话
~~~

> 💡 **GNU/Linux 生产环境对照**：当前 Buildroot/BusyBox 精简虚拟机未安装 shadow 套件的 `useradd`，改用 BusyBox 内置的 `adduser -D <用户>`（`-D` 跳过交互式设密，自动建家目录并分配 `/bin/sh`）。在 Debian/Ubuntu/RHEL 生产服务器上通常使用 `useradd -m -s /bin/bash newbie`。

## 实战：创建普通用户并模拟完整登录切换

先创建低权限账号 `newbie` 并核对内核分配的 UID/GID：

```bash
adduser -D newbie && id newbie
```{{exec}}

**预期输出与观察要点**（普通用户 UID 通常从 `1000` 起分配；本镜像已预置 `uid=1000(default)`，因此新建 `newbie` 会获得 `1001`）：

~~~text
uid=1001(newbie) gid=1001(newbie) groups=1001(newbie)
~~~

接着用带短横杠 `-` 的 `su - newbie` 发起完整登录切换（当前已是 `root`，内核直接免密放行）：

```bash
su - newbie
```{{exec}}

**预期输出与观察要点**：标准发行版中终端提示符会从 `#`（超级用户）变为 `$`（普通用户）；本精简镜像因 `/etc/profile` 将提示符统一定制为 `%`，下文用 `id` 核实已切入 `newbie` 会话。

> ⚠️ **本镜像 `/etc/profile` 说明**：当前精简 Buildroot 镜像的 `/etc/profile` 包含 `mount -a` 与 `HOME='/root/'`，执行 `su - newbie` 时屏幕上可能出现 `mount: you must be root` 或 `can't cd to /root/` 提示，属于极简镜像启动脚本特性而非操作失败，不影响身份切换与权限隔离实验。

现在以 `newbie` 身份核查自身凭证与工作目录，并尝试偷看本关预置的 `600` 权限机密文件 `/tmp/root_secret.txt`：

```bash
id && pwd
cat /tmp/root_secret.txt || echo "权限受限：普通用户无法读取 root 私有文件"
```{{exec}}

**预期输出与观察要点**：

~~~text
uid=1001(newbie) gid=1001(newbie) groups=1001(newbie)
/home/newbie
cat: can't open '/tmp/root_secret.txt': Permission denied
权限受限：普通用户无法读取 root 私有文件
~~~

内核在 `open()` 阶段比对进程 `euid=1001` 与文件属主 `root`（`600`）后立刻拦截返回 `Permission denied`，权限隔离边界真实生效。

验证完毕后，注销 `newbie` 子 Shell 退回外层的 `root` 会话：

```bash
exit
```{{exec}}

**预期输出与观察要点**：子 Shell 退出并回到外层 `root` 会话（标准发行版提示符变回 `#`，本机可运行 `whoami` 确认已返回 `root`）。

## 致命细节：`su user` vs `su - user`

| 对比项 | `su newbie`（漏掉 `-`） | `su - newbie`（推荐，等价于 `su -l`） |
| :--- | :--- | :--- |
| 环境变量（`$HOME` / `$PATH`） | 沿用切换前用户的旧环境 | 完全重置为目标用户的干净环境 |
| 工作目录（CWD） | 仍停留在切换前的目录 | 自动切换到目标用户的家目录 |
| Shell 类型 | 非登录 Shell | 完整登录 Shell（重新加载 `/etc/profile` 与 `~/.profile`） |

> ❌ **高危反模式 — 提权时省略 `-`**：普通用户执行 `su root` 漏掉 `-` 后，`$PATH` 常缺少 `/sbin` 和 `/usr/sbin`，`$HOME` 甚至还指着普通用户家目录——此时以 `root` 运行任何命令生成的缓存或配置都会直接写进普通用户目录且属主变成 `root`，导致原账号退回后连自己的文件都改不了！无论切向 `root` 还是业务账号，永远牢记 `su - <user>`。

> 🧠 **核心直觉**：内核鉴权认的是进程 `euid` 而非登录名；每次使用 `su` 切身份必带短横杠 `-`，彻底隔离旧会话的 `$HOME` 与 `$PATH` 污染。
