线上磁盘告警时，新手在根目录敲下一句 `find / -name "*.tmp"`，还没等结果出来，生产机的随机 IOPS 就先被打满拖慢业务；另一类常见事故则是清理脚本里忘了给通配符加引号，让 Shell 提前展开，结果漏删甚至误删目标之外的文件。

## VFS 目录遍历与 I/O 代价

`find` 不依赖任何离线索引数据库，而是从你指定的起点目录实时向下遍历整个 VFS（虚拟文件系统）目录树：

~~~text
find <起始目录> <过滤条件> <动作>
  │
  ├──▶ getdents() 逐层读取目录项（文件名列表）
  ├──▶ lstat()    逐个查询 inode 元数据（类型 / 体积 / 权限 / mtime）
  └──▶ 命中后触发 -print / -exec 动作
~~~

因为结果 100% 实时新鲜，`find` 是线上定位大文件与清理过期产物的首选；但在存有数百万小文件的生产磁盘上扫全盘 `/` 会瞬间制造海量随机读，并把内核热数据从 dentry/inode 缓存中全部冲刷出去。工程铁律只有一条：**尽量把起点路径收窄到具体业务目录，必要时加 `-maxdepth` 限深**。

## 按类型、通配符与文件大小精准定位

使用 `-name` 匹配模式时，**通配符必须用引号包起来**（如 `"*.log"`），防止 Shell 在启动 `find` 之前抢先在当前工作目录把 `*.log` 展开掉。

先在预置的 `/root/lab_search` 目录中找出所有日志文件，再揪出体积超过 `10k` 的临时转储文件：

```bash
find /root/lab_search -type f -name "*.log"
find /root/lab_search -type f -size +10k
```{{exec}}

**预期输出与观察要点**：

~~~text
/root/lab_search/logs/app.log
/root/lab_search/logs/worker.log
/root/lab_search/tmp/big_dump.tmp
~~~

前两行命中所有普通文件（`-type f`）且后缀为 `.log` 的日志；第三行仅命中 `20 KiB` 的 `big_dump.tmp`，而同目录下只有几字节的 `old.tmp` 被 `-size +10k` 精准筛除。

> 💡 **GNU/Linux 生产环境对照**：标准 GNU `find` 支持 `-size +100M`、`-size +1G`、忽略大小写的 `-iname` 以及 `-delete` 动作；本机 BusyBox `find` 的 `-size` 不支持 `M`/`G` 单位（会直接报 `invalid number`），必须换算为 `k`（例如 `10 MiB` 写作 `-size +10240k`），也不支持 `-delete`。

## 安全批量处理：`-exec ... {} +`

定位到过期临时文件后，批量清理首选 POSIX 标准的 `-exec <命令> {} +`：
- `{}` 代表命中的文件路径占位符；
- 结尾写 `\;` 时，每命中 1 个文件就 `fork()` 一次新进程，面对上万个文件时进程创建开销极大；
- 结尾写 `+` 时，`find` 会像 `xargs` 一样把多个路径按内核参数上限分批塞给单个命令，既高效又**天然免疫文件名中的空格与换行符**。

安全清空 `/root/lab_search/tmp` 下的全部 `.tmp` 文件并复核目录状态：

```bash
find /root/lab_search/tmp -type f -name "*.tmp" -exec rm -f {} +
ls -la /root/lab_search/tmp
```{{exec}}

**预期输出与观察要点**：

~~~text
total 4
drwxr-xr-x    2 root     root            40 Dec 17 15:00 .
drwxr-xr-x    5 root     root           100 Dec 17 15:00 ..
~~~

`big_dump.tmp` 与 `old.tmp` 已全部清除，而同级的 `logs/` 与 `conf/` 毫发无损。

> ⚠️ **管道陷阱与删除前预演习惯**：若必须把 `find` 结果送进 `xargs`，切忌写 `find . -name "*.tmp" | xargs rm`——一旦遇到带空格的文件名（如 `my report.tmp`），`xargs` 会把它拆成两个错误路径。GNU 环境下务必成对使用 `-print0 | xargs -0`（以 NUL 字节分隔）；凡是带 `rm` 的批量动作，**先去掉 `-exec rm` 空跑一遍 `find` 核对命中清单**，永远比事后找备份省心。

> 🧠 **核心直觉**：`find` 是实时 VFS 遍历而非离线查表——收窄起始路径、引号锁住通配符、删除前先空跑清单，是生产搜索的三条保命习惯。
