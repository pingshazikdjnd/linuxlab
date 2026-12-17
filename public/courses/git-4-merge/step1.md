> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`，直接执行会提示 `not found`。本关系统讲透 Fast-Forward 与三路合并（3-Way Merge）的图谱原理、冲突标记（含 `diff3` 祖先视图）的排解方法，以及工程中 `merge` 与 `rebase` 的选型准则。

## 两种合并算法：Fast-Forward vs 三路合并（3-Way Merge）

假设你从 `main` 切出分支 `feat/cache` 完成开发，准备合并回 `main` 时，Git 会先计算两个分支的**最近共同祖先（Merge Base，可用 `git merge-base main feat/cache` 查看）**，并根据主干是否推进选择完全不同的路径：

### 1. 快进合并（Fast-Forward）

如果在你开发期间，`main` 分支**没有任何新提交**（即 `main` 正是 `feat/cache` 的直接祖先）：

```text
合并前:
C1 ◀── C2 (main) ◀── C3 ◀── C4 (feat/cache)

执行 git merge feat/cache 后（仅移动 main 指针，不产生新 Commit）:
C1 ◀── C2 ◀── C3 ◀── C4 (main, feat/cache)
```

```bash
git switch main
git merge feat/cache
```

```text
Updating 1a2b3c4..8f9e0d1
Fast-forward
 src/cache.ts | 48 ++++++++++++++++++++++++++++++++++++++++++++++++
 1 file changed, 48 insertions(+)
```

如果团队希望在主干历史中**显式保留功能分支的合并轨迹**（方便日后一次性 `git revert -m 1` 整功能回滚），可以禁用快进：

```bash
git merge --no-ff feat/cache -m "Merge branch 'feat/cache': 引入 Redis 二级缓存"
```

### 2. 三路合并（3-Way Merge / ORT 策略）

如果在你开发期间，同事已经向 `main` 合入了新提交 `C5`，两条线发生了分叉：

```text
合并前:
              ┌── C3 ◀── C4 (feat/cache)
C1 ◀── C2 ◀───┤
              └── C5 (main)

执行三路合并后（生成拥有 2 个 parent 的 Merge Commit M）:
              ┌── C3 ◀── C4 ──┐
C1 ◀── C2 ◀───┤               ◀── M (main)
              └── C5 ─────────┘
```

Git 会对比三个快照：**共同祖先 `C2`（Base）**、**当前分支 `C5`（Ours）** 与 **待合并分支 `C4`（Theirs）**。只要两边修改的不是同一文件的相邻行，Git 就能自动完成三路合并并生成拥有两个父提交的 `M`。

## 解剖合并冲突标记与安全排解流程

当 `C5` 和 `C4` 同时修改了同一文件的同一行（或一方修改、一方删除），Git 无法替你做业务裁决，会暂停合并并在工作区写入冲突标记：

```bash
git merge feat/cache
```

```text
Auto-merging config/timeout.yaml
CONFLICT (content): Merge conflict in config/timeout.yaml
Automatic merge failed; fix conflicts and then commit the result.
```

强烈建议在全局配置中开启 **`zdiff3`（或 `diff3`）冲突样式**，让 Git 同时把**共同祖先版本**展示出来，避免“只看两边改动却猜不出原本是什么”的盲猜困境：

```bash
git config --global merge.conflictStyle zdiff3
```

打开冲突文件 `config/timeout.yaml` 后，你能清晰看到三方内容：

```yaml
<<<<<<< HEAD (当前分支 main)
read_timeout_ms: 5000
=======
read_timeout_ms: 3000
||||||| base (共同祖先 C2)
read_timeout_ms: 2000
>>>>>>> feat/cache (待合并分支)
```

看到共同祖先原本是 `2000`，立刻就能判断两边各自把超时调大到了 `5000` 和 `3000`，从而结合业务确定最终取值（例如保留 `5000`）。

### 标准冲突解决闭环

```bash
# 1. 查看所有处于未合并（Unmerged / UU）状态的冲突文件
git status -sb

# 2. 手动编辑冲突文件，彻底删除 <<<<<<< / ||||||| / ======= / >>>>>>> 标记并运行单元测试

# 3. 标记冲突已解决（把最终文件加入暂存区）
git add config/timeout.yaml

# 4. 完成合并提交（Git 会自动填充默认 Merge 提交信息）
git commit --no-edit

# 如果合并现场过于混乱想立刻撤销回到合并前状态：
git merge --abort
```

> 💡 **快速单边取舍**：处理锁文件或明确以某一方为准的二进制/配置文件时，可用 `git checkout --ours <file>`（保留当前分支）或 `git checkout --theirs <file>`（采用合入分支），再执行 `git add <file>`。注意在 `rebase` 过程中 `--ours` 与 `--theirs` 的指向与 `merge` 恰好相反！

## 工程决策：什么时候用 `merge`，什么时候用 `rebase`？

`git rebase` 的本质不是“合并”，而是**将当前分支的提交依次提取为补丁，在目标分支最新提交之上重新逐个重放（Replay）**，从而产生全新的 Commit 哈希和一条笔直的线性历史：

```text
Rebase 前:
              ┌── C3 ◀── C4 (feat/cache)
C1 ◀── C2 ◀───┤
              └── C5 (main)

在 feat/cache 上执行 git rebase main 后:
C1 ◀── C2 ◀── C5 (main) ◀── C3' ◀── C4' (feat/cache)
```

| 维度 | `git merge` | `git rebase` |
| :--- | :--- | :--- |
| 历史形态 | 忠实保留真实的时间拓扑与分叉合并节点 | 线性整洁，`git log` / `git bisect` 阅读与二分极直观 |
| Commit 哈希 | 保留原有提交哈希，完全不改写历史 | **重写所有重放提交的哈希** |
| 冲突处理 | 一次性解决所有冲突 | 若每个提交都改到同一处，可能需逐个提交解决冲突 |
| 适用场景 | 将特性分支合入 `main`/`release` 等受保护主干 | 在**个人尚未共享的特性分支**上同步最新 `main`、合并前用 `rebase -i` 整理零碎提交 |

## 黄金铁律与常见反模式

> ❌ **绝对红线（Rebase Golden Rule）：绝不对公共共享分支执行 Rebase**
> 如果 `main`、`develop` 或多位同事正在协作的分支已经推送给他人，对其执行 `rebase` 会改变历史 Commit 哈希，导致所有协作者的本地历史与远端彻底分裂，甚至在后续错误合并中产生大量重复提交。**口诀：私有分支可 `rebase` 整理，公共合入坚持 `merge`（或 PR Squash/Merge Commit）。**

> ⚠️ **反模式：冲突未测就匆忙提交，或残留 `<<<<<<<` 标记入库**
> 合并虽然语法上不再报错，但可能造成语义逻辑破坏（如变量重复声明、锁顺序错乱）。提交前务必执行 `git diff --check` 检查是否存在残留冲突标记，并跑完本地编译与核心单测。
