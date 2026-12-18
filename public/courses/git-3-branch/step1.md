> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关拆解分支指针与 `HEAD` 机制，示范 `git switch` 与现场隔离，建议在本地终端同步对照。

## 从一次“切分支带进脏改动”的乌龙说起

你在 `feat/oauth-login` 上改了半截登录校验，线上突然告警支付回调超时，需要立刻切到 `hotfix/callback` 修 Bug。如果你顺手执行切换：当未提交改动与目标分支刚好不冲突时，Git 会把这半截脏改动**静默带进热修复分支**，一不留神就跟着 `hotfix` 一起推上了生产；若文件有重叠，Git 则会直接拦截报错把你卡在原地。

想彻底摆脱切分支时的焦虑，必须先看清 Git 分支在磁盘上的真实长相——以及它与工作区之间的边界。

## 分支的底层真相：仅仅是一个 41 字节的文件

在 SVN 等早期工具中，建分支意味着复制整棵项目目录树；而在 Git 中，**分支只是一个存放在 `.git/refs/heads/<分支名>` 里的纯文本文件，内容只有 40 位 Commit 哈希加 1 个换行符（共 41 字节）**。

~~~text
  正常附着状态（Attached HEAD）:
                                    ┌── refs/heads/main (4f8a91c)
    C1 ◀── C2 ◀── C3 ◀── C4
                          ▲
                          └── refs/heads/feat/oauth ◀── HEAD (ref: refs/heads/feat/oauth)

  游离头指针状态（Detached HEAD，直接切到 Tag 或 Commit 哈希）:
    C1 ◀── C2 (v1.2.0) ◀── C3 (main)
            ▲
            └── HEAD 直接写入 9c1b4e2...（无任何分支指针跟进新提交！）
~~~

- **本地分支指针**：例如 `.git/refs/heads/main`，指向该分支最新提交；每新增一次 Commit，Git 只需把这 41 字节改写为新哈希。
- **`HEAD` 符号引用**：`.git/HEAD` 默认写入 `ref: refs/heads/<分支名>`，声明“当前工作区正站在哪条分支上”。

直接读取底层文件即可亲眼印证：

```bash
cat .git/HEAD
cat .git/refs/heads/main
```

~~~text
ref: refs/heads/main
4f8a91c8b30e9a2d5f1c7e4a6b8d90f123456789
~~~

## 为什么现代 Git 推荐 `git switch` 而非 `git checkout`

老教程里无处不在的 `git checkout` 身兼数职：既能切分支，又能直接覆写丢弃工作区文件（`git checkout -- file`），一旦分支名与文件名撞车极易误毁未提交代码。从 Git 2.23 起，官方已将职责明确拆分为两条专职命令：

- **`git switch`**：专职创建与切换分支，绝不误删工作区普通文件。
- **`git restore`**：专职恢复工作区或暂存区文件。

### 日常分支查看、创建与切换流程

```bash
# 1. 查看本地分支、最新提交及上游远程跟踪关系
git branch -vv

# 2. 基于当前 HEAD 创建并切换到新功能分支（替代 git checkout -b）
git switch -c feat/oauth-login

# 3. 基于远程最新基线创建热修复分支
git switch -c hotfix/callback origin/main

# 4. 在最近两个分支间一键往返切换
git switch -
```

~~~text
$ git branch -vv
* feat/oauth-login 7d3e21a [origin/feat/oauth-login] feat(auth): 新增 OAuth2 回调校验
  main             4f8a91c [origin/main] chore: init project

$ git switch -
Switched to branch 'main'
~~~

### 安全删除分支：`-d` 与 `-D` 的保护红线

功能合入主干后应及时清理过期分支，防止仓库指针泛滥：

```bash
# 安全删除：仅当该分支提交已全部合入上游或当前分支时才允许删
git branch -d feat/oauth-login

# 强制删除：无视未合并提交强行删掉指针（仅确认彻底废弃实验代码时使用）
git branch -D exp/abandoned-idea
```

