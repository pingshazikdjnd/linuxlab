摸清遗留服务结构后，接下来按工程规范搭建新版本目录树 `/root/deploy_v2`。写上线初始化脚本时，新手常踩两个隐蔽坑：裸写 `mkdir` 导致脚本重跑直接报错中断，或者先 `mkdir secrets` 再 `chmod 700 secrets`——在多用户主机上留下短暂的 `755` 权限暴露窗口。专业做法必须同时做到**幂等可重入**与**权限原子初始化**。

## 底层原理：幂等建树与消除权限竞态窗口

1. **为什么脚本里必须写 `mkdir -p`**：
   - 不带 `-p` 时，父目录缺失会报错，目标目录已存在同样返回非零退出码；
   - `mkdir -p`（Parents）既能自动递归补齐中间层级，又具备**幂等性（Idempotent）**——目录已存在时静默返回 `0`，支持脚本安全重复执行。
2. **私密目录的权限竞态（Race Condition）**：
   - 先 `mkdir secrets` 再 `chmod 700 secrets` 之间存在短暂时间缝隙：目录会先按默认 `umask`（常见为 `755`，任意本地用户可读进入）落盘；
   - 使用 **`mkdir -p -m 700`** 能在创建系统调用阶段直接锁定 `drwx------`，彻底堵死暴露窗口。
3. **`touch` 的双重语义**：文件不存在时调用 `open(O_CREAT)` 分配 0 字节新 Inode；文件已存在时**绝不破坏内容**，仅通过 `utimensat()` 刷新时间戳。

## 实操一：一次搭建标准化发布目录树与 `700` 密钥目录

在 `/root/deploy_v2` 下批量构建 `bin`、`conf`、`logs`、`backup`，并用 `-m 700` 原子初始化仅属主可访问的 `secrets` 目录：

```bash
mkdir -p /root/deploy_v2/bin /root/deploy_v2/conf /root/deploy_v2/logs /root/deploy_v2/backup
```{{exec}}

```bash
mkdir -p -m 700 /root/deploy_v2/secrets
```{{exec}}

**预期输出与观察要点**：
- 两条命令均静默成功（退出码 `0`）；即使重复执行也不会报错。

> 💡 **GNU/Linux 生产环境对照（花括号展开差异）**：在 **Bash / Zsh** 交互终端里，上面第一条常简写为花括号展开（Brace Expansion）：`mkdir -p /root/deploy_v2/{bin,conf,logs,backup}`。但切记——**花括号展开不是 POSIX 标准！** 本机 BusyBox `ash` 与 Ubuntu 默认 `/bin/sh`（`dash`）都**不支持**花括号展开，直接敲 `{bin,conf}` 会建出一个字面名字就叫 `{bin,conf}` 的怪异目录！编写跨平台 `#!/bin/sh` 脚本时务必显式列出路径。

## 实操二：批量初始化占位文件并核查权限

批量创建 `README.md`、默认配置与空日志文件占位，随后核对 `secrets` 的目录权限位（`ls -ld` 查看目录自身属性而非其内部内容）：

```bash
touch /root/deploy_v2/README.md /root/deploy_v2/conf/default.conf /root/deploy_v2/logs/access.log
```{{exec}}

```bash
ls -ld /root/deploy_v2/secrets && ls -laR /root/deploy_v2
```{{exec}}

**预期输出与观察要点**：
- `ls -ld /root/deploy_v2/secrets` 权限列必须严格显示 **`drwx------`**（仅 `root` 拥有读写进入权限）；
- `ls -laR /root/deploy_v2` 清晰展示 5 个子目录与 3 个新建 0 字节占位文件。

> 🧠 **核心直觉**：自动化建树坚持 `mkdir -p` 保幂等、敏感目录用 `-m 700` 一步封死权限竞态，写进 `#!/bin/sh` 时牢记避开非 POSIX 的 `{a,b}` 花括号展开。
