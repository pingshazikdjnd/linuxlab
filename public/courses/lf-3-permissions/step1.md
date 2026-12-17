本步将在 `/root/lab_perm` 中解读 `ls -l` 输出的 10 位权限字符串，厘清普通文件与目录在 `r`/`w`/`x` 上的关键差异，并观察内核的权限拦截行为。

### 解剖 10 位权限字符串

先查看实验目录里预置的脚本与密钥配置，以及系统敏感路径的权限现状：

```bash
ls -l /root/lab_perm
ls -ld /tmp /etc/passwd /etc/shadow
```{{exec}}

预期输出：

~~~text
total 8
-rw-r--r--    1 root     root            20 Dec 17 15:00 db.env
-rw-r--r--    1 root     root            33 Dec 17 15:00 deploy.sh
-rw-r--r--    1 root     root           590 Dec 17 15:00 /etc/passwd
-rw-------    1 root     root           310 Dec 17 15:00 /etc/shadow
drwxrwxrwt    2 root     root            60 Dec 17 15:00 /tmp
~~~

以 `-rw-r--r--` 为例，这 10 个字符分为 4 段（1 + 3 + 3 + 3）：

~~~text
-   rw-   r--   r--
│    │     │     └─ Others (o)：其他所有用户的权限
│    │     └─────── Group  (g)：所属用户组成员的权限
│    └───────────── User   (u)：文件所有者（属主）的权限
└────────────────── 文件类型：- 普通文件 / d 目录 / l 软链接 / c 字符设备 / b 块设备
~~~

### 文件 vs 目录：`rwx` 的真实含义

很多新手把目录的权限想当然地等同于文件，这是排查线上 `Permission denied` 时最常见的误区：

| 权限位 | 对普通文件的含义 | 对目录的含义 |
| :--- | :--- | :--- |
| `r` (4) | 读取文件内容（`open(O_RDONLY)`） | 列出目录内有哪些文件名（`readdir()`） |
| `w` (2) | 修改文件内容（`open(O_WRONLY)`） | **在目录内创建、删除、重命名文件**（即使文件本身属主不是你！） |
| `x` (1) | 将文件作为程序或脚本直接执行（`execve()`） | **穿越/进入目录**（`cd` 以及按已知文件名访问其下内容） |

### 内核鉴权顺序与特殊权限位

Linux 内核在 `inode_permission()` 中按**严格短路顺序**检查权限（`root` 拥有 `CAP_DAC_OVERRIDE` 能力通常可绕过读写限制，但执行位仍受约束）：
1. 进程的有效 UID 等于文件属主？→ **只看 User 三位**，不再看 Group 和 Others！
2. 进程所属组匹配文件属组？→ **只看 Group 三位**。
3. 都不匹配 → 看 Others 三位。

这意味着，如果一个文件权限是 `----r--r--`（`044`），文件属主自己反而读不了它，即便“其他人”拥有读权限。

再看上面 `ls -ld /tmp` 末尾的 **`t`（Sticky Bit，八进制 1000）**：`/tmp` 对所有人开放 `rwx`，但有了 Sticky Bit 后，用户只能删除**自己拥有**的文件，无法删掉别人放在 `/tmp` 里的文件。另外两个特殊位是 **SUID（4000，显示在 u 的 x 位为 `s`）** 与 **SGID（2000，显示在 g 的 x 位为 `s`）**，分别让执行进程临时继承文件属主或属组的身份（如 `/bin/passwd`、`/bin/su`）。

### 验证 `x` 位对直接执行的控制

当前 `deploy.sh` 权限为 `-rw-r--r--`，连 `root` 也缺少执行位 `x`。尝试直接执行它：

```bash
/root/lab_perm/deploy.sh || echo "缺少 x 执行位，内核 execve() 拒绝运行"
```{{exec}}

预期输出：

~~~text
/bin/sh: /root/lab_perm/deploy.sh: Permission denied
缺少 x 执行位，内核 execve() 拒绝运行
~~~

> ℹ️ **思考延伸**：如果改用 `sh /root/lab_perm/deploy.sh` 却能运行成功，因为此时内核 `execve()` 执行的是 `/bin/sh`，`deploy.sh` 只是被当作普通文本文件 `read()` 进来解析。
