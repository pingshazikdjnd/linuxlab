## 初始化仓库的本质：从普通目录到内容寻址文件系统

在执行 `git init` 之前，项目文件夹只是一堆普通文件；执行 `git init` 后，Git 在当前目录下创建了一个隐藏的 `.git/` 目录。**整个仓库的历史、分支、配置与版本对象全部封装在 `.git/` 内部**——工作目录中其余文件只是某个版本检出后的“投影”。

```bash
mkdir -p ~/projects/order-service && cd ~/projects/order-service
git init -b main
```

典型输出如下：

```text
Initialized empty Git repository in /home/dev/projects/order-service/.git/
```

> 💡 **提示**：使用 `git init -b main` 可以显式指定初始分支名称，避免不同 Git 版本（旧版默认 `master`，新版常配 `main`）产生歧义。

如果是在服务器端搭建仅用于协作推送、不包含工作区文件的中央仓库（例如自建 SSH Git 服务），应创建**裸仓库（Bare Repository）**：

```bash
git init --bare /srv/git/order-service.git
```

裸仓库直接把原本 `.git/` 里的元数据平铺在顶层目录，不允许直接在其目录内编辑代码，因此不会出现远程推送时覆盖服务端工作区的冲突。

## 解剖 `.git/` 目录内部结构

初始化完成后，查看 `.git/` 目录的骨架：

```bash
ls -la .git
```

```text
total 36
drwxr-xr-x 7 dev dev 4096 Dec 17 10:00 .
drwxr-xr-x 3 dev dev 4096 Dec 17 10:00 ..
-rw-r--r-- 1 dev dev   21 Dec 17 10:00 HEAD
-rw-r--r-- 1 dev dev   92 Dec 17 10:00 config
-rw-r--r-- 1 dev dev   73 Dec 17 10:00 description
drwxr-xr-x 2 dev dev 4096 Dec 17 10:00 hooks
drwxr-xr-x 2 dev dev 4096 Dec 17 10:00 info
drwxr-xr-x 2 dev dev 4096 Dec 17 10:00 objects
drwxr-xr-x 2 dev dev 4096 Dec 17 10:00 refs
```

每一个核心文件与子目录都承担着明确职责：

| 路径 | 角色说明 | 关键细节 |
| :--- | :--- | :--- |
| `.git/HEAD` | 当前检出的符号引用 | 新仓库初始内容为 `ref: refs/heads/main`（此时 `main` 尚未诞生，称作 unborn branch） |
| `.git/objects/` | **对象数据库（ODB）** | 按哈希前 2 位分目录存储 `blob`、`tree`、`commit`、`tag` 四类 zlib 压缩对象 |
| `.git/refs/` | 引用指针目录 | `heads/` 存本地分支，`tags/` 存标签，`remotes/` 存远程跟踪分支 |
| `.git/index` | 暂存区二进制索引 | 初次 `git add` 后生成，记录文件路径、权限、mtime、inode 及对应 `blob` 哈希 |
| `.git/config` | 仓库本地配置 | 对应 `git config --local`，保存 `remote` 地址、分支跟踪关系等 |
| `.git/info/exclude` | 本地私有忽略规则 | 语法与 `.gitignore` 相同，但不会被提交到仓库，适合屏蔽个人 IDE 临时文件 |
| `.git/hooks/` | 生命周期钩子脚本 | 如 `pre-commit`、`commit-msg`、`pre-push`，去掉 `.sample` 后缀并赋予 `+x` 即可生效 |

你可以立刻查看 `HEAD` 和 `config` 的真实内容：

```bash
cat .git/HEAD
cat .git/config
```

```text
ref: refs/heads/main
[core]
	repositoryformatversion = 0
	filemode = true
	bare = false
	logallrefupdates = true
```

其中 `logallrefupdates = true` 是后续能用 `git reflog` 抢救误删提交的底层开关——它让 Git 自动在 `.git/logs/` 下记录每一次引用移动。

## `.gitignore` 规则与初始化必做动作

仓库刚初始化完、尚未执行第一次提交前，就应立即编写 `.gitignore`，防止构建产物、依赖目录与敏感凭据混入对象库：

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

如果发现某个文件被意外忽略或没有按预期被忽略，可以用 `check-ignore` 溯源命中的具体规则行：

```bash
git check-ignore -v dist/app.js .env
```

```text
.gitignore:3:dist/      dist/app.js
.gitignore:7:.env       .env
```

## 常见误区与生产避坑

> ⚠️ **避坑 1：在父目录（如 `$HOME`）误执行 `git init`**
> 如果不小心在用户家目录运行了 `git init`，所有子目录都会被当成同一个大仓库，甚至把桌面、缓存和密钥纳入 `git status`。修复方法很简单：确认在目标目录（而非业务项目内）后，删除误建的 `~/.git` 目录即可，它不会删除你的普通文件。

> ❌ **避坑 2：以为 `.gitignore` 能自动移除已提交的密钥文件**
> `.gitignore` **只对未跟踪（Untracked）文件生效**。一旦 `.env` 或私钥曾经被 `git add && git commit` 提交过，再写入 `.gitignore` 并不会停止跟踪，更不会从 `.git/objects/` 历史中抹除。必须先执行 `git rm --cached .env` 解除跟踪，并对已泄露密钥立即轮换（Rotate），再按需用 `git filter-repo` 清理历史。
