创建账户只是起点，生产日常更频繁的操作是**口令轮换、员工离职或疑似入侵时的紧急锁定，以及用户组权限分配**。本步带你透过 `/etc/shadow` 与 `/etc/group` 亲眼观察每条 `passwd` 命令在底层写入的真实字节变化。

> ℹ️ **前置说明**：本步继续对步骤 1 创建的 `devops` 账户操作。若你直接跳转至本步，请先执行一次 `adduser -D -u 1050 devops`。

## 底层原理：口令锁定机制与 `/etc/group` 四字段

1. **锁定（`-l`）为何不删哈希，只是在开头加 `!`？**
   - 当执行 `passwd -l devops` 时，系统并非抹除原密码哈希，而是在 `/etc/shadow` 第 2 字段开头**插入一个感叹号 `!`**（例如 `$1$...` → `!$1$...`）。
   - 因为任何合法哈希算法都不可能产出 `!` 开头的匹配结果，密码认证必然失败；等到需要解封（`passwd -u`）时，只需剥掉前导 `!`，用户原密码即刻无损恢复！
   - **安全盲区提醒**：`passwd -l` 仅禁用**密码登录**！如果该用户家目录配置了 `~/.ssh/authorized_keys`，他依然能通过 **SSH 公钥**登录服务器！彻底封禁账号还必须配合 `usermod -s /sbin/nologin`、账户过期（`-e 1`）并移除公钥。
2. **`/etc/group`（4 个冒号分隔字段）**：
   ~~~text
   wheel : x : 10 : ops,alice,devops
    [1]   [2]  [3]       [4]
   ~~~
   分别代表**组名**、组密码占位、**GID**、以及**附加组成员列表**（注意：用户的**主组**记录在 `/etc/passwd` 第 4 字段，因此 `/etc/group` 第 4 字段通常不重复列出主组成员）。

## 实操一：设置口令并观察 `/etc/shadow` 哈希生成

先查看当前尚未设密的 `devops` shadow 记录，再通过管道向 BusyBox `passwd` 输入两次新口令（演示非交互改密），随即复查 `/etc/shadow`：

```bash
grep '^devops:' /etc/shadow
```{{exec}}

```bash
printf 'LabPass2026\nLabPass2026\n' | passwd devops && grep '^devops:' /etc/shadow
```{{exec}}

**预期输出与观察要点**：
- 设密前第 2 字段只有一个 `!`；
- 设密后第 2 字段变为带盐值前缀的真实密码哈希串（如 `$1$...` 或密文串），原明文口令 `LabPass2026` 绝不会以明文落盘。

## 实操二：演练 `passwd -l` 紧急锁定与 `passwd -u` 恢复解锁

观察加锁和解锁瞬间 `/etc/shadow` 第 2 字段开头 `!` 标记的精确变化：

```bash
passwd -l devops && grep '^devops:' /etc/shadow
```{{exec}}

```bash
passwd -u devops && grep '^devops:' /etc/shadow
```{{exec}}

**预期输出与观察要点**：
- 执行 `passwd -l devops` 后，原哈希串前面多出了一个 **`!`**；
- 执行 `passwd -u devops` 后，前导 **`!`** 消失，完整恢复为可认证的解锁状态。

## 实操三：核验 `/etc/group` 与用户组归属

查看 `devops` 在 `/etc/group` 中的组条目以及 `id` 输出的完整身份凭证：

```bash
grep '^devops:' /etc/group && id devops
```{{exec}}

**预期输出与观察要点**：
- `/etc/group` 中可见 `devops:x:1050:`（主组信息），`id devops` 同时列出有效 UID、主 GID 与所属全部组。

> 💡 **GNU/Linux 生产环境对照（`usermod` 与 `chage` 核心用法）**：在完整 GNU/Linux 发行版中，修改已有用户属性与审计口令策略使用 `usermod`、`passwd -S` 与 `chage`（本机无这些工具，以下供生产参考）：
> ```bash
> # 将用户【追加】到 docker 与 wheel 附加组（务必带 -a！）
> usermod -aG docker,wheel devops
> # 禁止某账号交互登录并立即设为过期（彻底封禁，连 SSH 公钥也会被 PAM 拒绝）
> usermod -L -s /sbin/nologin -e 1 devops
> # 查看口令状态摘要与强制过期策略（BusyBox passwd 不支持 -S，需直接看 /etc/shadow）
> passwd -S devops
> chage -l devops
> ```

> ❌ **高危反模式 1：`usermod -G docker devops` 忘写 `-a`（覆盖所有附加组！）**
> 在生产主机给运维同学加 `docker` 组权限时，一旦把 `usermod -aG docker devops` 漏敲成 **`usermod -G docker devops`**，系统会把该用户原有的 `sudo`/`wheel` 等所有附加组**全部清空覆盖**，导致管理员当场失去提权能力！

> ❌ **高危反模式 2：误用 `passwd -d` 当作锁定账户**
> `passwd -d` 是**清空密码（Delete Password）**，而非锁定（Lock）！它会把 `/etc/shadow` 第 2 字段清空为 `::`，在某些配置下允许任何人免密直接登录，极其危险。锁定请始终用 `passwd -l`。
