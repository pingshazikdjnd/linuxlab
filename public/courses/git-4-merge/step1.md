> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关剖析 Fast-Forward、三路合并与 `zdiff3` 冲突排解，建议在本地仓库对照练习。

## 从一次“盲猜解冲突”引发的灰度超时说起

发版前你把最新 `main` 合进特性分支，结果 `config/timeout.yaml` 报了合并冲突。打开文件只看到 `<<<<<<<` 和 `>>>>>>>` 夹着 `5000` 与 `3000` 两个数字——你完全不记得原本默认值是多少，盲猜保留了 `3000`，结果把同事前一天为了防雪崩刚调大的超时阈值给覆盖回去了。

合并冲突之所以越解越乱，往往是因为缺少**共同祖先**（Merge Base）视角，以及没分清 `merge` 与 `rebase` 的底层图谱差异。

## 两种合并算法：Fast-Forward vs 三路合并

准备把 `feat/cache` 合入 `main` 时，Git 会先找出两条分支的**最近共同祖先**（可用 `git merge-base main feat/cache` 验证），再按主干是否推进走完全不同的路径：

### 1. 快进合并（Fast-Forward）

如果开发期间 `main` 没有任何新提交（`main` 正是 `feat/cache` 的直接祖先），Git 无需创建新提交，只需把 `main` 指针直接前移：

~~~text
  合并前:
    C1 ◀── C2 (main) ◀── C3 ◀── C4 (feat/cache)

  执行 git merge feat/cache 后（仅移动指针，不生成新 Commit）:
    C1 ◀── C2 ◀── C3 ◀── C4 (main, feat/cache)
~~~

```bash
git switch main
git merge feat/cache
```

~~~text
Updating 1a2b3c4..8f9e0d1
Fast-forward
 src/cache.ts | 48 ++++++++++++++++++++++++++++++++++++++++++++++++
 1 file changed, 48 insertions(+)
~~~

若团队希望在主干历史里**显式保留特性分支的合入边界**（方便后续用单条 `git revert -m 1` 整功能回滚），可禁用快进：

```bash
git merge --no-ff feat/cache -m "Merge branch 'feat/cache': 引入 Redis 二级缓存"
```

### 2. 三路合并（3-Way Merge / ORT 策略）

若期间同事已向 `main` 合入了 `C5`，两条历史发生分叉，Git 必须对比**共同祖先 `C2`（Base）**、**当前分支 `C5`（Ours）** 与 **待合入分支 `C4`（Theirs）** 三个快照：

~~~text
  合并前:
                ┌── C3 ◀── C4 (feat/cache / Theirs)
    C1 ◀── C2 ◀─┤
          (Base)└── C5 (main / Ours)

  三路合并后（生成拥有 2 个 parent 的 Merge Commit M）:
                ┌── C3 ◀── C4 ──┐
    C1 ◀── C2 ◀─┤               ◀── M (main)
                └── C5 ─────────┘
~~~

只要两边改动的不是同一文件的相邻行，Git 会自动融合并生成双父节点提交 `M`；一旦命中同一区域，Git 便暂停合并交由人工做业务裁决。

## 用 `zdiff3` 看懂冲突标记与标准排解闭环

遇到冲突时，Git 会在工作区写入标记并暂停合并：

```bash
git merge feat/cache
```

~~~text
Auto-merging config/timeout.yaml
CONFLICT (content): Merge conflict in config/timeout.yaml
Automatic merge failed; fix conflicts and then commit the result.
~~~

强烈建议全局开启 **`zdiff3` 冲突样式**（Git 2.35+，老版本可用 `diff3`），把**共同祖先版本**一并展示出来，彻底终结“只见两边不知原貌”的盲猜：

```bash
git config --global merge.conflictStyle zdiff3
```

开启后，冲突文件会清晰摊开三方版本：

```yaml
<<<<<<< HEAD (当前分支 main)
read_timeout_ms: 5000
||||||| base (共同祖先 C2)
read_timeout_ms: 2000
=======
read_timeout_ms: 3000
>>>>>>> feat/cache (待合并分支)
```

一眼看到祖先原本是 `2000`，立刻就能明白主干已升到 `5000` 而特性分支只升到 `3000`，结合业务就能果断保留 `5000`。

### 标准冲突排解四步闭环

