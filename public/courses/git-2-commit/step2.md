## 不是“增量补丁”，而是不可变快照与有向无环图

许多传统版本控制系统（如 CVS、SVN）按文件维度保存“增量差异（Delta）”，而 Git 的概念模型截然不同：**每一次 `git commit` 都指向整个项目在该时刻的一份完整文件树快照**。

为了兼顾空间效率，若某文件在两次提交之间未发生变化，新的 `tree` 对象不会复制一份新文件，而是**直接复用旧的 `blob` 对象哈希指针**。只有内容变化的文件才会生成新的 `blob`（底层后续还会通过 Packfile 增量压缩打包）。

执行一次规范提交：

```bash
git commit -m "feat(auth): 校验令牌过期边界并补充单元测试"
```

```text
[main 4f8a91c] feat(auth): 校验令牌过期边界并补充单元测试
 2 files changed, 24 insertions(+), 2 deletions(-)
 create mode 100644 tests/auth.test.ts
```

## 用底层命令透视 Commit、Tree 与 Blob 对象链

当 `git commit` 完成时，Git 会依次构造出一条严格加密链接的对象结构：

```text
[ Commit: 4f8a91c ]
   ├── parent ──▶ [ 上一次 Commit: 1a2b3c4 ]  (形成不可篡改的哈希链 DAG)
   ├── author / committer / timestamp / message
   └── tree   ──▶ [ Tree: 9d0e1f2 ] (项目根目录快照)
                     ├── 100644 blob e69de29...  README.md
                     └── 040000 tree 3c4d5e6...  src/
                                   └── 100644 blob 7a9f21c...  auth.ts
```

可以使用 Git 底层管道命令 `git cat-file` 直接读取对象数据库中的原始内容：

```bash
# 查看对象类型
git cat-file -t 4f8a91c

# 打印 Commit 对象的真实文本结构
git cat-file -p 4f8a91c
```

```text
tree 9d0e1f28a31b4c5d6e7f8091a2b3c4d5e6f70819
parent 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d
author Zhang Wei <zhangwei@corp.internal> 1734400800 +0800
committer Zhang Wei <zhangwei@corp.internal> 1734400800 +0800

feat(auth): 校验令牌过期边界并补充单元测试
```

再顺着 `tree` 哈希往下看根目录快照：

```bash
git cat-file -p 9d0e1f28
```

```text
100644 blob e69de29bb2d1d6434b8b29ae775ad8c2e48c5391    README.md
040000 tree 3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f    src
040000 tree 8b7a6c5d4e3f2019182736455463728190abcdef    tests
```

因为 Commit 自身的哈希由 `tree`、`parent`、`author`、`committer` 与提交信息共同计算得出，**历史上任何一处字节哪怕改动一位，都会引发该 Commit 及其后代所有哈希的雪崩变化**——这就是 Git 数据完整性与防篡改能力的数学基石。

## 工程级 Commit 规范与修改技巧

### 1. 约定式提交（Conventional Commits）

优秀的提交信息不是写给自己今天看的，而是写给半年后排查线上故障的同事看的。推荐格式为 `<type>(<scope>): <subject>`，复杂变更补充空行和正文解释 **Why（为什么改）**：

```bash
git commit -m "fix(payment): 防止重复回调导致订单状态回退" \
           -m "当第三方支付网关在 30s 内重试回调时，原逻辑未校验终态，导致已退款订单被覆盖为已支付。"
```

常见类型前缀：
- `feat`：新增业务功能
- `fix`：修复缺陷
- `refactor`：不改变外部行为的代码重构
- `perf`：性能优化
- `docs` / `test` / `chore` / `ci`：文档、测试、杂项与流水线变更

### 2. 修补刚刚完成的本地提交：`--amend`

如果刚提交完发现漏加了一个文件，或者提交说明写错了字，**且尚未推送到公共远程分支**，可以用 `--amend` 替换最新一次提交：

```bash
# 补加漏掉的文件并复用原提交信息（不打开编辑器）
git add tests/edge.test.ts
git commit --amend --no-edit

# 或者仅修改最近一次的提交信息
git commit --amend -m "fix(payment): 校验终态以防止重复回调覆盖"
```

> ⚠️ **安全边界警告**：`git commit --amend` 本质上是**创建一个全新的 Commit 对象并替换当前分支指针**，它的 Commit 哈希一定会改变！**绝对不要对已经推送（`git push`）到共享分支且可能被他人拉取的提交执行 `--amend`**，否则会引发团队分支分叉与强制推送冲突。

### 3. 避开“一键偷懒”陷阱：`git commit -a`

很多教程喜欢教 `git commit -am "msg"`，它会跳过 `git add` 自动提交所有已跟踪文件的变更，但存在两个隐患：
1. **容易忽略新建文件**：`-a` 不会包含任何 Untracked 文件，常常导致“本地跑得好好的，CI 上缺文件报错”。
2. **跳过暂存区审查**：容易把临时调试代码一并提交。建议始终显式 `git add` 并在 `git diff --staged` 确认后再提交。
