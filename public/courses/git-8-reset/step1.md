> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`。本关是 Git 安全操作的核心防线——彻底厘清 `reset` 三种模式对三棵树的精确影响、公共分支必须用 `revert` 的铁律，以及误操作后用 `git reflog` 找回“消失提交”的底层机制。

## 按场景选对撤销工具：先看清三棵树边界

撤销操作最怕用错锤子，把还没提交的工作区心血一并清零。先看清不同层级应选用的命令：

| 你想撤销什么？ | 推荐命令 | 是否改写提交历史 | 数据丢失风险 |
| :--- | :--- | :---: | :---: |
| 放弃工作区未暂存修改 | `git restore <file>` | 否 | **高**（未进入对象库的改动无法用 reflog 找回） |
| 把文件移出暂存区（保留代码） | `git restore --staged <file>` | 否 | 无 |
| 回退**尚未推送的本地提交** | `git reset --soft / --mixed / --hard` | **是**（移动分支指针） | `--hard` 会清空未提交改动 |
| 撤销**已经推送到公共分支的提交** | `git revert <commit>` | **否**（追加反向新提交） | 无 |

## 深度剖析 `git reset` 三种模式

`git reset <目标提交>` 的核心动作永远从“移动当前分支的 `HEAD` 指针”开始，三种选项决定了**往左多重置几棵树**：

```text
                   ┌── --soft  只停在这里（仅移动 HEAD 指针）
                   ▼
[ 仓库历史 HEAD ] ◀── [ 暂存区 Index ] ◀── [ 工作区 Working Tree ]
                            ▲                       ▲
                            │                       └── --hard 三棵树全部覆盖重置（危险！）
                            └── --mixed（默认）重置 HEAD 与暂存区，保留工作区代码
```

| 模式 | `HEAD` 分支指针 | 暂存区（Index） | 工作区（Working Tree） | 典型使用场景 |
| :--- | :---: | :---: | :---: | :--- |
| `--soft` | 移动到目标提交 | **保持不变**（原提交改动留在暂存区） | **保持不变** | 把最近 3 个零碎提交合并成 1 个整洁提交重新提交 |
| `--mixed`（默认） | 移动到目标提交 | **重置为目标提交** | **保持不变**（改动退回未暂存） | 拆解一次过大的提交，重新按模块 `git add` |
| `--hard` | 移动到目标提交 | **重置为目标提交** | **强制覆盖为目标提交** | 彻底丢弃本地废弃实验代码，强行对齐某基线 |

示例：将最近 3 个尚未推送的零碎提交压缩重做为一个规范提交：

```bash
# 1. 仅回退指针，3 次提交的改动完好保留在暂存区
git reset --soft HEAD~3

# 2. 确认暂存区变更无误后重新提交为一次原子 Commit
git status -sb
git commit -m "feat(billing): 完整实现月结账单导出与校验"
```

## 公共分支铁律：为什么已推送提交必须用 `git revert`

如果一个包含 Bug 的提交 `C3` **已经推送到了 `main` 或共享分支**，绝对不能用 `git reset` 抹掉历史再强推！正确做法是使用 `git revert`，它会计算 `C3` 的逆向补丁，并在分支头部**向前追加一个新的反向提交 `C3'`**：

```text
Reset（改写历史，破坏他人同步）:
C1 ◀── C2 (本地 main)
C1 ◀── C2 ◀── C3 (同事与远端 main)   ← 历史撕裂！

Revert（向前演进，对所有协作者完全安全）:
C1 ◀── C2 ◀── C3 ◀── C3' (Revert "C3")  ← 正常 git push，审计痕迹完整！
```

### 常见 `revert` 实操命令

```bash
# 1. 撤销单个普通提交（自动生成一条 Revert 新提交）
git revert 7e4c19a

# 2. 撤销连续多个提交但合并成单条回滚提交（-n 表示暂不自动提交）
git revert -n 7e4c19a..a2d90e3
git commit -m "revert: 回滚本次压测限流改造以恢复线上可用性"

# 3. 撤销一个 Merge Commit（必须用 -m 指定保留哪条主线父提交，通常 -m 1 代表主干 main）
git revert -m 1 8f3a10c
```

```text
$ git revert 7e4c19a --no-edit
[main d4e5f61] Revert "perf(rpc): 下调下游超时重试次数避免雪崩"
 1 file changed, 1 insertion(+), 1 deletion(-)
```

> ⚠️ **注意 `revert` 合并提交的副作用**：当你 `revert -m 1` 回滚了一条特性分支的 Merge Commit 后，Git 会认为该特性分支的旧提交“已经合入过主干”。日后修复完 Bug 想重新合入同一分支时，直接 `git merge` 会丢失当时被回滚的代码——需要先对该 `revert` 提交本身再执行一次 `git revert <revert-hash>`（俗称 Revert the Revert），或将特性分支重新 `rebase` 出新哈希后再合入。

## 终极后悔药：用 `git reflog` 抢救误删的提交与分支

如果不小心执行了 `git reset --hard HEAD~5`，或者误用 `git branch -D` 删掉了还没合并的分支，先别慌！

只要改动曾经执行过 **`git commit`**，对应的 Commit 对象就仍然静静地躺在 `.git/objects/` 中，直到垃圾回收（`git gc`）在默认 **30 天（不可达对象）至 90 天（可达 reflog 记录，`gc.reflogExpire`）** 后才会真正清理。而本地 `.git/logs/HEAD` 忠实记录了你每一次 `HEAD` 指针的移动轨迹：

```bash
# 查看本地 HEAD 的完整移动历史（仅保存在本机，不会推送到远端）
git reflog -n 10
```

```text
d4e5f61 (HEAD -> main) HEAD@{0}: reset: moving to HEAD~3
8f3a10c HEAD@{1}: commit: feat(billing): 完整实现月结账单导出与校验
5c2e91d HEAD@{2}: commit: test(billing): 补充边界条件测试
1b7d40a HEAD@{3}: checkout: moving from feat/oauth to main
```

看到 `HEAD@{1}` 对应的 `8f3a10c` 就是误删前的最后一次提交！立即执行抢救：

```bash
# 方案 A：直接在原位新建抢救分支（最保守、零二次破坏风险）
git switch -c rescue/billing 8f3a10c

# 方案 B：直接把当前分支指针恢复回 8f3a10c
git reset --hard 8f3a10c
```

## 救不回来的边界与生产避坑

> ❌ **Reflog 救不了的两类数据**：
> 1. **从未 `git add` / `git commit` 过的纯工作区修改**：一旦被 `git reset --hard` 或 `git restore` 覆盖，这些内容从未写入 `.git/objects/`，Git 自身无法找回（只能寄希望于 IDE 的 Local History 或文件系统快照）。
> 2. **未跟踪文件（Untracked）被 `git clean -fd` 删除**：清理未跟踪文件前，务必先运行 **`git clean -nd`**（Dry-run 预演）核对将被删除的文件清单，确认无误后再替换为 `-fd`。
