本步通过 `chmod` 与 `chown` 实战赋权和归属变更：为部署脚本开启可执行权限，并收紧敏感密钥 `db.env` 的访问边界。

### 符号模式 vs 八进制位掩码

`chmod` 底层调用 `chmod()` 系统调用更新 inode 中的 `i_mode` 权限位，支持两种写法：

1. **符号模式（增量修改，适合单点微调）**：`u`/`g`/`o`/`a` 搭配 `+`/`-`/`=`，例如 `chmod u+x deploy.sh`（给属主加执行位）或 `chmod go-rwx db.env`（剥夺组和其他人全部权限）。
2. **八进制模式（绝对覆盖，生产环境最常用）**：用 3 位八进制数直接表达 9 个权限位，每位由 `r=4`、`w=2`、`x=1` 按位相加得到：

| 八进制 | 权限字符串 | 典型生产用途 |
| :--- | :--- | :--- |
| `755` | `rwxr-xr-x` | 可执行脚本、程序目录、Web 静态目录 |
| `644` | `rw-r--r--` | 普通配置文件、文档、源码 |
| `640` | `rw-r-----` | 仅服务属主与同组运维可读的配置文件 |
| `600` | `rw-------` | SSH 私钥（`~/.ssh/id_rsa`）、数据库密码 `.env`、`/etc/shadow` |
| `700` | `rwx------` | 私有目录（如 `~/.ssh`、`/root`） |

给 `deploy.sh` 赋予 `755` 权限并立刻验证直接运行：

```bash
chmod 755 /root/lab_perm/deploy.sh
/root/lab_perm/deploy.sh
```{{exec}}

预期输出：

~~~text
deploy script ok
~~~

### 收紧密钥权限并移交文件属主（`chown`）

本关初始化时已创建了普通业务账号 `appuser`。生产环境中，包含数据库密码的 `db.env` 绝不能保持 `644`（意味着机器上任意普通用户都能 `cat` 走密码），必须设为 `600` 并交给对应的服务运行用户独占。

> ℹ️ **内核约束**：Linux 允许 `root`（`CAP_CHOWN`）任意修改文件属主，但**禁止普通用户用 `chown` 把文件“送给”别人**——否则恶意用户可以创建超大文件转给他人来绕过磁盘配额，或者制造高危 SUID 陷阱。

将 `db.env` 权限收紧为 `600`，同时把属主和属组改为 `appuser:appuser`，然后复核结果：

```bash
chmod 600 /root/lab_perm/db.env
chown appuser:appuser /root/lab_perm/db.env
ls -l /root/lab_perm
```{{exec}}

预期输出：

~~~text
total 8
-rw-------    1 appuser  appuser         20 Dec 17 15:00 db.env
-rwxr-xr-x    1 root     root            33 Dec 17 15:00 deploy.sh
~~~

确认两点：`deploy.sh` 变为 `-rwxr-xr-x`，`db.env` 变为 `-rw-------` 且属主/属组均为 `appuser`。

> ❌ **核弹级反模式 — `chmod -R 777`**：排查权限报错时随手敲 `chmod -R 777` 是生产事故高频诱因。除了让所有敏感配置全局可篡改外，更隐蔽的毁灭点在于：**3 位八进制 `777`（即 `0777`）会抹掉高位特殊权限位**！一旦波及 `/usr/bin` 或 `/bin`，`sudo`、`su`、`passwd` 的 SUID 位立刻清零导致提权体系瘫痪；同时 `sshd` 会直接拒绝使用权限宽松的 `~/.ssh/authorized_keys` 与私钥。

> 💡 **GNU/Linux 生产环境对照**：对混合了大量文件与子目录的项目目录批量赋权时，切忌用 `chmod -R 755`（会把普通文件也全变成可执行）或 `chmod -R 644`（会剥夺目录的 `x` 位导致无法进入）。生产标准写法是利用大写 `X`（仅对目录或已有执行位的文件加 `x`）：`chmod -R u=rwX,go=rX /opt/app`，或用 `find` 分别处理 `-type d`（`755`）与 `-type f`（`644`）。
