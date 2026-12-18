## 从一次“补写 `.gitignore` 却仍泄露密钥”的事故说起

一位新同学不小心把含数据库密码的 `.env` 提交进了仓库，惊慌之下立刻在 `.gitignore` 里加上 `.env` 并再次提交，以为已经高枕无忧。结果次日安全扫描仍然从仓库历史里直接提取出了明文密码——因为很多人从未打开看过 `.git/` 目录，误以为 `.gitignore` 能抹掉已经写进对象数据库的历史对象。

## `git init` 的本质：把普通目录变成内容寻址数据库

执行 `git init` 之前，项目目录只是一堆普通文件；执行之后，Git 在目录下生成了隐藏的 `.git/` 目录。**全部版本历史、分支指针、暂存索引与对象库都封装在 `.git/` 中**，工作区里肉眼可见的代码文件只是某个版本检出后的“投影”。

```bash
mkdir -p ~/projects/order-service && cd ~/projects/order-service
git init -b main
```

~~~text
Initialized empty Git repository in /home/dev/projects/order-service/.git/
~~~

> 💡 **显式指定主分支**：使用 `git init -b main` 可彻底规避新旧 Git 版本默认分支名（`master` vs `main`）不一致带来的团队脚本兼容问题。

如果是在服务器端搭建仅供团队推送拉取、不含工作区代码的中央仓库，应创建**裸仓库（Bare Repository）**：

```bash
git init --bare /srv/git/order-service.git
```

裸仓库直接将 `.git/` 的元数据平铺在顶层，内部不存在工作区文件，从根本上杜绝远程推送覆盖服务端未提交文件的冲突。

## 解剖 `.git/` 目录骨架

初始化完成后，整个仓库的底层骨架一目了然：

~~~text
.git/
├── HEAD              # 当前检出的符号引用（初始为 ref: refs/heads/main，即 unborn branch）
├── config            # 仓库本地配置（对应 git config --local）
├── index             # 暂存区二进制索引（首次 git add 后生成）
├── info/exclude      # 仅本机生效的私有忽略规则（不随代码入库）
├── hooks/            # 生命周期钩子脚本（pre-commit / commit-msg / pre-push）
├── logs/             # 引用变更日志（git reflog 抢救误删提交的底层数据源）
├── objects/          # 内容寻址对象库（blob / tree / commit / tag，zlib 压缩存储）
└── refs/
    ├── heads/        # 本地分支指针（每个分支仅 41 字节）
    ├── remotes/      # 远程跟踪分支指针
    └── tags/         # 标签指针
~~~

直接读取 `HEAD` 和 `config` 即可印证初始状态：

```bash
cat .git/HEAD
cat .git/config
```

~~~text
ref: refs/heads/main
[core]
	repositoryformatversion = 0
	filemode = true
	bare = false
	logallrefupdates = true
~~~

注意其中的 `logallrefupdates = true`：正是这个默认开关让 Git 把每一次引用移动都记入 `.git/logs/`，为后续用 `git reflog` 起死回生埋下伏笔。

## `.gitignore` 规则设计与命中溯源

仓库初始化完成、**第一次 `git add` 之前**就应先落盘 `.gitignore`，在源头阻断构建产物与敏感凭据进入对象库：

```gitignore
# 依赖与构建产物
node_modules/
dist/
*.log

# 环境变量与密钥（严禁入库）
.env
.env.local
*.pem
```

遇到某个文件“该忽略没忽略”或“不该忽略被藏了”，不要逐条肉眼排查，直接用 `git check-ignore -v` 打印命中的具体文件与规则行号：

```bash
git check-ignore -v dist/app.js .env
```

~~~text
.gitignore:3:dist/      dist/app.js
.gitignore:7:.env       .env
~~~

如果只想忽略个人专属的 IDE 配置或调试脚本，又不想污染团队共享的 `.gitignore`，把它写进 `.git/info/exclude`（或用户级 `core.excludesFile`）即可。

## 高危反模式与生产避坑

> ❌ **高危反模式：以为把已提交的 `.env` 写入 `.gitignore` 就能擦除泄露**
> `.gitignore` **只对未跟踪（Untracked）文件生效**。一旦密钥曾经执行过 `git add && git commit`，它对应的 `blob` 对象就已永久封存在 `.git/objects/` 中。补救必须走完整三步：先立即轮换泄露密钥（最关键），再执行 `git rm --cached .env` 解除当前跟踪，必要时用 `git filter-repo` 重写并清理远端历史。

> ⚠️ **生产避坑：在用户家目录（`$HOME`）误执行 `git init`**
> 一旦在 `$HOME` 下误建 `.git/`，家目录下所有无关文件与嵌套项目都会被卷进同一个超级仓库，导致 `git status` 卡死甚至误提交桌面和 `~/.ssh` 文件。确认当前不在业务项目目录后，直接删除误建的 `~/.git` 即可恢复原状（不会删除任何普通业务文件）。

> 🧠 **核心直觉**：工作目录只是投影，`.git/` 才是仓库全部本体；忽略规则必须在文件首次进入 `.git/objects/` 之前生效，亡羊补牢永远拦不住历史对象。

<details class="micro-quiz">
<summary>🤔 现场微思考：误提交 <code>.env</code> 后，同事先把它加入 <code>.gitignore</code>，又执行 <code>git rm --cached .env &amp;&amp; git commit</code> 并推送到 GitHub，此时仓库还安全吗？</summary>

**依然不安全！** `git rm --cached .env` 只是把 `.env` 从**最新一次提交的文件树**中移除了，但包含明文密钥的原始 `blob` 对象和历史 Commit 依然完整保存在 `.git/objects/` 与远端历史里，任何人执行 `git log -p -- .env` 就能秒级还原全部密码。真正有效的止损第一步永远是**立即吊销并轮换已泄露密钥**，其次才考虑用 `git filter-repo` 彻底清理历史并通知所有协作者重新克隆。

</details>
