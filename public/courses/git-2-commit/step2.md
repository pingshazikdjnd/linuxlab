## 从一次 `--amend` 引发的全组分支分裂说起

你刚把一条热修复提交推到团队协作分支，一转身发现漏了一个边界单测，心想“就差一分钟应该没人拉吧”，顺手敲下 `git commit --amend` 补上测试再强推。两分钟后，同组三位同事的终端集体报错分支分叉——原因很简单：在 Git 的不可变快照模型里，**没有任何命令能“原地修改”一个已存在的 Commit**。

## 不是增量补丁，而是不可变快照与加密哈希链

与 SVN 按文件记录增量差异（Delta）不同，Git 的逻辑模型极为纯粹：**每一次 `git commit` 都指向该时刻整个项目目录树的完整快照**。

为了避免空间爆炸，只要某文件在两次提交之间字节未变，新的 `tree` 对象不会复制内容，而是**直接复用旧的 `blob` 哈希指针**；底层在打包压缩（Packfile）阶段再对相似对象做增量压缩。

执行一次规范提交：

```bash
git commit -m "feat(auth): 校验令牌过期边界并补充单元测试"
```

~~~text
[main 4f8a91c] feat(auth): 校验令牌过期边界并补充单元测试
 2 files changed, 24 insertions(+), 2 deletions(-)
 create mode 100644 tests/auth.test.ts
~~~

## 透视 Commit、Tree 与 Blob 对象链

`git commit` 完成后，Git 在 `.git/objects/` 中拼出一条层层哈希锁死的**有向无环图（DAG）**：

~~~text
[ Commit: 4f8a91c ]
   ├── parent ──▶ [ 上一次 Commit: 1a2b3c4 ]  (父指针串联成不可篡改的哈希链)
   ├── author / committer / timestamp / message
   └── tree   ──▶ [ Tree: 9d0e1f2 ] (项目根目录快照)
                     ├── 100644 blob e69de29...  README.md   (未改动文件直接复用旧 blob)
                     └── 040000 tree 3c4d5e6...  src/
                                   └── 100644 blob 7a9f21c...  auth.ts
~~~

直接用底层管道命令 `git cat-file` 可以剥开任何对象的原始内容：

```bash
# 查看对象类型（commit / tree / blob / tag）
git cat-file -t 4f8a91c

# 打印 Commit 对象的真实文本载荷
git cat-file -p 4f8a91c
```

~~~text
tree 9d0e1f28a31b4c5d6e7f8091a2b3c4d5e6f70819
parent 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d
author Zhang Wei <zhangwei@corp.internal> 1734400800 +0800
committer Zhang Wei <zhangwei@corp.internal> 1734400800 +0800

feat(auth): 校验令牌过期边界并补充单元测试
~~~

再顺着 `tree` 哈希往下展开根目录快照：

```bash
git cat-file -p 9d0e1f28
```

~~~text
100644 blob e69de29bb2d1d6434b8b29ae775ad8c2e48c5391    README.md
040000 tree 3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f    src
040000 tree 8b7a6c5d4e3f2019182736455463728190abcdef    tests
~~~

因为每个 Commit 的哈希由其 `tree`、`parent`、作者时间戳与提交说明共同算出，**历史上任意一个字节哪怕改动一位，都会引发该 Commit 及所有后代哈希的链式雪崩变化**——这就是 Git 防篡改与完整性的数学根基。

## 工程级提交规范与安全修订

### 1. 约定式提交（Conventional Commits）

优秀的提交信息是写给半年后凌晨两点排查线上故障的同事看的。推荐格式为 `<type>(<scope>): <subject>`，复杂变更另起一段说清 **Why（为什么改）**：

```bash
git commit -m "fix(payment): 防止重复回调导致订单状态回退" \
           -m "当第三方支付网关在 30s 内重试回调时，原逻辑未校验终态，导致已退款订单被覆盖为已支付。"
```

常用类型前缀：`feat`（新功能）、`fix`（修缺陷）、`refactor`（纯重构）、`perf`（性能优化）、`docs` / `test` / `chore` / `ci`（文档、测试、杂项与流水线）。

### 2. 修补尚未推送的本地提交：`--amend`

如果刚提交完发现漏加文件或写错提交说明，**且该提交尚未推送到共享分支**，可以用 `--amend` 构造一个新 Commit 替换当前分支指针：

```bash
# 补加漏掉的测试并复用原提交信息
git add tests/edge.test.ts
git commit --amend --no-edit

# 仅修改最近一次提交说明
git commit --amend -m "fix(payment): 校验终态以防止重复回调覆盖"
```

## 高危反模式与生产避坑

> ❌ **高危反模式：对已经推送到共享分支的提交执行 `git commit --amend`**
> `--amend` 会生成一个**全新哈希的 Commit 对象**来替代旧提交，而不是原地修补。一旦旧哈希已被同事拉取或基于其开发，强行替换会让所有协作者的历史彻底撕裂。已推送到公共分支的遗漏，请老实追加一条新的补丁提交。

> ⚠️ **生产避坑：依赖偷懒命令 `git commit -am "msg"`**
> `-a` 会自动暂存所有已跟踪文件的修改，隐藏两大坑点：一是**完全忽略新建的 Untracked 文件**，极易造成“本地能跑，CI 缺文件爆红”；二是绕过了暂存区审查，把顺手加的调试日志一起打包进历史。坚持显式 `git add` 再提交。

> 🧠 **核心直觉**：Git 的每个 Commit 都是内容与父指针双重锁死的不可变快照；所谓“修改提交”永远是生成新节点替换指针，因此未推送可改、已共享禁改。

<details class="micro-quiz">
<summary>🤔 现场微思考：你的仓库里有 1000 个文件，这次只改了其中 1 行配置并提交，为什么不会导致 <code>.git/objects/</code> 体积瞬间翻倍？如果只用 <code>--amend</code> 改了一个提交说明里的错别字，Commit 哈希会变吗？</summary>

1. **不会翻倍**：Git 的 `tree` 对象对未改动的 999 个文件直接**复用原有的 `blob` 哈希指针**，只有内容真正变化的那 1 个文件会写入新的 `blob`（外加沿路径更新的少量 `tree` 与 1 个 `commit` 对象）。
2. **Commit 哈希一定会变**：Commit 对象文本本身包含 `message`、时间戳、父哈希和 `tree` 哈希，哪怕只改提交说明里的 1 个字符，整个 Commit 对象的 SHA 摘要也会彻底改变，产生一个全新的不可变 Commit 节点。

</details>
