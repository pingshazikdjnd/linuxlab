> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关划清 `reset` 三模式与 `revert` 边界，掌握 `reflog` 抢救机制，建议本地验证。

## 从一次手滑 `git reset --hard` 后的惊魂抢救说起

上线前整理本地分支，你本想用 `--soft` 把最近 3 个碎提交压成 1 个，却条件反射敲下了 `git reset --hard HEAD~5`。一瞬间，两天写完的 5 个提交从 `git log` 里彻底消失，编辑器里的代码也全部回退——绝望之际，你敲下 `git reflog`，不到 30 秒就把 5 个提交分毫不差地救了回来。

懂 Git 撤销机制的核心，是看清**三棵树的覆写边界**、**本地与公共分支的回退红线**，以及 **`.git/objects/` 与 `reflog` 的底层保命窗口**。

## 按场景选对撤销武器

撤销最怕拿错工具，把未入库的工作区代码连带清空。先对齐不同场景的标准命令：

| 你想撤销什么？ | 推荐命令 | 是否改写历史 | 数据丢失风险 |
| :--- | :--- | :---: | :---: |
| 放弃工作区未暂存改动 | `git restore <file>` | 否 | **高**（未入库代码无法靠 `reflog` 找回） |
| 将文件退回未暂存（保留代码） | `git restore --staged <file>` | 否 | 无 |
| 回退**尚未推送的本地提交** | `git reset --soft / --mixed / --hard` | **是**（移动分支指针） | `--hard` 会清空未提交改动 |
| 撤销**已推送公共分支的提交** | `git revert <commit>` | **否**（追加反向新提交） | 无 |

## 深度剖析 `git reset` 三种模式边界

`git reset <目标提交>` 的动作永远从“移动当前分支的 `HEAD` 指针”起步，三种选项决定了**继续往右覆盖到哪一棵树**：

~~~text
  [ 版本库 HEAD 指针 ]   ──▶   [ 暂存区 Index ]   ──▶   [ 工作区 Working Tree ]
           ▲                           ▲                           ▲
     --soft 止步于此             --mixed（默认）止步于此      --hard 三棵树全覆写（危险！）
    （改动留在暂存区）          （改动退回工作区未暂存）      （未提交改动直接清零）
~~~

| 模式 | `HEAD` 分支指针 | 暂存区（Index） | 工作区（Working Tree） | 典型工程用途 |
| :--- | :---: | :---: | :---: | :--- |
| `--soft` | 移动到目标提交 | **保留不变** | **保留不变** | 把最近多个未推送碎提交合并为 1 个原子提交 |
| `--mixed`（默认） | 移动到目标提交 | **重置为目标提交** | **保留不变** | 拆解一次过大的提交，按模块重新 `git add` |
| `--hard` | 移动到目标提交 | **重置为目标提交** | **强制覆写为目标提交** | 彻底丢弃废弃实验代码，强行对齐某基线 |

示例：将最近 3 个未推送的零碎提交无损压缩为一个规范提交：

```bash
# 1. 仅回退指针，3 次提交的改动完好停留在暂存区
git reset --soft HEAD~3

# 2. 核对暂存状态后重新打包为一次原子 Commit
git status -sb
git commit -m "feat(billing): 完整实现月结账单导出与校验"
```

## 公共分支铁律：已推送提交必须用 `git revert`

如果包含缺陷的提交 `C3` **已经推送到 `main` 或多人协作分支**，绝不能用 `git reset` 抹掉历史再强推。必须用 `git revert` 计算 `C3` 的逆向补丁，并在分支头部**向前追加一条新的反向提交 `C3'`**：

~~~text
  Reset（改写历史，破坏所有协作者同步）:
    本地 main:        C1 ◀── C2
    远端与同事 main:  C1 ◀── C2 ◀── C3       ← 历史撕裂！

  Revert（向前演进，对全团队安全且保留完整审计痕迹）:
    共享 main:        C1 ◀── C2 ◀── C3 ◀── C3' (Revert "C3")  ← 正常 git push！
~~~

