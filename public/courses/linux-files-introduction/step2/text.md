线上排障时，有人想用 `grep -v '^#' app.conf > app.conf` 把配置文件里的注释行就地剔除，敲完回车再 `cat` 一看，整份配置竟变成了 **0 字节空白**；还有人准备往 `/etc/hosts` 末尾追加一条域名解析，手一滑把 `>>` 敲成了单箭头 `>`，直接抹平了整台机器的本地解析表。想要彻底告别这类“一箭头毁所有”的事故，必须看穿 Shell 重定向在进程启动前究竟对文件描述符动了什么手脚。

## 底层原理：进程 FD 表与 Shell 重定向执行时序

Linux 为每一个新建进程默认打开三条标准数据流，并登记在进程私有的**文件描述符表**（File Descriptor Table）前三个槽位：

~~~text
  默认状态（无重定向）                         执行 echo "amazing" > /etc/my-second-file 时
  ┌─────────────────────────┐                 ┌──────────────────────────────────────────────┐
  │ 进程 FD 表               │                 │ 步骤 A（命令启动之前！Shell 抢先执行）：      │
  │  FD 0 (stdin)  ──▶ 键盘 │                 │   open("/etc/my-second-file",                │
  │  FD 1 (stdout) ──▶ 终端 │                 │        O_WRONLY | O_CREAT | O_TRUNC, 0666)   │
  │  FD 2 (stderr) ──▶ 终端 │                 │   -> 原文件若有内容，此刻已瞬间清零！         │
  └─────────────────────────┘                 │ 步骤 B：dup2() 把 FD 1 从终端改绑到目标文件   │
                                              │ 步骤 C：execve() 启动 echo，向 FD 1 写出文本 │
                                              └──────────────────────────────────────────────┘
~~~

看懂这张时序图，很多令人费解的现象都会瞬间豁然开朗：
1. **被执行的命令本身根本不知道自己在写文件**：`echo` 照常往 FD 1 写入 `"amazing\n"`，至于 FD 1 背后连着终端屏幕、管道还是磁盘文件，全由 Shell 在 `exec` 之前悄悄换好。
2. **单箭头 `>` 与双箭头 `>>` 的内核标志差异**：

| 操作符 | 底层 `open()` 标志位 | 文件已存在时的行为 | 典型生产场景 |
| --- | --- | --- | --- |
| `>` | `O_WRONLY \| O_CREAT \| O_TRUNC` | **在命令运行前立即截断清零原内容** | 生成全新配置文件、导出覆盖型报表 |
| `>>` | `O_WRONLY \| O_CREAT \| O_APPEND` | **保留原内容，每次 `write()` 由内核原子寻址到文件末尾追加** | 写入持续运行日志、向 `~/.profile` 或 `/etc/hosts` 追加配置 |

3. **为什么 `>>` 在多进程写日志时更安全？** 带有 `O_APPEND` 标志时，内核保证“移动到当前文件末尾 + 写入字节”是一个原子步骤，避免两个并发进程互相覆盖对方刚写下的末尾偏移量。

## 实操演练：体验覆写（`>`）与追加（`>>`）落盘

先使用覆盖重定向 `>` 创建 `/etc/my-second-file` 并写入 `amazing`：

```bash
echo "amazing" > /etc/my-second-file
```{{exec}}

接着使用追加重定向 `>>` 在保留首行的前提下追加第二行，并立即用 `cat` 核验落盘内容：

```bash
echo "redirect-append-ok" >> /etc/my-second-file && cat /etc/my-second-file
```{{exec}}

**预期输出与观察要点**：
- `cat /etc/my-second-file` 完整打印两行：第 1 行为 `amazing`，第 2 行为 `redirect-append-ok`；
- 如果把第二条命令里的 `>>` 误敲成单箭头 `>`，第 1 行的 `amazing` 会在 `echo` 启动前被立即抹除，不仅丢失数据，本步自动验收也会因此失败。

> 💡 **生产防呆技巧（`noclobber` 模式）**：在交互式 Shell 中执行 `set -C`（开启 `noclobber`）后，再用 `>` 覆写已存在文件会被 Shell 直接拒绝报错，替你挡掉 90% 的手滑覆写；确认真的要覆盖时，显式写成 `>|` 即可放行（用 `set +C` 可关闭该保护）。

## 生产避坑与高危反模式

> ❌ **高危反模式 1：原地读写同一文件 `grep -v '^#' app.conf > app.conf`**
> 如上方时序图所示，Shell 会在 `grep` 还没来得及打开 `app.conf` 读取第一字节之前，就先用 `O_TRUNC` 把 `app.conf` 截断成了 0 字节！轮到 `grep` 真正读取时，读到的是一份空文件，最终落盘结果自然还是空的。正确做法是先写入同目录临时文件再原子切换：`grep -v '^#' app.conf > app.conf.tmp && mv app.conf.tmp app.conf`（GNU 环境也可安装 `moreutils` 使用 `| sponge app.conf`）。

> ❌ **高危反模式 2：把 `> app.log 2>&1` 写反成 `2>&1 > app.log`**
> 重定向按**从左到右**顺序求值：`> app.log 2>&1` 先把 FD 1 指向文件，再把 FD 2 复制为 FD 1 的当前指向（同样指向文件）；一旦写反成 `2>&1 > app.log`，FD 2 会先绑定到当时的终端屏幕，接着只有 FD 1 改指文件——结果报错信息依然满屏飞，根本没进日志！

> 🧠 **核心直觉**：Shell 总是在命令真正运行前就按从左到右的顺序完成 FD 改绑与 `O_TRUNC` 截断，因此牢记“追加必用 `>>`、严禁 `cmd f > f`、合并输出永远写 `> file 2>&1`”。

<details class="micro-quiz">
<summary>🤔 现场微思考：你想把 <code>/etc/my-second-file</code> 排序后直接存回原文件，执行 <code>sort /etc/my-second-file &gt; /etc/my-second-file</code> 后为什么文件变成了 0 字节？如何安全改写？</summary>

因为 Shell 在启动 `sort` 进程之前就先处理了 `> /etc/my-second-file`，以 `O_TRUNC` 标志把原文件立刻清空；等 `sort` 真正打开它读取输入时，里面已经一个字节都不剩了。跨平台最安全的写法是先落盘到同目录临时文件再 `mv` 原子替换：`sort /etc/my-second-file > /etc/my-second-file.tmp && mv /etc/my-second-file.tmp /etc/my-second-file`（`sort` 也原生提供 `-o` 选项支持安全的同文件输出 `sort -o file file`）。

</details>
