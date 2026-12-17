变更发布前人工肉眼核对两份几百行的配置文件，是线上事故的高发温床。`diff` 不仅能毫秒级标出每一行增删改，它输出的 **Unified Diff（统一差异格式）**更是 `patch`、`git diff` 与代码评审（Code Review）的通用语言。

## 底层原理：LCS 算法与三态退出码

1. **最小编辑脚本（Hunt-McIlroy / Myers 算法）**：`diff` 并非笨拙地按行号硬比对（否则开头插入 1 行会导致后面几千行全报差异），而是通过求解两份文本的**最长公共子序列（LCS）**，计算出把文件 A 变为文件 B 所需的最小增删改集合。
2. **脚本自动化极关键的三态退出码（`$?`）**：
   - `0`：两个文件/目录**完全一致**；
   - `1`：**存在差异**（注意：这不是报错！在 CI 脚本 `set -e` 下直接跑 `diff` 很容易因为返回 `1` 而意外中断）；
   - `2`：真正的执行错误（文件不存在、权限不足或参数非法）。

## Unified 补丁格式解剖

~~~text
--- /root/diff_lab/nginx_v1.conf        # 旧文件（- 代表从此处删除）
+++ /root/diff_lab/nginx_v2.conf        # 新文件（+ 代表在新文件新增）
@@ -1,10 +1,10 @@                       # Hunk 定位头：旧文件第1行起10行 -> 新文件第1行起10行
-worker_processes 2;                    # 删除行
+worker_processes 4;                    # 新增行
 events {                               # 前导空格：未变更的上下文锚点行
~~~

> ⚠️ **BusyBox 行为说明**：在完整 GNU/Linux 中，不带参数执行 `diff a b` 默认输出古老的 Normal 格式（`1c1` / `<` / `>`），必须加 `-u` 才输出 Unified 格式。而**本平台的 BusyBox `diff` 默认只实现 Unified 格式**，不加 `-u` 也会直接输出 `---`/`+++`/`@@`；不过为了保持脚本跨平台可移植性，工程中依然建议**显式写 `diff -u`**。

## 实操一：配置比对、观察退出码并生成补丁文件

环境已在 `/root/diff_lab/` 预置了新旧两版 Nginx 配置 `nginx_v1.conf` 与 `nginx_v2.conf`。先预览差异，再重定向保存为补丁文件 `/root/diff_lab/nginx.patch` 并打印 `$?`：

```bash
diff -u /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf
```{{exec}}

```bash
diff -u /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf > /root/diff_lab/nginx.patch; echo "diff_exit=$?"
```{{exec}}

**预期输出与观察要点**：
- 可以清晰看到 `worker_processes`、`worker_connections`（仅多出两个空格）、`keepalive_timeout` 与后端节点 `10.0.1.11` → `10.0.1.12` 四处变更；
- `diff_exit=1` 验证了“存在差异时退出码为 1”的 POSIX 契约。

## 实操二：过滤空白噪音（`-w`）与递归目录巡检（`-rq`）

代码格式化或缩进微调往往制造大量无效 diff。加上 `-w` 忽略空白字符变化，再对比两个发布目录 `release_v1` 与 `release_v2`：

```bash
diff -uw /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf
```{{exec}}

```bash
diff -rq /root/diff_lab/release_v1 /root/diff_lab/release_v2
```{{exec}}

**预期输出与观察要点**：
- 加上 `-w` 后，仅有空格缩进变化的 `worker_connections` 行不再作为差异干扰视线，只剩 3 处实质性业务变更；
- `diff -rq` 递归扫描整个目录树，以极简摘要报告：`app.env` 内容不同、`feature.flag` 仅存在于 `release_v2`，而完全一致的 `ports.conf` 静默跳过。

> 💡 **GNU/Linux 生产环境对照**：GNU `diff` 额外支持 `-y`（左右分栏对照）、`--color=auto`（终端红绿高亮）与 `-c`（Context 格式）；生成 `.patch` 后，生产环境常用 `patch --dry-run -p0 < nginx.patch` 先预演，确认无冲突后再正式打补丁。

## 生产避坑与反模式

> ❌ **反模式：拿 `diff` 硬刚大体积二进制文件，或在 `set -e` 脚本中裸调 `diff`**
> 对镜像、压缩包、可执行 ELF 文件跑 `diff` 既无可读性又白耗内存，校验二进制一致性应改用 `sha256sum` 或 `cmp`。在启用 `set -e` 的自动化巡检脚本中，请用 `if diff -q a b >/dev/null; then ...; fi` 捕获退出码，避免差异返回值 `1` 触发脚本异常退出。
