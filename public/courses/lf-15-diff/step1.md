周五发版前，同事把一份 200 行的新版 `nginx.conf` 丢进评审群说“只调了并发数”，肉眼扫一遍看似没问题，切流量后才发现上游节点 IP 也被顺手改偏了一位；或者你在启用了 `set -e` 的 CI 脚本里裸调 `diff` 查变更，结果配置明明刚改过，流水线却因退出码 `1` 直接报错熔断。吃透 `diff` 的差异算法与三态退出码，才能把变更审阅从“靠眼力”升级为工程级把关。

## 底层原理：LCS 算法与三态退出码

1. **最小编辑脚本（Hunt-McIlroy / Myers 算法）**：`diff` 并非按行号机械对齐（否则开头多插 1 行就会导致后面上千行全红），而是先求解两份文本的**最长公共子序列（LCS）**，再输出把旧文件变成新文件所需的最小增删改集合。
2. **脚本自动化极关键的三态退出码（`$?`）**：
   - `0`：两个文件或目录**完全一致**；
   - `1`：**存在差异**（注意：这不是运行出错！在 `set -e` 脚本中裸跑 `diff` 极易被返回码 `1` 意外中止）；
   - `2`：真正的执行故障（路径不存在、无读取权限或参数非法）。

## Unified 补丁格式解剖

Unified Diff（统一差异格式）是 `patch`、`git diff` 与代码评审（Code Review）的通用语言：

~~~text
--- /root/diff_lab/nginx_v1.conf        # 旧文件（- 代表从此处删除）
+++ /root/diff_lab/nginx_v2.conf        # 新文件（+ 代表在新文件新增）
@@ -1,11 +1,11 @@                       # Hunk 定位头：旧文件第 1 行起 11 行 -> 新文件第 1 行起 11 行
-worker_processes 2;                    # 删除行
+worker_processes 4;                    # 新增行
 events {                               # 前导空格：未变更的上下文锚点行
~~~

> ⚠️ **BusyBox 行为说明**：在完整 GNU/Linux 中，不带参数执行 `diff a b` 默认输出古老的 Normal 格式（`1c1` / `<` / `>`），必须加 `-u` 才输出 Unified 格式。而**本平台的 BusyBox `diff` 默认只实现 Unified 格式**，不加 `-u` 也会直接输出 `---`/`+++`/`@@`；不过为了保持脚本跨平台可移植性，工程中依然建议**显式写 `diff -u`**。

## 实操一：配置比对、观察退出码并生成补丁文件

环境已在 `/root/diff_lab/` 预置了新旧两版 Nginx 配置 `nginx_v1.conf` 与 `nginx_v2.conf`。先在终端预览完整差异：

```bash
diff -u /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf
```{{exec}}

**预期输出**：

~~~text
--- /root/diff_lab/nginx_v1.conf
+++ /root/diff_lab/nginx_v2.conf
@@ -1,11 +1,11 @@
-worker_processes 2;
+worker_processes 4;
 events {
-    worker_connections 1024;
+    worker_connections   1024;
 }
 http {
-    keepalive_timeout 30;
+    keepalive_timeout 65;
     upstream api_backend {
         server 10.0.1.10:8080;
-        server 10.0.1.11:8080;
+        server 10.0.1.12:8080;
     }
 }
~~~

**观察要点**：差异视图精准揪出 4 处改动——`worker_processes`、`worker_connections`（仅多出两个空格）、`keepalive_timeout` 与后端节点 `10.0.1.11` → `10.0.1.12`；且 BusyBox `diff` 的 `---`/`+++` 头不附带修改时间戳。

再把标准补丁重定向保存到 `/root/diff_lab/nginx.patch`，并紧接着打印 `$?` 验证退出码：

```bash
diff -u /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf > /root/diff_lab/nginx.patch; echo "diff_exit=$?"
```{{exec}}

**预期输出**：

~~~text
diff_exit=1
~~~

**观察要点**：补丁内容已静默写入 `/root/diff_lab/nginx.patch`，终端打印 `diff_exit=1`，现场验证了“存在差异即返回 `1`”的 POSIX 退出码契约。

## 实操二：过滤空白噪音（`-w`）与递归目录巡检（`-rq`）

编辑器自动格式化或缩进微调往往制造大量干扰视线的假差异。加上 `-w` 忽略空白字符变化再比对一次：

```bash
diff -uw /root/diff_lab/nginx_v1.conf /root/diff_lab/nginx_v2.conf
```{{exec}}

**预期输出**：

~~~text
--- /root/diff_lab/nginx_v1.conf
+++ /root/diff_lab/nginx_v2.conf
@@ -1,11 +1,11 @@
-worker_processes 2;
+worker_processes 4;
 events {
     worker_connections 1024;
 }
 http {
-    keepalive_timeout 30;
+    keepalive_timeout 65;
     upstream api_backend {
         server 10.0.1.10:8080;
-        server 10.0.1.11:8080;
+        server 10.0.1.12:8080;
     }
 }
~~~

**观察要点**：加上 `-w` 后，仅有空格缩进变化的 `worker_connections` 行不再标红/标绿，输出立刻聚焦回 3 处实质性业务变更。

再用 `-rq` 一次性递归巡检两个发布目录 `release_v1` 与 `release_v2`：

```bash
diff -rq /root/diff_lab/release_v1 /root/diff_lab/release_v2
```{{exec}}

**预期输出**：

~~~text
Files /root/diff_lab/release_v1/app.env and /root/diff_lab/release_v2/app.env differ
Only in /root/diff_lab/release_v2: feature.flag
~~~

**观察要点**：`diff -rq` 递归扫描目录树，以极简摘要报告 `app.env` 内容不同、`feature.flag` 仅存在于 `release_v2`，而完全一致的 `ports.conf` 静默跳过。

> 💡 **GNU/Linux 生产环境对照**：GNU `diff` 额外支持 `-y`（左右分栏对照）、`--color=auto`（终端红绿高亮）与 `-c`（Context 格式）；拿到 `.patch` 后，生产环境常用 `patch --dry-run -p0 < nginx.patch` 先预演，确认无冲突后再正式打补丁。

## 生产避坑与高危反模式

> ❌ **反模式：拿 `diff` 硬刚大体积二进制文件，或在 `set -e` 脚本中裸调 `diff`**
> 对镜像、压缩包或 ELF 可执行文件跑 `diff` 既不可读又白耗内存，校验二进制一致性应改用 `sha256sum` 或 `cmp`。在启用 `set -e` 的自动化巡检脚本中，请用 `if diff -q a b >/dev/null; then ...; fi` 显式消费退出码，避免差异返回值 `1` 把流水线误判为故障中断。

> 🧠 **核心直觉**：`diff` 的灵魂在于“最小编辑脚本 + 三态退出码”，变更评审永远显式用 `-u`、去缩进噪音加 `-w`、写进脚本先接住退出码 `1`。

<details class="micro-quiz">
<summary>🤔 现场微思考：在开头写了 <code>set -e</code> 的发布脚本里执行 <code>diff -u old.conf new.conf &gt; change.patch</code>，为什么补丁明明生成成功，脚本却在下一行前突然中止了？</summary>

因为当两份配置确实存在差异时，`diff` 按 POSIX 规范返回退出码 `1`，而 `set -e` 会把任何非零退出码一律视为命令失败并立刻终止脚本。生产脚本中应把 `diff` 放进条件语句（如 `if ! diff -u old.conf new.conf > change.patch; then ...; fi`），或者先用变量显式承接 `$?` 再区分 `1`（有差异）与 `2`（真报错）。

</details>
