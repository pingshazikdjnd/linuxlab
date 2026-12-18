批量发布前你想从资产 CSV 里抽出“主机名+IP”喂给下游脚本，结果首行 `# production server inventory` 注释原样混了进去直接把任务炸停；或者拿 `cut -d ' '` 去切 `ps`、`ls -l` 的对齐空格，切出来的全是空字段与错位列。`cut` 启动极快、吞吐极高，但用顺手前必须先摸清它的三条 POSIX 硬边界。

## 底层原理：单字节扫描与三大硬边界

`cut` 逐行读取输入流，按照以下三种互斥模式之一切片后直接写入标准输出：
- **字段模式（`-f` + `-d`）**：按指定的**单字节分隔符**（默认为制表符 `TAB`，`0x09`）切分列，支持离散列表与区间语法（如 `1`、`1,3,7`、`2-4`、`3-`）。
- **字节/字符偏移模式（`-b` / `-c`）**：按 1-based 固定位置截取，非常适合 ISO-8601 时间戳等定宽日志头。

使用 `cut` 前必须认清它的**三个 POSIX 硬边界**：
1. **无分隔符行默认原样透传**：若某一行根本不含 `-d` 指定的分隔符（例如文件头的 `# 注释行`），`cut` 默认不会丢弃它，而是整行照样输出！必须加 `-s`（only-delimited）才能过滤掉这些非结构化行。
2. **绝不重排输出列顺序**：即使写成 `cut -d ':' -f 7,1`，`cut` 仍会按原始顺序先输出第 1 列、再输出第 7 列！需要调换列顺序必须用 `awk`。
3. **不支持连续空白折叠**：`-d ' '` 严格把**每一个空格**都视作一个新分隔符，遇到多个连续空格会产生大量空字段。

## 实操一：从 `/etc/passwd` 提取账户核心三列

`/etc/passwd` 严格以冒号 `:` 分隔 7 个字段（用户名、密码占位、UID、GID、注释、家目录、默认 Shell）。提取前 6 行的用户名（第 1 列）、UID（第 3 列）与登录 Shell（第 7 列）：

```bash
cut -d ':' -f 1,3,7 /etc/passwd | head -n 6
```{{exec}}

**预期输出**：

~~~text
root:0:/bin/sh
daemon:1:/bin/sh
bin:2:/bin/sh
sys:3:/bin/sh
sync:4:/bin/sync
mail:8:/bin/sh
~~~

**观察要点**：
- 首行为 `root:0:/bin/sh`，其后依次为 `daemon`、`bin`、`sys`、`sync`、`mail` 等系统账号的 `名称:UID:Shell` 三元组，输出沿用原始冒号分隔符。

## 实操二：用 `-s` 剔除注释行并提取资产清单

环境已在 `/root/cut_lab/servers.csv` 预置了一份服务器资产表，首行是无逗号的 `# production server inventory` 注释。先直接切片观察默认透传行为：

```bash
cut -d ',' -f 1,2 /root/cut_lab/servers.csv
```{{exec}}

**预期输出**：

~~~text
# production server inventory
web-01,10.0.1.11
web-02,10.0.1.12
db-01,10.0.2.21
cache-01,10.0.3.31
~~~

**观察要点**：不加 `-s` 时，第 1 行不含逗号的 `# production server inventory` 注释被原样透传进了输出。

现在加上 `-s` 过滤无分隔符行，并将纯净结果导出到 `/root/cut_lab/hosts_ip.txt`：

```bash
cut -s -d ',' -f 1,2 /root/cut_lab/servers.csv > /root/cut_lab/hosts_ip.txt && cat /root/cut_lab/hosts_ip.txt
```{{exec}}

**预期输出**：

~~~text
web-01,10.0.1.11
web-02,10.0.1.12
db-01,10.0.2.21
cache-01,10.0.3.31
~~~

**观察要点**：加上 `-s` 后，注释行被自动丢弃，`/root/cut_lab/hosts_ip.txt` 仅保留纯净的 4 行 `主机名,IP` 数据（首行为 `web-01,10.0.1.11`）。

## 实操三：按定长字符区间提取日志时间戳

针对定宽对齐日志 `/root/cut_lab/fixed_width.log`，使用 `-c 1-20` 精确截取前 20 位 ISO-8601 UTC 时间戳：

```bash
cut -c 1-20 /root/cut_lab/fixed_width.log
```{{exec}}

**预期输出**：

~~~text
2026-05-01T08:12:01Z
2026-05-01T08:12:04Z
2026-05-01T08:12:09Z
~~~

**观察要点**：定宽字段无需依赖分隔符，直接按字符偏移区间 `1-20` 即可干净剥离时间戳。

> 💡 **GNU/Linux 生产环境对照**：GNU Coreutils 的 `cut` 额外提供 `--complement`（反选，即“除指定列外全部保留”）与 `--output-delimiter=' | '`（替换输出分隔符）。本机 BusyBox `cut` 仅实现 POSIX 核心参数（`-d`、`-f`、`-c`、`-b`、`-s`），如需改变分隔符或重排列顺序，可直接上本机内置的 `awk -F ',' '{print $2, $1}'`。

## 生产避坑与反模式

> ❌ **反模式：拿 `cut -d ' '` 解析 `ps` 或 `ls -l` 的不规则空格输出**
> `ps`、`ls -l`、`df -h` 为了终端对齐会插入数量不定的空格。此时用 `cut -d ' ' -f 5` 取出的往往是空字符串或错位字段。处理“任意数量连续空白”分隔的文本，务必直接使用 `awk '{print $5}'`。此外，含引号转义逗号的复杂 CSV（如 `"Smith, John",42`）也超出了 `cut` 的能力边界，应交由专用 CSV 解析器（如 Python `csv` 模块）处理。

> 🧠 **核心直觉**：`cut` 专攻严格单字节分隔与定宽偏移切片，记住三大硬规则——无分隔符行需 `-s` 过滤、输出永不重排列序、遇连续变长空格立刻换 `awk`。

<details class="micro-quiz">
<summary>🤔 现场微思考：执行 <code>cut -d ':' -f 7,1 /etc/passwd | head -n 1</code>，结果是 <code>/bin/sh:root</code> 还是 <code>root:/bin/sh</code>？为什么？</summary>

结果是 `root:/bin/sh`。POSIX 规定 `cut` 是按从左到右流式扫描并立即吐出命中列的工具，绝不缓存重排字段顺序，因此 `-f 7,1` 与 `-f 1,7` 输出完全相同。只要业务需要调换列序或改写输出分隔符，直接改用 `awk -F ':' '{print $7 ":" $1}'` 即可。

</details>
