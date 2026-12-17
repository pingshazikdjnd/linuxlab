> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`，直接执行会提示 `not found`。本关深入拆解 Git 分支为何只需毫秒级创建与切换（`HEAD` 与 `refs/heads/` 指针机制），并演示现代 `git switch` / `git branch` 的标准工程工作流，建议同步在本地终端实操。

## 分支的底层真相：仅仅是一个 41 字节的文件

在 SVN 等早期工具中，创建一个分支意味着拷贝整个项目目录树，既慢又占空间；而在 Git 中，**分支本质上只是一个存储在 `.git/refs/heads/<分支名>` 中的纯文本文件，里面只写着一个 40 位 Commit 哈希加 1 个换行符（共 41 字节）**。

```text
                ┌── refs/heads/main         (4f8a91c)
C1 ◀── C2 ◀── C3 ◀── C4
                      ▲
                      └── refs/heads/feat/oauth  ◀── HEAD (ref: refs/heads/feat/oauth)
```

- **普通分支指针**：例如 `.git/refs/heads/main`，指向该分支最新的一次 Commit。每做一次新提交，Git 只需把该文件里的哈希改写为新 Commit 的哈希。
- **`HEAD` 符号引用**：`.git/HEAD` 通常并不直接保存哈希，而是写着 `ref: refs/heads/main`，表明“当前工作区正站在哪个分支上”。

直接读取底层文件即可印证这一点：

```bash
cat .git/HEAD
cat .git/refs/heads/main
```

```text
ref: refs/heads/main
4f8a91c8b30e9a2d5f1c7e4a6b8d90f123456789
```

## 为什么现代 Git 推荐 `git switch` 而非 `git checkout`

老版本教程广泛使用 `git checkout`，但它身兼数职：既能切分支、建分支，又能直接覆盖丢弃工作区文件修改（`git checkout -- file`），一旦分支名与文件名冲突极易造成代码丢失。从 Git 2.23 起，官方将职责清晰拆分为两条命令：
- **`git switch`**：专职创建与切换分支。
- **`git restore`**：专职恢复工作区或暂存区文件。

### 日常分支创建、查看与切换标准流程

```bash
# 1. 查看本地与远程分支及其最后一次提交、上游跟踪状态
git branch -vv

# 2. 基于当前 HEAD 创建并切换到新功能分支（替代 git checkout -b）
git switch -c feat/oauth-login

# 3. 基于指定的远程基线（如 origin/main）创建新分支
git switch -c hotfix/timeout origin/main

# 4. 切回上一个所在分支（极高频提效技巧）
git switch -
```

典型输出如下：

```text
$ git branch -vv
* feat/oauth-login 7d3e21a [origin/feat/oauth-login] feat(auth): 新增 OAuth2 回调校验
  main             4f8a91c [origin/main] chore: init project

$ git switch -
Switched to branch 'main'
```

### 安全删除分支：`-d` 与 `-D` 的红线

功能合并上线后应及时清理旧分支，避免仓库分支爆炸：

```bash
# 安全删除：仅当分支提交已完全合并到上游或当前分支时才允许删除
git branch -d feat/oauth-login

# 强制删除：即使存在未合并提交也强行删掉指针（慎用！仅确认废弃实验代码时使用）
git branch -D exp/abandoned-idea
```

当分支尚未合并时，`-d` 会主动拦截保护你的劳动成果：

```text
error: The branch 'feat/oauth-login' is not fully merged.
If you are sure you want to delete it, run 'git branch -D feat/oauth-login'.
```

## 理解并安全处理“游离头指针（Detached HEAD）”

当你直接切换到一个具体的 Commit 哈希、Tag 标签或远程跟踪分支（而非本地分支名）时，`HEAD` 不再指向 `refs/heads/*`，而是直接写入了 40 位 Commit 哈希，这就是**游离头指针（Detached HEAD）**状态：

```bash
git switch --detach v1.2.0
```

```text
HEAD is now at 9c1b4e2 release: v1.2.0
```

此时如果你继续提交代码，新 Commit 没有任何分支指针引用它；一旦你再切回 `main`，这些新 Commit 就会变成悬空提交（Dangling Commits），失去直接入口。

> ✅ **正确抢救方式**：在 Detached HEAD 下做了有价值的提交，切走前立刻执行 `git switch -c fix/from-v1.2`，就会在当前 `HEAD` 位置挂上一条全新的本地分支指针，提交分毫不丢。

## 切换分支时的未提交改动处理：`git stash`

当你在 `feat/a` 改到一半需要紧急切去 `hotfix/b` 修线上 Bug 时，如果目标分支与当前未提交改动存在重叠，Git 会拒绝切换以防覆盖：

```bash
# 1. 暂存当前未提交修改（含未跟踪文件 -u，并写清备注 -m）
git stash push -u -m "wip: oauth token parser half done"

# 2. 查看储藏栈列表
git stash list

# 3. 切回原分支后恢复现场并删除该条储藏记录
git switch feat/a
git stash pop
```

```text
$ git stash list
stash@{0}: On feat/oauth-login: wip: oauth token parser half done
```

## 常见反模式与避坑

> ⚠️ **反模式 1：长期在 `main` 分支直接开发并堆积几十个未推送提交**
> 主干 `main` 应始终保持可随时发布（Deployable）状态。所有功能开发、缺陷修复都应从最新 `main` 拉出短生命周期分支（如 `feat/*`、`fix/*`、`hotfix/*`），通过 PR/MR 评审与 CI 检查后再合入。

> ❌ **反模式 2：不加 `-m` 就堆叠十几个 `git stash`**
> 一周后看到一堆匿名 `WIP on main` 完全不敢 `pop`。如果工作需要跨天暂停，宁可在特性分支提交一个 `wip: ...` 临时提交（合并前再用交互式整理），或用 `git worktree add ../repo-hotfix hotfix/urgent` 直接开辟独立工作树目录并行修 Bug，彻底省去反复切分支与重新编译依赖的开销。
