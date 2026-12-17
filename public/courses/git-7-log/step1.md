> 📖 **阅读与对照模式**：本平台右侧内置的 5.4MB 精简 Linux 沙盒未预装 `git`。本关围绕真实研发中的代码审计与线上故障排查需求，系统梳理 `git log` 的 DAG 图谱遍历、区间筛选、代码内容搜寻（Pickaxe）以及 `git blame` / `git bisect` 精准溯源工作流。

## 为什么原生 `git log` 不够用

直接运行不带参数的 `git log` 会把冗长的完整提交说明倾泻满屏，既看不清分支合并拓扑，也难以从成百上千次提交中筛选出关键改动。本质上，`git log` 是在从给定起点（默认 `HEAD`）沿着 Commit 的 `parent` 指针逆向遍历整个**有向无环图（DAG）**。

### 1. 一眼看清拓扑结构的高频视图

```bash
# 查看所有分支与标签的拓扑图（最常用的全景命令）
git log --oneline --graph --decorate --all -n 15

# 企业审计常用：附带短哈希、相对时间、作者与分支标签
git log --graph --abbrev-commit --decorate \
  --format='%C(yellow)%h%C(reset) - %C(green)(%ar)%C(reset) %s %C(dim)- %an%C(reset)%C(auto)%d%C(reset)' -n 12
```

典型拓扑图输出如下：

```text
*   8f3a10c - (2 hours ago) Merge branch 'feat/rate-limit' into main - Li Ming (HEAD -> main, origin/main)
|\
| * 5c2e91d - (5 hours ago) feat(gateway): 增加令牌桶限流中间件 - Zhang Wei (feat/rate-limit)
| * 1b7d40a - (7 hours ago) test(gateway): 补充高并发限流压测用例 - Zhang Wei
|/
* 91c4f0b - (1 day ago) fix(order): 修复并发扣减库存的死锁重试 - Wang Fang (tag: v2.3.1)
* 4f8a91c - (3 days ago) chore: 初始化项目架构与 CI 流水线 - Li Ming
```

### 2. 精确切片：按范围、时间、作者与路径过滤

在发版生成 Changelog 或排查某模块变更时，掌握**双点（`A..B`）**与**三点（`A...B`）**区间语法至关重要：

```bash
# 双点区间：在 feat/v2 上但尚未合入 main 的提交（准备发 PR 前必看）
git log --oneline main..feat/v2

# 三点区间：两个分支各自独有的提交（对称差），加上 --left-right 标出归属
git log --oneline --left-right main...feat/v2

# 按作者、时间窗与指定目录筛选，并统计每次提交修改了哪些文件
git log --author="Zhang Wei" --since="2 weeks ago" --stat -- src/payment/

# 追踪某个文件（即使被重命名过！）的完整演变与每次改动 diff
git log --follow -p -- src/auth/jwt.ts
```

## Pickaxe 核武器：找出“某行代码何时被引入或删除”

线上突然发现一个常量 `MAX_RETRY_COUNT` 不知什么时候被改掉了，或者某个旧函数被谁删掉了，翻几百页历史太低效。直接用 `-S`（字面量出现次数变化）或 `-G`（正则匹配改动行）直达案发现场：

```bash
# 搜索增删次数发生变化的提交（精准定位引入或删除 MAX_RETRY_COUNT 的那次提交）
git log -S "MAX_RETRY_COUNT" --oneline -p

# 用正则表达式搜索改动行内容匹配的提交
git log -G "timeout\s*=\s*[0-9]+" --oneline
```

```text
$ git log -S "MAX_RETRY_COUNT" --oneline
7e4c19a perf(rpc): 下调下游超时重试次数避免雪崩
3a01f2b feat(rpc): 初始化客户端重试策略
```

## 精准逐行溯源：`git blame` 的正确打开方式

想看某几行代码的来龙去脉，用 `git blame -L <起始行>,<结束行>` 锁定范围，同时一定要加上 `-w`（忽略纯空格/缩进格式化干扰）与 `-C`（跨文件追踪代码搬运）：

```bash
git blame -w -C -L 40,55 src/payment/refund.ts
```

```text
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 40) export async function refundOrder(id: string) {
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 41)   const order = await repo.findById(id)
7e4c19a5 (Zhang Wei 2026-12-15 19:05:11 +0800 42)   if (order.status === 'REFUNDED') return order
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 43)   return gateway.refund(order)
```

> 💡 **进阶避坑**：如果团队曾做过一次全仓 Prettier / clang-format 格式化导致 `git blame` 全是格式化提交，可以将该提交哈希写入仓库根目录的 `.git-blame-ignore-revs` 文件，并配置 `git config blame.ignoreRevsFile .git-blame-ignore-revs`，Git 与 GitHub 都会自动穿透无意义的格式化噪声！

## 线上回归缺陷终极定位：`git bisect` 二分查找

假设上周发布 `v2.3.0` 时功能正常，今天 `HEAD` 却复现了诡异 Bug，中间隔了 **200 个提交**。肉眼排查需要数小时，而 `git bisect` 利用二分查找最多只需 **8 步**（`2^8 = 256`）就能锁定罪魁祸首！

### 手动交互式二分

```bash
# 1. 启动二分查找
git bisect start

# 2. 标记当前 HEAD 有问题，v2.3.0 已知正常
git bisect bad HEAD
git bisect good v2.3.0

# 3. Git 自动检出中间提交，你编译并验证后汇报结果：
git bisect good   # 如果当前提交正常
# 或
git bisect bad    # 如果当前提交复现了 Bug

# 4. 定位出首个坏提交后，务必退出二分模式以恢复原始分支 HEAD！
git bisect reset
```

### 全自动无人值守二分（`git bisect run`）

如果你能写一条自动复现 Bug 的单测命令（正常退出码 `0`，复现 Bug 返回非 `0` 如 `1`），Git 可以全程无人值守自动揪出凶手：

```bash
git bisect start HEAD v2.3.0
git bisect run pnpm test tests/refund-regression.test.ts
```

```text
7e4c19a5d8e201f3a4b5c6d7e8f90123456789ab is the first bad commit
commit 7e4c19a5d8e201f3a4b5c6d7e8f90123456789ab
Author: Zhang Wei <zhangwei@corp.internal>
Date:   Tue Dec 15 19:05:11 2026 +0800

    perf(rpc): 下调下游超时重试次数避免雪崩
```

定位完毕后别忘执行 `git bisect reset` 回到原分支。

## 常见反模式与避坑

> ⚠️ **反模式 1：用 `git blame` 当“甩锅工具”而不是“上下文工具”**
> `blame` 的真正价值是配合 `git show <hash>` 查看当时修改这段代码的业务背景、关联 Issue 和边界条件，避免你在不了解历史陷阱的情况下“修好一个 Bug 又把半年前的线上故障重新引入”。

> ❌ **反模式 2：在 `git bisect` 结束后忘记执行 `git bisect reset`**
> 二分期间仓库处于 Detached HEAD 状态。如果直接开始改代码并提交，提交会悬空在游离指针上。养成定位出哈希后第一时间 `git bisect reset` 的肌肉记忆。
