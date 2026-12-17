> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`，也不具备外部网络连接。本关深入拆解 `fetch`、`pull`、`push` 在三棵树与远程跟踪指针上的真实行为，重点讲清为何团队严禁裸敲 `git push --force`，以及如何用 `--force-with-lease` 安全同步。

## 彻底厘清 `git fetch` 与 `git pull`

理解本地同步的第一步，是记住一个恒等式：

```text
git pull  ===  git fetch（拉取远端对象并更新 origin/* 指针）  +  git merge（或 git rebase）
```

两者的核心差异在于**是否立刻修改你的本地分支与工作区**：

| 命令 | 更新 `refs/remotes/origin/*` | 修改当前本地分支与工作区 | 适用场景 |
| :--- | :---: | :---: | :--- |
| `git fetch --prune` | 是 | **否（绝对安全、只读审查）** | 拉取最新远端快照，先看差异再决定怎么合 |
| `git pull --ff-only` | 是 | 仅在可快进时移动指针 | 主干日常同步，若存在分叉则主动中止不产生意外 Merge |
| `git pull --rebase` | 是 | 将本地未推送提交变基到远端最新提交之上 | 个人特性分支同步远端更新，保持提交线干净 |

### 推荐的安全拉取审查流

在大型团队协作中，直接 `git pull` 往往会突然把一堆冲突砸进你的工作区。更稳健的做法是先 `fetch` 审查再整合：

```bash
# 1. 拉取远端最新对象并清理远端已删除的失效跟踪分支
git fetch origin --prune

# 2. 查看远端比本地多出了哪些提交（左本地、右远端）
git log --oneline main..origin/main

# 3. 确认无意外后，以仅快进模式推进本地主干
git merge --ff-only origin/main
```

```text
$ git fetch origin --prune
remote: Enumerating objects: 14, done.
remote: Counting objects: 100% (14/14), done.
remote: Compressing objects: 100% (8/8), done.
Unpacking objects: 100% (9/9), 2.41 KiB | 1.20 MiB/s, done.
From github.com:org/payment-service
   4f8a91c..a2d90e3  main       -> origin/main
 - [deleted]         (none)     -> origin/feat/legacy-sdk

$ git log --oneline main..origin/main
a2d90e3 fix(order): 修复并发扣减库存的死锁重试
91c4f0b docs: 更新接口限流阈值说明
```

建议将 `--ff-only` 设为全局默认策略，防止 `git pull` 在你不知情时制造丑陋的反向合并提交：

```bash
git config --global pull.ff only
```

## 推送机制与常见 `[rejected] (fetch first)` 解析

### 1. 首次推送新分支并建立上游跟踪

新创建的本地特性分支第一次推送时，加上 `-u`（`--set-upstream`）即可自动在 `.git/config` 中写入上游跟踪映射：

```bash
git push -u origin feat/oauth-login
```

```text
Enumerating objects: 9, done.
Counting objects: 100% (9/9), done.
Delta compression using up to 8 threads
Compressing objects: 100% (5/5), done.
Writing objects: 100% (6/6), 1.82 KiB | 1.82 MiB/s, done.
Total 6 (delta 2), reused 0 (delta 0)
To github.com:org/payment-service.git
 * [new branch]      feat/oauth-login -> feat/oauth-login
branch 'feat/oauth-login' set up to track 'origin/feat/oauth-login'.
```

> 💡 **Tag 推送注意**：`git push` 默认**不会**推送本地打的标签（Tag）。发布版本时应显式推送单个标签：`git push origin v1.4.0`，尽量避免 `git push --tags` 把本地临时实验标签一并推上去。

### 2. 读懂推送被拒（Non-Fast-Forward）

当你推送时看到以下报错，说明**远端分支已经向前推进了你本地没有的提交**，Git 服务端拒绝了直接覆盖：

```text
 ! [rejected]        feat/oauth-login -> feat/oauth-login (fetch first)
error: failed to push some refs to 'github.com:org/payment-service.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: the same ref.
```

此时正确姿势是先 `git fetch origin`，判断原因：
- 如果是同事推送了新提交：执行 `git pull --rebase origin feat/oauth-login`（或 `git merge origin/feat/oauth-login`）整合后再正常 `git push`。
- 如果是你自己在个人 PR 分支上刚刚做过 `git rebase main` 或 `git commit --amend` 主动重写了历史：则必须使用**带租约保护的安全强制推送**。

## 生产安全规范：用 `--force-with-lease` 彻底替代 `--force`

裸用 `git push -f`（`--force`）会**无条件抹除远端分支上的所有新提交**。如果就在你 `rebase` 的 3 分钟内，同事或 CI 机器人往同一分支推了一个修复提交，`-f` 会直接把对方的心血从远端覆盖蒸发！

`--force-with-lease` 相当于分布式系统中的 **CAS（Compare-And-Swap 乐观锁）**：推送前它会核对“远端当前实际指向的 Commit 哈希”是否与你本地缓存的 `origin/<branch>` 一致——若有人抢先推送过新提交，推送会被安全拦截：

```bash
# 推荐：结合 --force-if-includes（Git 2.30+），双重校验你确实看过远端最新提交
git push --force-with-lease --force-if-includes origin feat/oauth-login
```

当远端被他人推进时，它会立刻触发保护机制拒绝覆盖：

```text
To github.com:org/payment-service.git
 ! [rejected]        feat/oauth-login -> feat/oauth-login (stale info)
error: failed to push some refs to 'github.com:org/payment-service.git'
```

## 团队协作反模式与避坑

> ❌ **反模式 1：对 `main` / `release/*` 等公共主干执行任何形式的强推**
> 哪怕带了 `--force-with-lease`，也**绝不允许**强推受保护的主干分支。企业仓库应在 GitHub/GitLab 后台开启 Branch Protection Rules（禁止 Force Push、禁止直接删除、强制要求 PR 审查与 CI 通过）。

> ⚠️ **反模式 2：执行 `git fetch` 后紧接着盲敲 `--force-with-lease`**
> 如果你的 IDE 后台定时自动执行了 `git fetch`，本地 `origin/feat` 指针已被静默更新，此时单纯 `--force-with-lease` 仍可能误认为你“已知晓”远端更新而强推成功。这正是上面推荐同时加上 `--force-if-includes` 的原因——它会额外验证远端最新提交确实曾进入过你本地的 `reflog`。
