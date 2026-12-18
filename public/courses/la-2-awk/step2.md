线上突然爆出大量 502，网关日志每秒刷屏几千行——此刻你想在 30 秒内按状态码汇总故障规模、揪出撞库最狠的攻击 IP，再算出各部门的平均指标。靠 `grep` 配肉眼翻日志早就来不及了，这正是 `awk` **条件过滤 + 内置变量 + 关联数组**的主场。

## 1. 核心内置变量速查

| 内置变量 | 含义 | 典型生产用法 |
| :--- | :--- | :--- |
| `$0` | 当前整行原始文本 | 命中某列条件后把完整日志原样捞出来 |
| `$1 .. $NF` | 第 1 列到最后一列 | `$NF` 取最后一列，`$(NF-1)` 取倒数第二列 |
| `NF` | 当前行的字段总数 | 剔除字段残缺的脏日志行（`NF == 5`） |
| `NR` | 全局累计行号（跨文件递增） | 跳过表头（`NR > 1`）、截取区间（`NR>=10 && NR<=20`） |
| `FNR` | 当前文件内行号（换文件归零） | 双文件关联（实现类似 SQL `JOIN`：`NR==FNR {...; next}`） |
| `FS` / `OFS` | 输入 / 输出字段分隔符 | 切 CSV 或转 TSV（`-F ','`、`-v OFS='\t'`） |

## 2. 实战 A：数值比较与精准异常筛选

先从 `/etc/passwd` 筛出 UID 大于等于 `1000` 的普通登录账号（系统服务账号一般占 `0~999`）：

```bash
awk -F ':' '$3 >= 1000 {printf "user=%-10s uid=%d shell=%s\n", $1, $3, $7}' /etc/passwd
```{{exec}}

**预期输出 / 观察要点**：

~~~text
user=default    uid=1000 shell=/bin/sh
~~~

再对 `/root/access.log` 筛出所有 HTTP 状态码 `>= 400` 的异常请求，并格式化打印原始行号、IP、路径、状态码与耗时：

```bash
awk '$4 >= 400 {printf "L%-2d | %-14s | %-16s | HTTP %s | %sms\n", NR, $1, $3, $4, $5}' /root/access.log
```{{exec}}

**预期输出 / 观察要点**：
一眼揪出 5 条异常：`192.168.1.25` 连续撞 `/api/login` 触发 `401`/`429`（典型暴力破解与限流特征），`172.16.0.4` 在 `/api/orders/99` 与 `/api/pay` 爆出高耗时 `500`/`502`（典型下游超时雪崩）。

## 3. 实战 B：关联数组实时聚合（流式 `GROUP BY`）

`awk` 的数组本质上是**哈希表**，键名支持任意字符串（IP、状态码、接口路径），未初始化的数值元素默认为 `0`。无需先 `sort`，单遍扫描即可汇总全盘状态分布：

```bash
awk '{code[$4]++; ip[$1]++} END {print "=== HTTP Status ==="; for (c in code) printf "HTTP %s : %d\n", c, code[c]; print "=== Top IPs ==="; for (h in ip) printf "%-15s : %d\n", h, ip[h]}' /root/access.log
```{{exec}}

**预期输出 / 观察要点**：
`END` 块一次性输出各 HTTP 状态码频次（如 `HTTP 200 : 4`、`HTTP 401 : 2`）以及每个来源 IP 的请求总量（`192.168.1.10` 与 `192.168.1.25` 各 3 次）。

## 4. 实战 C：按部门分组算平均分并导出报表

对 `/root/scores.csv` 按第二列 `dept` 分组，同步累计总分 `sum[$2]` 与人数 `n[$2]`，在 `END` 阶段算均值并重定向到 `/root/dept_report.txt`：

```bash
awk -F ',' 'NR > 1 {sum[$2]+=$3; n[$2]++} END {for (d in sum) printf "%-10s count=%d avg=%.1f\n", d, n[d], sum[d]/n[d]}' /root/scores.csv > /root/dept_report.txt && cat /root/dept_report.txt
```{{exec}}

**预期输出 / 观察要点**：

~~~text
Backend    count=3 avg=91.0
Frontend   count=2 avg=84.5
SRE        count=2 avg=91.0
~~~

> ❌ **高危反模式：弱类型字符串比较与超长单行地狱**
> 1. **给数值比较加上引号**：写成 `$4 >= "400"` 会触发**字典序字符串比较**，结果 `"90" >= "400"` 居然为真！`awk` 内部统一用 IEEE 754 浮点数表示数字，数值比较严禁加引号；若首行含字母表头（如 `status`），先用 `NR > 1` 过滤掉。
> 2. **把超过 3 行的逻辑硬塞成 300 字符 One-liner**：引号转义极易翻车且没人看得懂。生产巡检应落盘为独立 `.awk` 脚本，通过 `awk -v threshold=500 -f analyze.awk access.log` 调用，既安全传参又易于进 Git 维护。

> 🧠 **核心直觉**：`awk` 哈希数组让“逐行流式累加 + `END` 统一结算”成为肌肉记忆，面对 GB 级日志也能以极小内存秒出分组报表。

<details class="micro-quiz">
<summary>🤔 现场微思考：想在生产日志里用 <code>awk</code> 统计每个 IP 的请求数并按降序取 Top 10，为什么不能只靠 <code>for (h in ip)</code> 直接输出？</summary>

因为 `awk` 的关联数组底层是哈希表，POSIX 规范不保证 `for (k in arr)` 的遍历顺序——输出顺序近乎随机。最通用的做法是在 `END` 块输出 `计数 IP`，再交给管道 `| sort -rn | head -n 10` 排序取前十（或在 GNU `gawk` 中设置 `PROCINFO["sorted_in"] = "@val_num_desc"`）。

</details>
