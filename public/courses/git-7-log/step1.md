> 📖 **阅读与对照模式**：沙盒未内置 `git`，本关围绕线上缺陷溯源拆解 `log` 图谱、Pickaxe、`blame` 与 `bisect`，建议本地对照。

## 从一次“3 个月前埋下的隐蔽回归 Bug”说起

发版前回归压测，订单接口突然出现偶发重试风暴。历史发版记录确认 3 个月前的 `v2.3.0` 完全正常，今天 `HEAD` 却稳定复现——但两个版本之间横跨了 **200 多次提交**、十几位同事的改动。如果逐条肉眼翻 `git log`，半天都看不完；而懂 Git 图谱检索与自动化二分的工程师，10 分钟就能把精确到行号的“罪魁祸首 Commit”揪出来。

## 看懂 DAG 图谱与区间切片语法

直接敲不带参数的 `git log` 会把冗长说明倾泻满屏。本质上，`git log` 是在从给定起点（默认 `HEAD`）沿着 Commit 的 `parent` 指针逆向遍历整张**有向无环图（DAG）**。

### 1. 全景拓扑与审计定制视图

```bash
# 最常用的全景拓扑视图（单行 + 分支线 + 标签/引用装饰 + 全部分支）
git log --oneline --graph --decorate --all -n 15

# 团队审计定制视图：短哈希 + 相对时间 + 标题 + 作者 + 分支标签
git log --graph --abbrev-commit --decorate \
  --format='%C(yellow)%h%C(reset) - %C(green)(%ar)%C(reset) %s %C(dim)- %an%C(reset)%C(auto)%d%C(reset)' -n 12
```

~~~text
*   8f3a10c - (2 hours ago) Merge branch 'feat/rate-limit' into main - Li Ming (HEAD -> main, origin/main)
|\
| * 5c2e91d - (5 hours ago) feat(gateway): 增加令牌桶限流中间件 - Zhang Wei (feat/rate-limit)
| * 1b7d40a - (7 hours ago) test(gateway): 补充高并发限流压测用例 - Zhang Wei
|/
* 91c4f0b - (1 day ago) fix(order): 修复并发扣减库存的死锁重试 - Wang Fang (tag: v2.3.1)
* 4f8a91c - (3 days ago) chore: 初始化项目架构与 CI 流水线 - Li Ming
~~~

### 2. 精确切片：双点（`A..B`）与三点（`A...B`）区间

发版整理 Changelog 或审核 PR 改动范围时，区间语法能让你秒级切出精确提交集：

~~~text
                ┌── C3 ◀── C4 (feat/v2)       • main..feat/v2  => 仅 {C3, C4}（右侧独有）
    C1 ◀── C2 ◀─┤
                └── C5 (main)                 • main...feat/v2 => {C5, C3, C4}（双方各自独有）
~~~

```bash
# 双点区间：在 feat/v2 上但尚未合入 main 的提交（提 PR 前核对清单）
git log --oneline main..feat/v2

# 三点区间：两个分支各自独有的提交（对称差），--left-right 标出归属 (< / >)
git log --oneline --left-right main...feat/v2

# 按作者、时间窗与路径筛选，并展示每次改动的文件统计
git log --author="Zhang Wei" --since="2 weeks ago" --stat -- src/payment/

# 追踪单个文件的完整演变（加 --follow 可穿透历史重命名！）
git log --follow -p -- src/auth/jwt.ts
```

## Pickaxe 核武器：直击“某段代码何时被改掉或删除”

线上发现常量 `MAX_RETRY_COUNT` 数值变了，或者某个校验函数凭空消失，不必人肉翻几十个 Commit。直接用 `-S`（字面量出现次数增减变化）或 `-G`（正则匹配改动行内容）直达案发现场：

```bash
# 搜索字面量增删次数发生变化的提交（精准定位引入或删改 MAX_RETRY_COUNT 的提交）
git log -S "MAX_RETRY_COUNT" --oneline -p

# 用正则表达式搜索变更行匹配的提交
git log -G "timeout\s*=\s*[0-9]+" --oneline
```

~~~text
$ git log -S "MAX_RETRY_COUNT" --oneline
7e4c19a perf(rpc): 下调下游超时重试次数避免雪崩
3a01f2b feat(rpc): 初始化客户端重试策略
~~~

## 精准逐行溯源：`git blame` 穿透格式噪声

查看某段关键逻辑的来龙去脉时，用 `-L` 锁定行号，并务必带上 **`-w`（忽略纯空白/缩进调整）** 与 **`-C`（跨文件追踪代码搬运）**：

