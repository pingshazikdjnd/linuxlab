> 📖 **阅读与对照模式**：沙盒未内置 `git` 且无外网，本关拆解 `fetch`/`pull`/`push` 边界与安全强推红线，建议结合本地仓库对照。

## 从一次 `git push --force` 覆盖同事代码的事故说起

你在多人协作的特性分支刚做完 `git rebase main`，准备更新 PR 时顺手敲下 `git push -f`。屏幕瞬间提示 forced update——你松了口气，却不知道 3 分钟前同事刚往同一条分支推了一个边界修复提交，而那条 `-f` 已经毫不留情地把对方的代码从远端彻底抹平。

多人协作中大部分丢代码事故，根源都出在把 `fetch`/`pull` 混为一谈、以及在推送被拒后条件反射地敲出 `--force`。

## 彻底厘清 `git fetch`、`git pull` 与 `git push`

掌握远程同步的第一步，是看清三条命令分别触碰了哪几层指针：

~~~text
  [ 本地工作区 + 本地分支 ]         [ 本地远程跟踪书签 ]          [ 远端 Git 服务器 ]
     main (refs/heads)    ◀─(2)─  origin/main (refs/remotes)  ◀─(1)─  origin: main
                          merge/rebase                        git fetch (只读安全!)
     └─────────────── git pull === (1) git fetch + (2) git merge/rebase ──────────┘

     main (refs/heads)    ────── git push（仅允许快进追加）─────▶      origin: main
~~~

| 命令 | 更新 `origin/*` 书签 | 改动本地分支与工作区 | 适用场景 |
| :--- | :---: | :---: | :--- |
| `git fetch --prune` | 是 | **否（绝对安全、只读审查）** | 拉取最新远端快照，先审差异再决定如何整合 |
| `git pull --ff-only` | 是 | 仅在可快进时前移指针 | 主干日常同步，若出现分叉立即中止，杜绝意外 Merge |
| `git pull --rebase` | 是 | 将本地未推送提交重放到远端最新提交之上 | 个人特性分支同步远端更新，保持提交线整洁 |

### 推荐的安全拉取审查流

与其直接 `git pull` 把一堆冲突突然砸进工作区，更稳健的习惯是先 `fetch` 审查再快进：

```bash
# 1. 拉取远端最新对象并清理远端已删除的失效跟踪分支
git fetch origin --prune

# 2. 查看远端比本地多出哪些提交（左本地、右远端）
git log --oneline main..origin/main

# 3. 确认无意外后，仅以快进模式推进本地主干
git merge --ff-only origin/main
```

~~~text
$ git fetch origin --prune
From github.com:org/payment-service
   4f8a91c..a2d90e3  main       -> origin/main
 - [deleted]         (none)     -> origin/feat/legacy-sdk

$ git log --oneline main..origin/main
a2d90e3 fix(order): 修复并发扣减库存的死锁重试
91c4f0b docs: 更新接口限流阈值说明
~~~

建议将 `--ff-only` 设为全局默认策略，从源头杜绝无意间制造反向合并提交：

```bash
git config --global pull.ff only
```

## 推送机制与 `[rejected] (fetch first)` 排障

### 1. 首次推送新分支并绑定上游

新建本地特性分支首次推送时，加上 `-u`（`--set-upstream`）即可自动写入上游跟踪关系：

```bash
git push -u origin feat/oauth-login
```

~~~text
To github.com:org/payment-service.git
 * [new branch]      feat/oauth-login -> feat/oauth-login
branch 'feat/oauth-login' set up to track 'origin/feat/oauth-login'.
~~~

> 💡 **Tag 推送注意**：`git push` 默认**不会**推送本地标签。发版时应显式推送单个标签：`git push origin v1.4.0`，避免 `git push --tags` 把本地临时实验标签一并推上远端。

### 2. 读懂推送被拒（Non-Fast-Forward）

