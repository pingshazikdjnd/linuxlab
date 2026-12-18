> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关聚焦配置作用域、多身份隔离与 `.git/` 内部结构，建议在本地终端同步对照验证。

## 从一次被拦截的发版推送说起

周五临近发版，你在公司电脑修完线上 Bug 后执行 `git push`，却被内网 GitLab 的 `pre-receive` Hook 当场拦下：`Committer email 'dev.oss@gmail.com' is not registered in corp.internal`。原因往往不是账号权限坏了，而是你上周在个人开源项目里改过 `--global` 邮箱，却忘了为公司代码目录做身份隔离。

在分布式版本控制系统中，每一次 Commit 都会把**作者**（Author）与**提交者**（Committer）的姓名、邮箱和时间戳直接纳入哈希计算并永久写入历史。这既是代码溯源与安全审计的凭据，也是托管平台关联账号和校验 GPG/SSH 签名的前提。

## 配置分层覆盖机制（Scope Precedence）

Git 按四个层级逐层加载配置，**越贴近当前仓库的层级优先级越高**：

~~~text
  优先级低 ──────────────────────────────────────────────────────────▶ 优先级高

  [ --system ]        ──▶  [ --global ]         ──▶  [ --local ]       ──▶  [ --worktree ]
  /etc/gitconfig           ~/.gitconfig              .git/config            .git/config.worktree
  主机全部用户共享          当前用户全部仓库           仅当前单个仓库          多工作树单一工作区
                              └─ includeIf 按目录条件覆盖
~~~

| 层级参数 | 存储路径 | 作用范围 | 典型用途 |
| :--- | :--- | :--- | :--- |
| `--system` | `/etc/gitconfig` | 整台主机的所有用户 | 运维预置全局代理、统一换行策略 |
| `--global` | `~/.gitconfig` 或 `~/.config/git/config` | 当前登录用户的全部仓库 | 默认身份、默认主分支名、编辑器、别名 |
| `--local` | `<仓库>/.git/config` | 仅当前单个仓库（默认） | 覆盖专属邮箱、远端地址、上游跟踪关系 |
| `--worktree` | `.git/config.worktree` | 单一工作树（需开启 `extensions.worktreeConfig`） | 稀疏检出（`sparse-checkout`）等独立开关 |

## 核心配置与身份审计命令

新机器上手 Git，建议一次性补齐身份、默认主分支与跨平台换行符基线：

```bash
# 1. 配置全局默认身份
git config --global user.name "Zhang Wei"
git config --global user.email "zhangwei@example.com"

# 2. 将新仓库默认主分支统一设为 main
git config --global init.defaultBranch main

# 3. 开启彩色输出与安全换行处理（Linux/macOS 推荐 input，防止 CRLF 混入）
git config --global color.ui auto
git config --global core.autocrlf input
```

遇到配置冲突或邮箱被 Hook 拦截时，不要盲翻配置文件，直接用 `--show-scope --show-origin` 一键溯源每一项配置的真实落盘位置：

```bash
git config --list --show-scope --show-origin
```

~~~text
system  file:/etc/gitconfig             credential.helper=manager
global  file:/home/dev/.gitconfig       user.name=Zhang Wei
global  file:/home/dev/.gitconfig       user.email=zhangwei@example.com
global  file:/home/dev/.gitconfig       init.defaultbranch=main
local   file:.git/config                user.email=zhangwei@corp.internal
local   file:.git/config                remote.origin.url=git@gitlab.corp.internal:core/payment.git
~~~

若只想确认单个配置键最终生效的值与出处：

```bash
git config --get --show-origin user.email
```

~~~text
file:.git/config        zhangwei@corp.internal
~~~

## 企业多身份隔离最佳实践：`includeIf`

同一台开发机既维护个人开源仓库、又提交公司内网代码时，给每个新克隆的仓库手工执行 `--local` 早晚会漏。现代 Git 支持在 `~/.gitconfig` 中通过 **`includeIf`** 按目录路径自动切换整套身份与签名策略：

```ini
# ~/.gitconfig（默认走个人开源身份）
[user]
    name = Zhang Wei
    email = zhangwei.oss@gmail.com

# 只要仓库位于 ~/work/ 目录下，自动加载公司配置覆盖全局值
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

> 💡 **验证要点**：进入任意 `~/work/payment-api` 目录执行 `git config --show-origin user.email`，应直接命中 `~/.gitconfig-work`。注意 `gitdir:` 路径末尾必须带斜杠 `/` 才会递归匹配子目录。

## 高危反模式与生产避坑

> ❌ **高危反模式：在 CI/CD Runner 或共享跳板机上改写 `--global`**
> 共享账户一旦写入 `--global`，会悄无声息污染同一台机器上其他脚本或同事的提交身份。自动化流水线或单次临时覆盖身份，应使用 `--local` 或单条命令级注入：`git -c user.name="CI Bot" -c user.email="ci@corp.internal" commit -m "chore: bump version"`。

> ⚠️ **生产避坑：依赖人工记忆为公司仓库单独设 `--local`**
> 只要你在 `~/work/` 之外裸克隆一个新仓库，就会立刻回落到私人邮箱，轻则被服务端 Hook 拒推，重则在合规审计中留下“未知外部提交者”。把工作仓库全部收敛到统一目录并配好 `includeIf`，才能实现一劳永逸的零失误隔离。

> 🧠 **核心直觉**：Git 的身份不是登录态，而是由 `system < global < local < worktree` 四层文件逐级覆盖算出的最终值，用 `includeIf` 按目录隔离才是多项目零事故的根治方案。
