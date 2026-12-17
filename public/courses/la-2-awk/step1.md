> 💡 **实验预置说明**：系统已在 `/root/` 下准备好两份真实格式的运维测试数据集：
> - `/root/access.log`：API 网关访问日志（列含义：`客户端IP 请求方法 路径 HTTP状态码 耗时ms`）。
> - `/root/scores.csv`：团队考核成绩表（逗号分隔：`name,dept,score`）。

`awk`（取自三位发明者 Aho、Weinberger、Kernighan 的姓氏首字母）不仅是一条命令行工具，更是一门面向结构化文本流的**图灵完备数据驱动编程语言**。与 `cut` 只能做死板的单字符切分不同，`awk` 内建了词法切分引擎、浮点数运算、正则表达式与哈希表（关联数组），能够在单次顺序扫描（O(N) 内存极低）内完成日志清洗、过滤与聚合。

## 1. 底层执行流：三段式生命周期

每次执行 `awk` 程序时，解释器严格遵循以下流式执行管线：

~~~text
  [1] BEGIN { ... }        ──▶ 读入任何数据行前执行一次（初始化变量、打印表头）
          │
          ▼
  [2] 逐行读取 Record       ──▶ 默认以换行符 RS="\n" 切行，整行存入 $0
      ├── 按 FS 切分字段     ──▶ 存入 $1, $2, ..., $NF（NF = 当前行总列数）
      └── pattern { action } ──▶ 逐条评估模式；条件为真（或省略 pattern）则执行 action
          │  (循环直到 EOF)
          ▼
  [3] END { ... }          ──▶ 所有输入读完后执行一次（输出累加和、平均值、汇总报表）
~~~

### 为何 `awk` 的默认空白切分完胜 `cut`？

当 `-F` 未指定时，`awk` 的输入字段分隔符 `FS` 默认为单个空格 `" "`，在 POSIX 规范下这具有特殊语义：**自动跳过行首/行尾空白，并将任意长度的连续空格与 Tab 折叠为同一个分隔符**。这也是解析 `ps`、`df`、`ls -l` 这类对齐列输出时，运维永远首选 `awk` 而非 `cut -d ' '` 的原因。

## 2. 实战 A：解析 `/etc/passwd`（冒号分隔）

通过 `-F ':'` 将 `FS` 设为冒号，提取系统前 6 个账号的用户名（`$1`）与默认登录 Shell（`$7`）：

```bash
awk -F ':' '{print $1, $7}' /etc/passwd | head -n 6
```{{exec}}

**预期输出 / 观察要点**：

~~~text
root /bin/sh
daemon /bin/sh
bin /bin/sh
sys /bin/sh
sync /bin/sync
mail /bin/sh
~~~

注意 `print $1, $7` 中间的逗号并不是字面量逗号，而是触发输出字段分隔符 **`OFS`**（默认为单个空格）。如果写成 `print $1 $7`（无逗号），两个字段会直接粘连在一起。

## 3. 实战 B：解析空白分隔的 API 网关日志

无需指定 `-F`，直接从 `/root/access.log` 抽取客户端 IP（`$1`）、请求路径（`$3`）与 HTTP 状态码（`$4`），并借助 `BEGIN` 打印表头：

```bash
awk 'BEGIN {print "CLIENT_IP\tURI\t\tSTATUS"} {print $1 "\t" $3 "\t" $4}' /root/access.log
```{{exec}}

**预期输出 / 观察要点**：
先输出一行 `CLIENT_IP	URI		STATUS` 表头，随后逐行输出 10 条请求记录。由于 `awk` 原生接受文件路径参数，整个处理过程只启动一个 `awk` 进程，直接通过 `open()`/`read()` 系统调用顺序流式读取文件。

## 4. 实战 C：跳过 CSV 表头提取业务字段

处理 CSV 时最常见的需求是跳过首行表头。利用内置行号变量 **`NR`**（Number of Records，已读总行数），只需前置模式 `NR > 1` 即可过滤第 1 行：

```bash
awk -F ',' 'NR > 1 {print $1 " (" $2 "): " $3}' /root/scores.csv
```{{exec}}

**预期输出 / 观察要点**：

~~~text
Alice (Backend): 92
Bob (Frontend): 78
Carol (Backend): 95
Dave (SRE): 88
Eve (Frontend): 91
Frank (SRE): 94
Grace (Backend): 86
~~~

> ❌ **高危反模式：UUOC（Useless Use of Cat）与引号地狱**
> 1. **反模式 `cat /root/access.log | awk '{print $1}'`**：额外 `fork`/`exec` 出一个 `cat` 进程并通过内核 Pipe 搬运全部字节，处理 GB 级日志时徒增 CPU 上下文切换开销。`awk` 本身就能直接接收多个文件参数。
> 2. **反模式：用双引号包裹 awk 脚本**（如 `awk "{print $1}"`）：外层 Shell 会在 `awk` 启动前把 `$1` 提前展开为当前 Shell 的第一个位置参数（通常是空字符串），导致脚本默默变成 `{print }`（打印整行）！**铁律：永远用单引号 `'...'` 包裹 awk 程序体**。
