安全告警提示某个运维账号疑似泄露，值班同学第一时间敲下 `passwd -l devops` 以为万事大吉——半小时后审计日志里竟又冒出该账号的登录记录，原来对方走的是 `~/.ssh/authorized_keys` 公钥免密通道！更有新手把“清空密码”的 `passwd -d` 当成“锁定账号”，结果直接把门锁拆掉了。本步带你盯紧 `/etc/shadow` 与 `/etc/group` 的真实字节变化，彻底吃透口令锁定与用户组机制。

> ℹ️ **前置说明**：本步继续对步骤 1 创建的 `devops` 账户操作。若你直接跳转至本步，请先执行一次 `adduser -D -u 1050 devops`。

## 底层原理：口令锁定机制与 `/etc/group` 四字段

1. **锁定（`-l`）为何不删哈希，只在开头加 `!`？**
   - 执行 `passwd -l devops` 时，系统并不抹除原密码哈希，而是在 `/etc/shadow` 第 2 字段开头**插入一个感叹号 `!`**（例如 `$1$...` → `!$1$...`）。
   - 任何合法哈希算法都不可能算出以 `!` 开头的匹配值，口令认证必然失败；将来解封（`passwd -u`）只需剥掉前导 `!`，原密码立刻无损恢复。
   - **安全盲区警示**：`passwd -l` 仅禁用**密码登录**！只要家目录里还留着 `~/.ssh/authorized_keys`，攻击者依然能用 **SSH 公钥**畅通无阻。彻底封禁必须同时改 Shell 为 `/sbin/nologin`、设置账号过期并清理公钥。
2. **`/etc/group`（4 个冒号分隔字段）**：
   ~~~text
   wheel : x : 10 : ops,alice,devops
    [1]   [2]  [3]       [4]
   ~~~
   依次代表**组名**、组密码占位、**GID** 与**附加组成员列表**（用户的**主组**记录在 `/etc/passwd` 第 4 字段，因此 `/etc/group` 第 4 字段通常不重复列出主组成员）。

## 实操一：设置口令并观察 `/etc/shadow` 哈希生成

先查看尚未设密的 `devops` shadow 记录，再通过管道向 BusyBox `passwd` 送入两次新口令（演示非交互改密），随即复查 `/etc/shadow`：

```bash
grep '^devops:' /etc/shadow
```{{exec}}

```bash
printf 'LabPass2026\nLabPass2026\n' | passwd devops && grep '^devops:' /etc/shadow
```{{exec}}

**预期输出与观察要点**：
- 设密前第 2 字段仅为一个 `!`；
- 设密后第 2 字段变为带盐值前缀的真实哈希串（如 `$1$...` 或加密密文），明文口令 `LabPass2026` 绝不会以明文落盘。

## 实操二：演练 `passwd -l` 紧急锁定与 `passwd -u` 恢复解锁

现场观察加锁与解锁瞬间 `/etc/shadow` 第 2 字段开头 `!` 标记的精确变化：

```bash
passwd -l devops && grep '^devops:' /etc/shadow
```{{exec}}

```bash
passwd -u devops && grep '^devops:' /etc/shadow
```{{exec}}

**预期输出与观察要点**：
- 执行 `passwd -l devops` 后，原哈希串开头精准多出一个 **`!`**；
- 执行 `passwd -u devops` 后，前导 **`!`** 消失，完整恢复为可认证的解锁状态。

## 实操三：核验 `/etc/group` 与用户组归属

查看 `devops` 在 `/etc/group` 中的组条目以及 `id` 输出的完整身份凭证：

```bash
grep '^devops:' /etc/group && id devops
```{{exec}}

**预期输出与观察要点**：
- `/etc/group` 中呈现 `devops:x:1050:`（主组信息），`id devops` 同时列出有效 UID、主 GID 与所属全部组。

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

## 生产避坑与高危反模式

> ❌ **高危反模式 1：`usermod -G docker devops` 忘写 `-a`（清空所有旧附加组！）**
> 给运维同学追加 `docker` 组权限时，一旦漏掉 `-a` 写成 **`usermod -G docker devops`**，系统会把该用户原有的 `sudo`/`wheel` 等附加组**全部覆盖清空**，当场把管理员踢出提权名单！

> ❌ **高危反模式 2：误用 `passwd -d` 当作锁定账户**
> `passwd -d` 是**清空密码**（Delete Password）而非锁定（Lock）！它会把 `/etc/shadow` 第 2 字段置空为 `::`，在允许空密码的 PAM/本地配置下等于敞开免密后门。锁定永远认准 `passwd -l`。

> 🧠 **核心直觉**：`passwd -l` 只是给 `/etc/shadow` 哈希加 `!` 拦截口令认证，挡不住 SSH 公钥；生产封号必配过期时间与 `nologin`，加附加组死记 `usermod -aG` 绝不漏 `-a`。

<details class="micro-quiz">
<summary>🤔 现场微思考：安全应急响应中，你对疑似被盗的运维账号执行了 <code>passwd -l alice</code>，为什么攻击者几分钟后还是通过 SSH 连上了这台服务器？彻底封禁应该怎么做？</summary>

因为 `passwd -l` 只在 `/etc/shadow` 的口令哈希前加了 `!`，仅阻断**密码认证**阶段；如果攻击者手握对应 `~/.ssh/authorized_keys` 的私钥，OpenSSH 公钥认证根本不校验密码哈希，依旧直接放行。彻底封禁必须组合出拳：执行 `usermod -L -e 1 -s /sbin/nologin alice`（锁密 + 账号立即过期让 PAM 拦截公钥 + 禁用登录 Shell），并清空其 `authorized_keys` 且踢掉现有活跃进程。

</details>
