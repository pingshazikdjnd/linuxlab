> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`，直接执行会提示 `not found`。本关深入剖析 Git 最核心的“三棵树”数据流与暂存区（Index）工作原理，并配以真实终端输出与排错技巧，建议同步在本地终端演练。

## 理解 Git 的三棵树（Three Trees）

很多初学者觉得 Git 比 SVN 多了一步 `git add` 显得繁琐，本质上是因为没有看清 Git 内部维护的三棵状态树：

```text
[ 工作区 Working Tree ]  ──( git add )──▶  [ 暂存区 Index / Stage ]  ──( git commit )──▶  [ 仓库历史 HEAD ]
   磁盘上的真实文件                            .git/index 索引快照                            .git/objects 不可变提交
```

1. **工作区（Working Tree）**：你在编辑器中直接修改的目录与文件。
2. **暂存区（Index / Staging Area）**：位于 `.git/index` 的二进制索引文件，记录“**下一次提交即将打包的文件列表及其 Blob 哈希**”。
3. **版本库（HEAD 指向的 Commit）**：已经封存的不可变历史快照。

为什么一定要有暂存区？因为真实开发中你往往同时改了 5 个文件：其中 3 个属于本次需求，1 个是顺手修的拼写错误，还有 1 个是本地调试日志。借助暂存区，你可以将不同意图的改动**拆分成原子、高内聚的多个提交**，而不是把工作区一股脑打包成一个混乱的“大杂烩”。

## `git add` 背后究竟发生了什么

假设你在仓库里新建了一个文件 `app.py` 并修改了已跟踪的 `README.md`：

```bash
git status -sb
```

```text
## main
 M README.md
?? app.py
```

注意 `git status -sb` 左侧的两列状态码，它们精准对应三棵树之间的差异：
- **第一列（左）**：`HEAD` 与 **暂存区** 的差异（已暂存）。
- **第二列（右）**：**暂存区** 与 **工作区** 的差异（未暂存）。
- `??` 表示从未被跟踪的 Untracked 文件；` M` 表示工作区已修改但尚未暂存；`M ` 表示修改已进入暂存区；`MM` 表示暂存后在工作区又做了二次修改！

当你运行 `git add app.py` 时，Git 会立刻做两件事：
1. 计算 `blob <字节长度>\0<文件内容>` 的哈希值（SHA-1，新版亦可选 SHA-256），用 zlib 压缩后写入 `.git/objects/<前2位>/<后38位>`。
2. 在 `.git/index` 中登记 `app.py` 的元数据与这个 `blob` 对象哈希。

> 💡 **关键认知**：文件早在 `git add` 阶段就已经变成不可变的 `blob` 对象落盘进 `.git/objects/` 了，而不是等到 `git commit` 才存储文件内容。

## 精细化暂存：告别盲目 `git add .`

在工程实践中，应当按粒度选择合适的暂存方式：

```bash
# 1. 仅暂存指定文件（最安全、最清晰）
git add src/auth.ts tests/auth.test.ts

# 2. 交互式按代码块（Hunk）暂存：同一文件内只提交部分改动
git add -p src/auth.ts

# 3. 仅暂存“已跟踪文件”的修改与删除，不添加新的未跟踪文件
git add -u
```

使用 `git add -p` 时，Git 会逐段展示变更并询问操作：

```text
@@ -18,6 +18,9 @@ export function verifyToken(token: string) {
   if (!token) return false
+  // 修复过期边界判断
+  if (isExpired(token)) return false
   return checkSignature(token)
 }
(1/2) Stage this hunk [y,n,q,a,d,j,J,g,/,s,e,?]? y
```

常用按键含义：`y` 暂存该块、`n` 跳过该块、`s` 将大块进一步拆小、`e` 手动逐行编辑补丁、`q` 退出。

## 对比三棵树差异的 `git diff` 组合拳

提交前务必区分查看“未暂存改动”与“即将提交的改动”：

```bash
# 查看 工作区 vs 暂存区（尚未 git add 的改动）
git diff

# 查看 暂存区 vs HEAD（执行 git commit 将真正提交的改动）
git diff --staged
# 等价于 git diff --cached

# 核对暂存区中当前登记的全部文件与 Blob 哈希
git ls-files --stage
```

```text
100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0       README.md
100644 7a9f21c840b3a12e5f80c21b9d4c11a083e2b651 0       src/auth.ts
```

输出中的 `100644` 是文件模式（普通文件；可执行脚本为 `100755`），紧接着的 40 位十六进制字符串正是内容寻址的 `blob` 哈希。

## 常见失误与避坑

> ⚠️ **反模式：习惯性无脑敲 `git add .` 或 `git add -A`**
> 在未仔细检查 `git status` 的情况下直接全量暂存，极易把临时调试打印、本地生成的 `.DS_Store`、测试截图甚至含密钥的配置文件一并塞进暂存区。养成 `git status` → `git diff --staged` → `git commit` 的核对闭环，是避免低级事故的最廉价手段。

> 💡 **撤销误暂存**：如果不小心把不该提交的文件加入了暂存区，现代 Git 推荐使用语义清晰的命令移出暂存区（不会丢失工作区修改）：
> ```bash
> git restore --staged debug.log
> ```
