当系统告警响起，你需要在成百上千个日志与配置文件中秒级锁定罪魁祸首，`grep`（Global Regular Expression Print）是最锋利的检索引擎。

## 底层原理：行级正则匹配与 BRE / ERE 差异

`grep` 逐行读入文本并交由正则自动机（DFA/NFA）匹配，默认输出整行命中结果。掌握以下两组核心参数即可覆盖 95% 的线上排障：

| 参数 | 含义 | 典型排障用途 |
| --- | --- | --- |
| `-E` | 启用扩展正则（ERE） | 直接使用 `\|`（或）、`+`、`?`、`()` 而无需反斜杠转义 |
| `-i` | 忽略大小写 | 同时抓出 `Error`、`ERROR`、`error` |
| `-n` | 输出匹配行的行号 | 配合 `sed -n 'Lp'` 或编辑器瞬间定位 |
| `-v` | 反向过滤（Invert） | 剔除 `INFO`、`health` 探测噪音与 `#` 注释行 |
| `-C N` / `-A N` / `-B N` | 打印匹配行前后 / 后 / 前 N 行上下文 | 抓出 `ERROR` 紧邻的堆栈与故障前因后果 |
| `-r` / `-R` | 递归搜索整个目录树 | 在 `/etc` 或服务配置目录下全局查找配置项 |
| `-c` / `-l` | 仅统计命中行数 / 仅输出命中文件名 | 快速量化报错次数或列出受影响文件清单 |

## 实操一：多关键字扩展正则检索与上下文还原

在 `/root/view_lab/app.log` 中同时检索 `error` 或 `fatal`（忽略大小写并显示行号），再用 `-C 1` 还原每条 `ERROR` 前后各 1 行的现场上下文：

```bash
grep -inE 'error|fatal' /root/view_lab/app.log
```{{exec}}

```bash
grep -n -C 1 'ERROR' /root/view_lab/app.log
```{{exec}}

**预期输出与观察要点**：
- 第一条命令应命中 4 条高危日志（第 8 行 `db timeout`、第 13 行 `pay 504`、第 18 行 `FATAL out of file descriptors`、第 23 行 `auth token mismatch`）；
- 第二条命令用 `--` 分隔不同命中块，让你一眼看到第 8 行 DB 超时后第 9 行立刻触发了 `failover switching to replica`，第 13 行超时后第 14 行触发了熔断器半开！

## 实操二：跨目录递归搜配置与导出告警清单

在 `/root/view_lab/services` 目录下递归查找所有配置了 `timeout` 的文件与行号，并将 `app.log` 的高危告警导出到 `/root/view_lab/alerts.txt` 统计总数：

```bash
grep -rn 'timeout' /root/view_lab/services
```{{exec}}

```bash
grep -inE 'error|fatal' /root/view_lab/app.log > /root/view_lab/alerts.txt && wc -l /root/view_lab/alerts.txt
```{{exec}}

**预期输出与观察要点**：
- `grep -rn` 以 `文件路径:行号:匹配行` 格式同时命中 `auth.conf`（`timeout_ms=1500`）与 `pay.conf`（`timeout_ms=3000`）；
- `/root/view_lab/alerts.txt` 共有 `4` 行高危告警，不含任何 `INFO` 噪音。

> 💡 **GNU/Linux 生产环境对照**：GNU `grep` 额外支持 `-P`（PCRE Perl 兼容正则，支持前后瞻）、`--color=auto`、`--include="*.conf"` 与 `--exclude-dir=.git`（避免递归扫进庞大的 `.git` 或 `node_modules` 目录）。在超大型代码库检索时，工程师也会使用 Rust 编写的 `ripgrep`（`rg`）自动遵守 `.gitignore` 并多线程提速。

## 生产避坑与高危反模式

> ❌ **反模式：管道嵌套多层无意义 `grep`，或在包含 `-` 开头模式时忘记 `--`**
> 1. 检索含多个关键字时别写 `grep A log | grep B`（除非确实要“与”逻辑），“或”逻辑请用单次 `grep -E 'A|B'`；同时统计条数请用 `grep -c` 而非 `grep | wc -l`。
> 2. 搜索以短横线开头的字符串（例如在脚本里查 `-rf`）时，直接写 `grep "-rf" file` 会被当成非法选项报错！必须加上参数终止符 **`--`**：`grep -- '-rf' file`。
