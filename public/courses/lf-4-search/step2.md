如果说 `find` 负责“找文件”，那么 `grep`（Global Regular Expression Print）就是“翻内容”。本步将在 `/root/lab_search/logs` 中实战高频率日志过滤组合，并掌握它在脚本判断中的退出码约定。

### 流式逐行匹配引擎

与编辑器把整份文件载入内存不同，`grep` 是纯粹的**流式逐行过滤器**：通过标准读缓冲逐行扫描输入，结合 Boyer-Moore 等快速字符串跳转算法或正则状态机匹配目标模式。因此哪怕面对几十 GB 的生产日志文件，`grep` 依然只占用极少内存，绝不会触发 OOM。

### 高频核心选项组合

先对 `app.log` 做忽略大小写检索（`-i`）并打印行号（`-n`），注意日志里同时存在大写的 `ERROR` 与小写的 `error`：

```bash
grep -in "error" /root/lab_search/logs/app.log
```{{exec}}

预期输出：

~~~text
3:2026-12-17 10:01:45 ERROR db timeout host=10.0.0.5
4:2026-12-17 10:02:05 error redis connection refused
~~~

排查跨多份日志的故障时，可以结合 `-r`（递归目录）与 `-E`（启用扩展正则 ERE，直接支持 `|` 逻辑或、`+`、`?` 等元字符）：

```bash
grep -rnE "WARN|ERROR" /root/lab_search/logs
```{{exec}}

预期输出：

~~~text
/root/lab_search/logs/app.log:2:2026-12-17 10:01:12 WARN  slow sql cost=450ms
/root/lab_search/logs/app.log:3:2026-12-17 10:01:45 ERROR db timeout host=10.0.0.5
/root/lab_search/logs/app.log:4:2026-12-17 10:02:05 error redis connection refused
/root/lab_search/logs/worker.log:1:2026-12-17 10:03:00 ERROR worker OOM killed
~~~

另外两个值班利器是**反向过滤 `-v`**（屏蔽海量 `INFO` 噪音或配置文件里的 `#` 注释行）和**匹配计数 `-c`**（快速统计报错次数）：

```bash
grep -v "INFO" /root/lab_search/logs/app.log
grep -ci "error" /root/lab_search/logs/app.log
```{{exec}}

预期输出：

~~~text
2026-12-17 10:01:12 WARN  slow sql cost=450ms
2026-12-17 10:01:45 ERROR db timeout host=10.0.0.5
2026-12-17 10:02:05 error redis connection refused
2
~~~

### 脚本里的退出码契约

`grep` 的退出状态码（`$?`）严格遵循 POSIX 规范：
- `0`：至少命中一行；
- `1`：没有找到任何匹配；
- `2`：发生错误（如文件不存在、正则语法非法）。

因此在 Shell 条件判断中，应使用静默模式 `-q` 直接测试是否包含某配置，既不刷屏又在命中首行后立刻退出：

~~~bash
if grep -q '^mode=prod$' /root/lab_search/conf/app.conf; then
  echo "当前为生产配置"
fi
~~~

> 💡 **GNU/Linux 生产环境对照**：排查线上报错堆栈时，GNU `grep` 的上下文参数极为关键：`-A 5`（显示命中后 5 行）、`-B 3`（前 3 行）、`-C 5`（前后各 5 行），以及 `--include="*.log"` 限定递归文件后缀。在超大代码库中，工程团队也常使用多线程且自动忽略 `.gitignore` 的 `rg`（ripgrep）。

> ⚠️ **经典反模式 — UUOC（无意义的 `cat`）**：新手常写出 `cat app.log | grep ERROR`。这不仅多启动了一个 `cat` 进程并经过一次无谓的管道内核拷贝，还会让 `grep` 失去文件名信息与大文件 `mmap`/寻道优化。除非在多步管道中段处理标准输入，否则永远直接把文件路径传给 `grep`。