若分支仍含未合并心血，`-d` 会主动拦下：

~~~text
error: The branch 'feat/oauth-login' is not fully merged.
If you are sure you want to delete it, run 'git branch -D feat/oauth-login'.
~~~

## 安全处理“游离头指针（Detached HEAD）”

当你用 `git switch --detach v1.2.0` 直接检出某个 Tag 或具体 Commit 哈希时，`HEAD` 不再指向 `refs/heads/*`，而是直接写入 40 位哈希进入 **Detached HEAD** 状态：

```bash
git switch --detach v1.2.0
```

~~~text
HEAD is now at 9c1b4e2 release: v1.2.0
~~~

此时若继续提交，新 Commit 没有任何分支指针挂载它；一旦切回 `main`，这些提交就会变成悬空提交（Dangling Commits）。

> ✅ **正确抢救方式**：在 Detached HEAD 下产生了有价值的提交，切走前立刻执行 `git switch -c fix/from-v1.2`，就会在当前 `HEAD` 处挂上一条全新本地分支，提交分毫不丢。

## 切分支前如何干净隔离未提交改动：`stash` 与 `worktree`

遇到开头那种“手头改到一半、紧急要切分支修 Bug”的场景，切忌带着脏工作区硬切：

```bash
# 1. 将当前未提交改动（含未跟踪文件 -u）压入储藏栈并写明备注
git stash push -u -m "wip: oauth token parser half done"

# 2. 查看储藏栈列表
git stash list

# 3. 紧急修复完切回原分支，弹出恢复现场
git switch feat/oauth-login
git stash pop
```

~~~text
$ git stash list
stash@{0}: On feat/oauth-login: wip: oauth token parser half done
~~~

如果项目编译耗时长、或需要同时对照两个分支的代码，用 **`git worktree`** 直接在旁路目录检出第二份独立工作树，比反复 `stash` 高效得多：

```bash
# 共享同一份 .git 对象库，在相邻目录独立检出 hotfix 分支并行开发
git worktree add ../repo-hotfix -b hotfix/callback origin/main

# 修完推送后清理临时工作树
git worktree remove ../repo-hotfix
```

## 高危反模式与生产避坑

> ❌ **高危反模式：带着未提交的半成品改动直接切分支修线上 Bug**
> Git 在无冲突时会把工作区和暂存区的脏改动原样带到目标分支，极易在 `hotfix` 提交时把未完成的新功能夹带上线。切分支前先看 `git status -sb`，有未提交改动就用 `git stash push -u -m` 收纳，或直接开 `git worktree` 物理隔离。

> ⚠️ **生产避坑：不写 `-m` 就堆叠十几个匿名 `git stash`，或长期在 `main` 上裸写代码**
> 一周后面对一排 `WIP on main` 谁都不敢 `pop`。主干 `main` 必须始终保持可随时发布状态，任何变更都应拉出短生命周期分支；跨天暂停的工作宁可在私有特性分支做一次 `wip:` 临时提交（合入前再整理），也别把重要逻辑埋进无名储藏栈。

> 🧠 **核心直觉**：Git 分支只是 41 字节的可移动书签，而工作区只有一份；看懂 `HEAD → refs/heads/*` 与工作区的解耦关系，就能用 `switch`、`stash` 和 `worktree` 零风险并行切换。

<details class="micro-quiz">
<summary>🤔 现场微思考：你在 <code>feat/pay</code> 上修改了 <code>README.md</code>（未暂存），直接执行 <code>git switch main</code> 居然没有报错就切过去了，这是为什么？此时 <code>README.md</code> 的改动去了哪里？</summary>

因为 `feat/pay` 和 `main` 两个分支上的 `README.md` 基线版本完全一致，切分支不会覆盖你在工作区做的修改，Git 便放行了切换——但**那份未提交改动被原封不动带进了 `main` 的工作区**！如果此时你在 `main` 上顺手执行 `git add . && git commit`，就会把本属于 `feat/pay` 的半成品误提交进主干。

</details>