```bash
git blame -w -C -L 40,44 src/payment/refund.ts
```

~~~text
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 40) export async function refundOrder(id: string) {
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 41)   const order = await repo.findById(id)
7e4c19a5 (Zhang Wei 2026-12-15 19:05:11 +0800 42)   if (order.status === 'REFUNDED') return order
91c4f0b2 (Wang Fang 2026-12-10 14:22:08 +0800 43)   return gateway.refund(order)
~~~

> 💡 **穿透全仓格式化提交**：如果仓库做过一次全量 Prettier / `clang-format` 导致 `blame` 全变成格式化提交，把该 Commit 哈希写进根目录 `.git-blame-ignore-revs` 并执行 `git config blame.ignoreRevsFile .git-blame-ignore-revs`，本地 Git 与托管平台都会自动穿透无意义噪声！

## 线上回归终极定位：`git bisect` 自动二分

已知 `v2.3.0` 正常、当前 `HEAD` 有 Bug，中间隔着 **200 多个提交**。`git bisect` 对提交区间执行二分查找，最多只需 **8 步**（`2^8 = 256`）就能精准锁定首个引入缺陷的提交：

~~~text
  v2.3.0 (good) ──────────────[中点检测]──────────────▶ HEAD (bad)
       └──── 若中点 good，直接砍掉左半边 100+ 提交 ────▶ 仅需 log2(N) 次即锁定首个 bad Commit
~~~

### 1. 手动交互式二分

```bash
git bisect start
git bisect bad HEAD         # 标记当前有 Bug
git bisect good v2.3.0      # 标记已知正常的基线版本

# Git 自动检出中间提交，测试验证后按结果汇报：
git bisect good             # 当前提交正常
# 或 git bisect bad         # 当前提交复现了 Bug

# 定位出首个坏提交后，务必退出二分模式恢复原始分支！
git bisect reset
```

### 2. 全自动无人值守二分（`git bisect run`）

只要写好一条可自动复现缺陷的测试脚本（正常返回退出码 `0`，复现 Bug 返回非 `0` 如 `1`；构建失败无法测试的中间提交可返回 `125` 跳过），Git 就能全程自动跑完并抓出真凶：

```bash
git bisect start HEAD v2.3.0
git bisect run pnpm test tests/refund-regression.test.ts
git bisect reset
```

~~~text
7e4c19a5d8e201f3a4b5c6d7e8f90123456789ab is the first bad commit
commit 7e4c19a5d8e201f3a4b5c6d7e8f90123456789ab
Author: Zhang Wei <zhangwei@corp.internal>
Date:   Tue Dec 15 19:05:11 2026 +0800

    perf(rpc): 下调下游超时重试次数避免雪崩
~~~

## 高危反模式与生产避坑

> ❌ **高危反模式：`git bisect` 找到坏提交后忘记执行 `git bisect reset`**
> 二分期间仓库处于 Detached HEAD 状态。如果顺手开始修 Bug 并提交，新提交会悬空在游离指针上。养成拿到坏提交哈希后第一时间 `git bisect reset` 回到正常分支的肌肉记忆。

> ⚠️ **生产避坑：把 `git blame` 当“甩锅工具”，却不看 `git show <hash>` 背后的业务上下文**
> `blame` 的真正价值是还原当年修改这行代码时的故障背景、Issue 编号与边界约束。盲目删掉别人三年前写的一行防御判断，极易把曾经修复过的线上 P0 故障重新引入。

> 🧠 **核心直觉**：Git 历史是一张可编程检索的 DAG 图谱——宏观看 `--graph` 与区间切片，微观看 `-S` 与 `blame -w -C`，跨越数百提交的回归缺陷交给 `bisect run` 自动收敛。

<details class="micro-quiz">
<summary>🤔 现场微思考：执行 <code>git bisect run</code> 自动排查回归缺陷时，如果中间恰好遇到一个编译报错、根本跑不了测试的历史提交，脚本应该返回什么退出码才能不误判该提交为 <code>bad</code>？</summary>

应该返回退出码 **`125`**！在 `git bisect run` 协议中，退出码 `0` 表示 `good`，`1`–`127`（除 `125` 外）表示 `bad`，而 **`125` 是专用的跳过码（等价于 `git bisect skip`）**，它会告诉 Git 当前提交不可测、自动挪到相邻提交继续二分，避免把普通编译错误误判成业务回归真凶。

</details>