推送遇到以下报错时，说明**远端已经推进了你本地没有的提交**，服务端拒绝直接覆盖：

~~~text
 ! [rejected]        feat/oauth-login -> feat/oauth-login (fetch first)
error: failed to push some refs to 'github.com:org/payment-service.git'
hint: Updates were rejected because the remote contains work that you do not have locally.
~~~

先执行 `git fetch origin` 判断原因：
- **同事推了新提交**：执行 `git pull --rebase origin feat/oauth-login`（或 `git merge`）整合后再正常 `git push`。
- **自己刚在个人 PR 分支上做过 `rebase` / `--amend` 重写了历史**：此时绝不能裸用 `-f`，必须使用带租约校验的安全强推。

## 用 `--force-with-lease` 彻底替代 `--force`

`--force-with-lease` 本质是分布式系统的 **CAS（Compare-And-Swap 乐观锁）**：推送前先比对“远端分支当前真实哈希”是否等于“你本地缓存的 `origin/<branch>` 哈希”——一旦发现中间有人抢先推过新提交，立刻熔断拦截：

~~~text
  本地缓存 origin/feat = C2        远端真实 feat = C3（同事 3 分钟前刚推！）
       │                                      │
       ▼                                      ▼
  git push --force-with-lease ──▶ 比对 C2 != C3 ──▶ ❌ 立即拒绝 (stale info)，保住同事代码！
  git push --force            ──▶ 跳过比对      ──▶ 💥 无条件覆写为本地提交，C3 直接蒸发！
~~~

```bash
# 生产推荐：同时开启 --force-if-includes（Git 2.30+），双重验证你确实整合过远端最新提交
git push --force-with-lease --force-if-includes origin feat/oauth-login
```

若远端已被他人推进，会触发安全拒绝：

~~~text
To github.com:org/payment-service.git
 ! [rejected]        feat/oauth-login -> feat/oauth-login (stale info)
error: failed to push some refs to 'github.com:org/payment-service.git'
~~~

## 高危反模式与生产避坑

> ❌ **高危反模式：对 `main` / `release/*` 等受保护主干执行任何形式的强推**
> 哪怕加上 `--force-with-lease`，也**绝不允许**强推公共主干分支。企业仓库必须在托管平台开启 Branch Protection Rules（禁止 Force Push、禁止删除、强制 PR 评审与 CI 通过）。

> ⚠️ **生产避坑：IDE 后台自动 `git fetch` 导致单纯 `--force-with-lease` 失效**
> 许多 IDE 会定时在后台静默执行 `git fetch`，把本地 `origin/feat` 指针偷偷刷新到同事刚推的 `C3`。此时单用 `--force-with-lease` 会误以为你“已见过 `C3`”而放行强推！务必搭配 **`--force-if-includes`**，强制校验远端最新提交确实曾进入你本地分支的 `reflog`。

> 🧠 **核心直觉**：`fetch` 只刷书签不碰代码，`pull --ff-only` 守住主干线性，私有分支重写历史后永远用 `--force-with-lease --force-if-includes` 给推送装上乐观锁。

<details class="micro-quiz">
<summary>🤔 现场微思考：你刚在个人特性分支执行完 <code>git rebase main</code>，如果开启了 VS Code 的后台自动拉取（<code>git.autofetch</code>），为什么只敲 <code>git push --force-with-lease</code> 依然可能覆盖同事刚推送的提交？</summary>

`--force-with-lease` 只核对“远端当前哈希是否等于你本地 `refs/remotes/origin/<branch>` 记录的哈希”。如果 IDE 后台静默跑了一次 `git fetch`，本地的 `origin/<branch>` 已经被悄无声息更新成了同事刚推的新哈希，租约比对就会误判为“一致”并允许强推覆盖。加上 **`--force-if-includes`** 后，Git 还会进一步校验该提交确实存在于你的本地 `reflog` 整合记录中，从而堵住这一盲区。

</details>
