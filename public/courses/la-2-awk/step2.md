仅仅按列打印只能算用到了 `awk` 10% 的功力。在真实的线上故障排查（定位 5xx 暴涨来源、识别高频暴力破解 IP、按业务线统计耗时均值）中，真正让 `awk` 封神的是 **条件过滤（Pattern） + 内置变量 + 关联数组（Associative Array）** 的组合拳。

## 1. 核心内置变量速查

| 内置变量 | 含义 | 典型场景 |
| :--- | :--- | :--- |
| `$0` | 当前整行内容 | 满足某列条件后输出原始完整日志 |
| `$1 .. $NF` | 第 1 列到最后一列 | `$NF` 取最后一列，`$(NF-1)` 取倒数第二列 |
| `NF` | 当前行的总字段数 | 过滤字段残缺的脏数据行（`NF == 5`） |
| `NR` | 全局累计行号（跨多文件递增） | 跳过表头（`NR > 1`）、截取行区间（`NR>=10 && NR<=20`） |
| `FNR` | 当前文件内的行号（换文件归零） | 双文件关联（类似 SQL `JOIN`：`NR==FNR {...; next}`） |
| `FS` / `OFS` | 输入 / 输出字段分隔符 | 处理 CSV 或转换格式（`-F ','`、`-v OFS='\t'`） |

## 2. 实战 A：数值比较与正则过滤异常请求

先从 `/etc/passwd` 中筛选出 UID 大于等于 `1000` 的普通登录用户（系统服务账号通常在 0~999 区间）：

```bash
awk -F ':' '$3 >= 1000 {printf "user=%-10s uid=%d shell=%s\n", $1, $3, $7}' /etc/passwd
```{{exec}}

**预期输出 / 观察要点**：

~~~text
user=default    uid=1000 shell=/bin/sh
~~~

接下来对 `/root/access.log` 进行双条件联合排查：筛选所有 HTTP 状态码 `>= 400` 的异常请求，同时打印出原始行号（`NR`）、来源 IP、路径、状态码与耗时：

```bash
awk '$4 >= 400 {printf "L%-2d | %-14s | %-16s | HTTP %s | %sms\n", NR, $1, $3, $4, $5}' /root/access.log
```{{exec}}

**预期输出 / 观察要点**：
会精准揪出 5 条异常日志——`192.168.1.25` 连续三次请求 `/api/login` 触发 `401`/`429`（典型撞库/限流特征），以及 `172.16.0.4` 在 `/api/orders/99` 与 `/api/pay` 触发高耗时 `500`/`502`（典型后端超时雪崩）。

> ⚠️ **隐蔽坑点：awk 弱类型隐式转换**
> `awk` 内部统一采用双精度浮点数（IEEE 754）表示数字。当你写 `$4 >= 400` 时，如果某行日志格式错乱导致 `$4` 是纯字母字符串（例如表头 `status`），它在算术比较中会被隐式转换为 `0`；但如果是字符串比较（例如 `$4 >= "400"`），则按字典序比较，会出现 `"90" > "400"` 的严重逻辑 bug！进行数值判断时切忌给数字加引号。

## 3. 实战 B：关联数组实时聚合（日志状态码与攻击 IP 统计）

`awk` 的数组本质上是**哈希表（Hash Table）**，键名可以是任意字符串（如 IP 地址或状态码），且未初始化的数值元素默认为 `0`。这让我们可以在一次流扫描内完成类似 SQL `GROUP BY` 的统计：

```bash
awk '{code[$4]++; ip[$1]++} END {print "=== HTTP Status ==="; for (c in code) printf "HTTP %s : %d\n", c, code[c]; print "=== Top IPs ==="; for (h in ip) printf "%-15s : %d\n", h, ip[h]}' /root/access.log
```{{exec}}

**预期输出 / 观察要点**：
在 `END` 块中会汇总输出所有 HTTP 状态码出现频次（如 `HTTP 200 : 4`、`HTTP 401 : 2`、`429/500/502/204` 各 1 次）以及每个来源 IP 的请求总量（`192.168.1.10` 和 `192.168.1.25` 各 3 次）。

## 4. 实战 C：按部门分组求平均分并生成报表

现在对 `/root/scores.csv` 按第二列 `dept` 分组，累加总分 `sum[$2]` 与人数 `n[$2]`，在 `END` 阶段计算各部门平均分，并将报表保存到 `/root/dept_report.txt`：

```bash
awk -F ',' 'NR > 1 {sum[$2]+=$3; n[$2]++} END {for (d in sum) printf "%-10s count=%d avg=%.1f\n", d, n[d], sum[d]/n[d]}' /root/scores.csv > /root/dept_report.txt && cat /root/dept_report.txt
```{{exec}}

**预期输出 / 观察要点**：

~~~text
Backend    count=3 avg=91.0
Frontend   count=2 avg=84.5
SRE        count=2 avg=91.0
~~~

> 💡 **工程最佳实践：超过 3 行的 awk 请拆成 `.awk` 脚本**
> 在命令行硬塞几百字符的 One-liner 极难维护且容易在 Shell 引号转义上翻车。生产巡检中应把逻辑写入独立文件（如 `analyze.awk`），通过 `awk -v threshold=500 -f analyze.awk /var/log/nginx/access.log` 调用：`-v` 安全传入外部变量，彻底隔离 Shell 与 awk 的引号解析层。