```bash
# 1. 撤销单个普通提交（自动生成一条 Revert 新提交）
git revert 7e4c19a --no-edit

# 2. 撤销连续多个提交并合并成单条回滚提交（-n 表示暂不自动提交）
git revert -n 7e4c19a..a2d90e3
git commit -m "revert: 回滚限流改造以恢复线上可用性"

# 3. 撤销 Merge Commit（必须用 -m 指定保留哪条父线，通常 -m 1 代表主干 main）
git revert -m 1 8f3a10c
```

~~~text
[main d4e5f61] Revert "perf(rpc): 下调下游超时重试次数避免雪崩"
 1 file changed, 1 insertion(+), 1 deletion(-)
~~~

> 💡 **警惕 `revert` 合并提交的二次合入坑**：用 `revert -m 1` 回滚一条特性分支的 Merge Commit 后，Git 仍认为旧提交“已合入过主干”。日后修好 Bug 重新合并同一分支时，直接 `git merge` 会丢失曾被回滚的代码——需先对那条 `revert` 提交再做一次 `git revert <revert-hash>`（Revert the Revert），或将特性分支 `rebase` 出新哈希再合入。

## 终极后悔药：用 `git reflog` 抢救误删提交与分支

只要代码曾经执行过 **`git commit`**，对应的 Commit 对象就会继续留在 `.git/objects/` 中：默认 reflog 会保留 **30 天（不可达条目，`gc.reflogExpireUnreachable`）至 90 天（可达条目，`gc.reflogExpire`）**，待 reflog 过期脱离引用后再经 `git gc` 默认 **14 天（`gc.pruneExpire`）** 才会被真正清理。本机 `.git/logs/HEAD` 忠实记下了每一次 `HEAD` 指针跃迁：

```bash
# 查看本机 HEAD 的完整移动日志（仅存本机，不会推送到远端）
git reflog -n 8
```

~~~text
d4e5f61 (HEAD -> main) HEAD@{0}: reset: moving to HEAD~5
8f3a10c HEAD@{1}: commit: feat(billing): 完整实现月结账单导出与校验
5c2e91d HEAD@{2}: commit: test(billing): 补充边界条件测试
1b7d40a HEAD@{3}: checkout: moving from feat/oauth to main
~~~

一眼锁定误删前最后一帧 `HEAD@{1}` 对应的 `8f3a10c`，立即起死回生：

```bash
# 方案 A（推荐，零二次破坏风险）：在丢失提交原位拉起一条抢救分支
git switch -c rescue/billing 8f3a10c

# 方案 B：确认无误后直接把当前分支指针拨回 8f3a10c
git reset --hard 8f3a10c
```

## 高危反模式与生产避坑

> ❌ **高危反模式：误以为 `git reflog` 是万能保险，肆意对未提交代码用 `reset --hard`**
> **`reflog` 只能救回已经执行过 `git commit` 的提交**（或极短时间内曾 `git add` 进对象库的孤立 `blob`）。从未 `add`/`commit` 过的纯工作区修改，一旦被 `git reset --hard` 或 `git restore` 覆盖，在 Git 层面即永久蒸发。

> ⚠️ **生产避坑：不做预演直接执行 `git clean -fd` 清理未跟踪文件**
> `git clean -fd` 会直接从磁盘删除未跟踪文件与目录，且完全不经过回收站与对象库。执行前务必先跑 **`git clean -nd`**（Dry-run 预演）逐条核对清单，确认无重要配置或本地脚本后再替换为 `-fd`。

> 🧠 **核心直觉**：`reset` 拨回指针适合私有分支，`revert` 追加反向补丁守住公共主干；只要提交进了 `.git/objects/`，在 `gc` 保护期内 `reflog` 就是你的时间机器。

<details class="micro-quiz">
<summary>🤔 现场微思考：你不小心 <code>git branch -D feat/pay</code> 删掉了一条尚未合并、也从未推送到远端的特性分支，里面有你写了两天的 4 个 Commit。还能找回来吗？具体怎么做？</summary>

**完全可以找回来！** `git branch -D` 删除的只是 `.git/refs/heads/feat/pay` 那个 41 字节的指针文件，4 个 Commit 对象本身依然完好保存在 `.git/objects/` 中。只需执行 `git reflog` 找到切走前该分支最后一次提交的哈希（例如 `8f3a10c`），再执行 `git switch -c feat/pay 8f3a10c` 把分支指针重新挂回去，4 个提交和全部代码立刻原样恢复。

</details>
