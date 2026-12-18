> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关解剖三棵树流转与不可变快照哈希链，建议打开本地仓库边读边对照验证。

## 从一次被打回的“大杂烩提交”说起

紧急排查线上接口超时时，你一口气改了 5 个文件：3 处核心逻辑修复、1 处顺手改的文档错别字、还有 1 处忘删的 `console.log`。如果习惯性敲下 `git add . && git commit`，Review 同事面对几百行混杂的 Diff 根本无从下手，上线后想单独回滚其中一个改动也彻底失去可能。

很多人抱怨 Git 比 SVN 多了一步 `git add`，根源就是还没在脑中建立起 Git 最底层的**三棵树**（Three Trees）心智模型。

## 透视 Git 的三棵树与两道边界

Git 在本地维护着三棵彼此独立的状态树，所有日常命令本质上都是在**比较或搬运这三棵树之间的差异**：

~~~text
  [ 工作区 Working Tree ]  ──( git add )──▶  [ 暂存区 Index / Stage ]  ──( git commit )──▶  [ 版本库 HEAD ]
     磁盘上的真实文件                           .git/index 二进制索引                          .git/objects 不可变历史
               ▲                                      │   ▲                                        │
               └────── git diff（未暂存差异）──────────┘   └───── git diff --staged（待提交差异）─────┘
                       git status 右列 (Y)                       git status 左列 (X)
~~~

1. **工作区（Working Tree）**：你在编辑器里直接改动的磁盘目录。
2. **暂存区（Index / Stage）**：位于 `.git/index` 的二进制索引，精确登记“**下一次 `git commit` 要打包哪些文件及各自的 Blob 哈希**”。
3. **版本库（`HEAD`）**：已经封存的不可变历史快照。

暂存区的存在，让你能够把工作区里混在一起的多组改动，**按业务意图拆分成多个高内聚、可独立回滚的原子提交**。

## `git status -sb` 与 `git add` 底层真相

假设你新建了 `app.py` 并修改了已跟踪的 `README.md`：

```bash
git status -sb
```

~~~text
## main
 M README.md
?? app.py
~~~

左侧两列状态码（`XY`）精确对应三棵树之间的两道边界：
- **左列 `X`**：`HEAD` 与 **暂存区** 的差异（已暂存）。
- **右列 `Y`**：**暂存区** 与 **工作区** 的差异（未暂存）。
- `??` 表示从未被跟踪的 Untracked 文件；` M` 表示工作区有未暂存改动；`M ` 表示改动已进入暂存区；**`MM`** 表示暂存之后你在工作区又改了同一文件（若直接提交，只会提交第一次暂存时的快照！）。

执行 `git add app.py` 的瞬间，Git 会立刻做两件事：
1. 计算 `blob <字节数>\0<文件内容>` 的哈希值，经 zlib 压缩后写入 `.git/objects/<前2位>/<剩余位>`。
2. 在 `.git/index` 中登记 `app.py` 的路径、权限模式与该 `blob` 哈希。

> 💡 **关键认知**：文件内容早在 **`git add`** 阶段就已变成不可变的 `blob` 对象落盘进 `.git/objects/`，而不是等到 `git commit` 才写入磁盘。

## 精细化暂存与三棵树 Diff 核对

告别无脑 `git add .`，按改动粒度选择最精准的暂存方式：

```bash
# 1. 仅暂存明确指定的文件（最清晰、最可控）
git add src/auth.ts tests/auth.test.ts

# 2. 交互式按代码块（Hunk）暂存：同一文件内只挑需要的改动入库，跳过调试日志
git add -p src/auth.ts

# 3. 仅暂存已跟踪文件的修改与删除，忽略所有未跟踪的新文件
git add -u
```

运行 `git add -p` 时，Git 会逐段展示差异块供你裁决（`y` 暂存、`n` 跳过、`s` 继续拆分、`e` 手工编辑补丁、`q` 退出）：

~~~text
@@ -18,6 +18,9 @@ export function verifyToken(token: string) {
   if (!token) return false
+  // 修复过期边界判断
+  if (isExpired(token)) return false
   return checkSignature(token)
 }
(1/2) Stage this hunk [y,n,q,a,d,j,J,g,/,s,e,?]? y
~~~

每次 `git commit` 前，用 `diff` 与 `ls-files` 跑一遍提交前核对闭环：

```bash
# 查看 工作区 vs 暂存区（尚未暂存的改动）
git diff

# 查看 暂存区 vs HEAD（即将被 git commit 封存的真实变更）
git diff --staged

# 窥探 .git/index 中当前登记的文件权限与 Blob 哈希
git ls-files --stage
```

~~~text
100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0       README.md
100644 7a9f21c840b3a12e5f80c21b9d4c11a083e2b651 0       src/auth.ts
~~~

其中 `100644` 代表普通文件（可执行脚本为 `100755`），后方的 40 位十六进制字符串正是内容寻址的 `blob` 哈希。

## 高危反模式与生产避坑

> ❌ **高危反模式：不看 `git status` 就条件反射敲 `git add .` 或 `git add -A`**
> 全量暂存极易把本地调试代码、临时数据导出文件、甚至未写进 `.gitignore` 的密钥一锅端塞进暂存区。把 **`git status -sb` → `git diff --staged` → `git commit`** 养成肌肉记忆，是成本最低的质量防线。

> ⚠️ **生产避坑：发现 `MM` 状态或误暂存后乱用 `git checkout -- <file>`**
> 老命令 `git checkout -- <file>` 会直接覆写工作区导致未提交代码蒸发。若只是想把误加的文件退回未暂存状态并**保留工作区代码**，应使用语义明确的现代命令：
> ```bash
> git restore --staged debug.log
> ```

> 🧠 **核心直觉**：暂存区 `.git/index` 是“下一次提交的草稿清单”，`git add` 已经把内容固化为 `blob` 对象，而 `git diff --staged` 才是你真正要交卷的内容。