```bash
# 1. 列出所有处于未合并（UU）状态的冲突文件
git status -sb

# 2. 人工编辑冲突文件，删净所有冲突标记，再用 --check 扫描是否残留标记
git diff --check

# 3. 跑完核心单测后将解决好的文件加入暂存区
git add config/timeout.yaml

# 4. 完成合并提交（若现场已乱，随时用 git merge --abort 回到合并前）
git commit --no-edit
```

> 💡 **单边快速取舍**：处理锁文件或明确以单方为准的配置文件时，现代 Git 推荐用 `git restore --ours <file>`（保留当前分支）或 `git restore --theirs <file>`（采用合入分支，老版本等价于 `git checkout --ours/--theirs <file>`），再 `git add`。注意在 **`rebase`** 过程中，`--ours` 指向目标基线、`--theirs` 指向你正在重放的提交，含义与 `merge` **恰好相反**！

## 工程选型：什么时候用 `merge`，什么时候用 `rebase`？

`git rebase` 不是“合并”，而是把当前分支的提交依次提取为补丁，在目标分支最新提交之上**逐个重放（Replay）**，产出全新哈希与一条笔直的线性历史：

~~~text
  Rebase 前:
                ┌── C3 ◀── C4 (feat/cache)
    C1 ◀── C2 ◀─┤
                └── C5 (main)

  在 feat/cache 上执行 git rebase main 后（生成全新哈希 C3'、C4'）:
    C1 ◀── C2 ◀── C5 (main) ◀── C3' ◀── C4' (feat/cache)
~~~

```bash
# 在个人特性分支同步最新 main，遇到冲突时的完整排解闭环：
git switch feat/cache
git rebase main

# 若中途某条提交冲突，修改文件并暂存后，用 --continue 继续重放下一条（不要手动 git commit！）：
git add config/timeout.yaml
git rebase --continue

# 若冲突太乱想彻底撤销本次变基、原样退回 rebase 前：
git rebase --abort
```

| 维度 | `git merge` | `git rebase` |
| :--- | :--- | :--- |
| 历史形态 | 忠实保留真实分叉与合入节点 | 笔直线性，`git log` / `git bisect` 排查极顺滑 |
| Commit 哈希 | 不改写任何已有提交哈希 | **重写全部重放提交的哈希** |
| 冲突处理 | 一次性集中解决所有冲突 | 若多个提交都改动同一处，需逐提交重复解决 |
| 适用场景 | 特性分支合入 `main` / `release` 等共享主干 | **个人尚未共享的特性分支**同步最新 `main`、合入前 `rebase -i` 整理碎提交 |

## 高危反模式与生产避坑

> ❌ **高危反模式（Rebase 黄金红线）：对已推送的公共共享分支执行 `git rebase`**
> 对 `main`、`develop` 或多人协作分支做 `rebase` 会改写所有历史 Commit 哈希，导致全组同事本地历史与远端彻底分裂，后续一合并就会炸出成倍重复提交。**铁律：私有特性分支可 `rebase` 整理，公共主干合入坚持 `merge`（或 PR Squash / Merge Commit）。**

> ⚠️ **生产避坑：冲突“看着没红线”就直接提交，跳过 `git diff --check` 与测试**
> 许多冲突在语法上能通过解析，却暗藏语义破坏（如重复初始化、条件判断被覆盖或残留 `>>>>>>>`）。合完务必先跑 `git diff --check` 检查标记残留，再跑编译与核心单测确认逻辑完整。

> 🧠 **核心直觉**：三路合并靠共同祖先做裁判，`zdiff3` 让你告别盲猜；`merge` 忠实记录历史，`rebase` 重写哈希换线性——私有可重放、公共绝不改写。

<details class="micro-quiz">
<summary>🤔 现场微思考：你在自己的 <code>feat/cache</code> 分支执行 <code>git rebase main</code> 时发生冲突，你想保留“自己分支写的改动”而放弃 <code>main</code> 上的那行修改，应该用 <code>--ours</code> 还是 <code>--theirs</code>？</summary>

应该用 **`--theirs`**！在 `git rebase main` 执行期间，Git 会先把 `HEAD` 切换到目标基线 `main`（因此 `main` 成为了当前的 `ours`），然后再把你原本 `feat/cache` 上的提交一个个当作外来补丁重放上去（因此你的提交反而成了 `theirs`）。这与在 `main` 上执行 `git merge feat/cache` 时的方向刚好相反，操作前务必先看 `git diff` 确认内容。

</details>
