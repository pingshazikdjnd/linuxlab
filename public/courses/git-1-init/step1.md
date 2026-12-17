> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒（Buildroot / BusyBox）未预装 `git`，直接输入命令会提示 `not found`。本关聚焦 Git 底层原理、标准工作流命令、典型终端输出与团队协作避坑指南，建议在你的本机 Linux / macOS / WSL 终端同步对照实操。

## 为什么配置身份是版本控制的第一道防线

在分布式版本控制系统中，每一次提交（Commit）对象都会将**作者（Author）**与**提交者（Committer）**的姓名、邮箱和时间戳直接参与哈希计算，并永久写入提交历史。这不仅是代码溯源与故障审计的依据，也是 GitHub、GitLab、Gerrit 等代码托管平台关联个人账号、统计贡献与校验签名（GPG / SSH Sign）的根本前提。

Git 采用**分层覆盖（Scope Precedence）**机制读取配置，优先级从低到高依次如下：

| 层级参数 | 存储路径 | 作用范围 | 典型用途 |
| :--- | :--- | :--- | :--- |
| `--system` | `/etc/gitconfig` | 整台主机的所有用户 | 运维预置全局代理、统一换行符策略 |
| `--global` | `~/.gitconfig` 或 `~/.config/git/config` | 当前登录用户的所有仓库 | 默认身份、默认分支名、别名、编辑器 |
| `--local` | `<仓库>/.git/config` | 仅当前单个仓库（默认层级） | 覆盖公司/开源项目的专属邮箱、远程地址 |
| `--worktree` | `.git/config.worktree` | 多工作树场景下的单一工作树 | 稀疏检出（sparse-checkout）等独立设置 |

当同一配置项在多个层级同时存在时，**更靠近仓库的层级生效**（`worktree > local > global > system`）。

## 核心配置与身份审计命令

首次在新机器上使用 Git，建议一次性完成身份、默认分支名与基础安全选项配置：

```bash
# 1. 配置全局默认身份
git config --global user.name "Zhang Wei"
git config --global user.email "zhangwei@example.com"

# 2. 将新仓库默认主分支统一设为 main（替代早期 master）
git config --global init.defaultBranch main

# 3. 开启彩色输出与安全换行处理（Linux/macOS 推荐 input）
git config --global color.ui auto
git config --global core.autocrlf input
```

当你在多项目之间切换或怀疑配置冲突时，不要仅靠肉眼翻文件，直接用 `--show-origin` 与 `--show-scope` 精准审计每一项配置的真实来源：

```bash
git config --list --show-scope --show-origin
```

典型输出如下（清晰展示每条配置来自哪一个层级和具体文件）：

```text
system  file:/etc/gitconfig             credential.helper=manager
global  file:/home/dev/.gitconfig       user.name=Zhang Wei
global  file:/home/dev/.gitconfig       user.email=zhangwei@example.com
global  file:/home/dev/.gitconfig       init.defaultbranch=main
local   file:.git/config                user.email=zhangwei@corp.internal
local   file:.git/config                remote.origin.url=git@gitlab.corp.internal:core/payment.git
```

如果只想确认某一个键最终生效的值，可以单独查询：

```bash
git config --get --show-origin user.email
```

```text
file:.git/config        zhangwei@corp.internal
```

## 企业多身份隔离最佳实践：`includeIf`

如果同一台电脑既要维护个人 GitHub 开源项目，又要提交公司内网 GitLab 代码，为每个仓库手动设置 `--local` 极易遗漏。现代 Git 支持在 `~/.gitconfig` 中使用条件包含（`includeIf`），按目录自动切换身份与签名密钥：

```ini
# ~/.gitconfig
[user]
    name = Zhang Wei
    email = zhangwei.oss@gmail.com

# 只要仓库位于 ~/work/ 目录下，自动加载公司配置覆盖全局身份
[includeIf "gitdir:~/work/"]
    path = ~/.gitconfig-work
```

```ini
# ~/.gitconfig-work
[user]
    name = Zhang Wei (Corp)
    email = zhangwei@corp.internal
[commit]
    gpgsign = true
```

> 💡 **验证技巧**：进入任意 `~/work/demo` 仓库后执行 `git config --show-origin user.email`，即可确认是否已自动命中 `~/.gitconfig-work`。注意路径末尾必须带斜杠 `/` 才会匹配子目录。

## 常见团队反模式与避坑

> ⚠️ **反模式 1：在公司电脑用私人邮箱提交内网代码**
> 仅配置 `--global` 为私人邮箱而不做目录隔离，会导致内网仓库的 Commit 无法关联企业账号，轻则触发 Pre-receive Hook 拦截推送，重则在安全合规审计中出现“未知外部贡献者”。

> ❌ **反模式 2：在 CI/CD 或共享跳板机上修改 `--global`**
> 共享账户上写 `--global` 会污染其他脚本或同事的提交记录。自动化流水线或临时覆盖单次提交身份时，应优先使用 `--local` 或通过单次参数注入：`git -c user.name="CI Bot" -c user.email="ci@corp.internal" commit -m "chore: bump version"`。
