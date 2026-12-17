盘点清遗留服务结构后，我们需要按统一工程规范搭建新版本目录树 `/root/deploy_v2`。搭建脚手架不只是“建几个文件夹”，更要做到**幂等可重复执行**与**私密目录权限原子初始化**。

## 底层原理：幂等建树与消除权限竞态窗口

1. **为什么脚本里必须写 `mkdir -p`**：
   - 不带 `-p` 时，若父目录不存在会报错失败，若目标目录已存在也会返回非零退出码；
   - `mkdir -p`（Parents）既能自动递归补齐中间路径，又具备**幂等性（Idempotent）**——目录已存在时静默返回 `0`，是自动化部署脚本的基本功。
2. **私密目录的安全竞态（Race Condition）**：
   - 很多人习惯先 `mkdir secrets` 再 `chmod 700 secrets`。在多用户生产主机上，这两条命令之间存在短暂的**时间窗口**：目录会先按默认 `umask`（通常是 `755`，所有用户可读进入！）创建出来。
   - 使用 **`mkdir -p -m 700`** 可在创建系统调用阶段直接赋予 `drwx------` 权限，彻底消除竞态暴露窗口！
3. **`touch` 的双重语义**：文件不存在时调用 `open(O_CREAT)` 分配 0 字节新 Inode；文件已存在时**绝不破坏内容**，仅通过 `utimensat()` 刷新访问/修改时间戳（常用来触发构建工具重新编译或测试日志轮转）。

## 实操一：一次搭建标准化发布目录树与 `700` 密钥目录

在 `/root/deploy_v2` 下批量构建 `bin`、`conf`、`logs`、`backup`，并用 `-m 700` 安全初始化仅属主可访问的 `secrets` 目录：

```bash
mkdir -p /root/deploy_v2/bin /root/deploy_v2/conf /root/deploy_v2/logs /root/deploy_v2/backup
```{{exec}}

```bash
mkdir -p -m 700 /root/deploy_v2/secrets
```{{exec}}

**预期输出与观察要点**：
- 两条命令静默成功（退出码 `0`）；即使再次重复执行也不会报错。

> 💡 **GNU/Linux 生产环境对照（花括号展开差异）**：在 **Bash / Zsh** 环境下，上面第一条命令通常简写为花括号展开（Brace Expansion）：`mkdir -p /root/deploy_v2/{bin,conf,logs,backup}`。但注意——**花括号展开不是 POSIX 标准！** 本机 BusyBox `ash` 以及 Ubuntu 默认的 `/bin/sh`（`dash`）都**不支持**花括号展开，直接敲 `{bin,conf}` 会建出一个字面量名字就叫 `{bin,conf}` 的怪异目录！编写跨平台 `#!/bin/sh` 脚本时务必显式列出路径。

## 实操二：批量初始化占位文件并核查权限

批量创建 `README.md`、默认配置与空日志文件占位，随后核对 `secrets` 的目录权限位（`ls -ld` 查看目录本身而非其内容）：

```bash
touch /root/deploy_v2/README.md /root/deploy_v2/conf/default.conf /root/deploy_v2/logs/access.log
```{{exec}}

```bash
ls -ld /root/deploy_v2/secrets && ls -laR /root/deploy_v2
```{{exec}}

**预期输出与观察要点**：
- `ls -ld /root/deploy_v2/secrets` 权限列必须严格显示 **`drwx------`**（仅 `root` 拥有读写进入权限）；
- `ls -laR /root/deploy_v2` 展示完整的 5 个子目录与 3 个新建 0 字节占位文件。
