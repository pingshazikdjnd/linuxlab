本步将在预置的 `/root/lab_search` 目录中练习 `find` 的多维条件组合与安全批量清理，并理解其遍历文件系统的真实性能开销。

### VFS 目录遍历与 I/O 代价

`find` 不依赖任何离线索引，而是实时从指定起点递归调用 `getdents()` 读取目录项，并对每个节点调用 `lstat()` 获取 inode 元数据（文件类型、字节大小、修改时间、权限位）。

正因为是实时扫描，搜索结果绝对新鲜，但在存有数千万文件的生产服务器上执行 `find / -name ...` 会引发大量随机磁盘 I/O 并冲刷内核的 dentry/inode 缓存。工程上的第一原则是**尽量收窄起始路径，并配合 `-maxdepth` 限制递归深度**。

### 按类型、通配符与文件大小精准定位

注意 `-name` 后的通配符**必须用引号包起来**（`"*.log"`），否则 Shell 会抢在 `find` 启动前把 `*.log` 展开成当前目录的匹配文件。

先找出实验目录下所有日志文件，再定位体积超过 `10k` 的临时转储文件：

```bash
find /root/lab_search -type f -name "*.log"
find /root/lab_search -type f -size +10k
```{{exec}}

预期输出：

~~~text
/root/lab_search/logs/app.log
/root/lab_search/logs/worker.log
/root/lab_search/tmp/big_dump.tmp
~~~

> 💡 **GNU/Linux 生产环境对照**：GNU `find` 支持 `-size +100M`、`-size +1G` 以及 `-iname`（忽略大小写）和 `-delete` 动作；本机 BusyBox `find` 的 `-size` 不支持 `M`/`G` 单位（会报 `invalid number`），必须换算为 `k`（如 `10MB` 写作 `-size +10240k`），且不支持 `-delete`。

### 安全批量处理：`-exec ... {} +`

清理旧临时文件或过期日志时，推荐使用 POSIX 标准的 `-exec ... {} +` 语法：
- `{}` 是当前命中路径的占位符；
- 结尾用 `\;` 时，每命中 1 个文件就 `fork()` 一次命令，文件多时开销极大；
- 结尾用 `+` 时，`find` 会像 `xargs` 一样把多个文件路径打包成尽量少的批次传入单个命令，同时**天然免疫文件名中的空格与换行符**！

安全清理 `/root/lab_search/tmp` 目录下的全部 `.tmp` 文件并核验结果：

```bash
find /root/lab_search/tmp -type f -name "*.tmp" -exec rm -f {} +
ls -la /root/lab_search/tmp
```{{exec}}

预期输出：

~~~text
total 4
drwxr-xr-x    2 root     root            40 Dec 17 15:00 .
drwxr-xr-x    5 root     root           100 Dec 17 15:00 ..
~~~

`big_dump.tmp` 与 `old.tmp` 均已清空，而 `logs/` 与 `conf/` 毫发无损。

> ⚠️ **管道陷阱与生产习惯**：若必须把 `find` 结果交给 `xargs` 处理，切忌直接写 `find . -name "*.tmp" | xargs rm`，因为遇到含空格的文件名（如 `my report.tmp`）会被拆成两个错误路径。GNU 环境下应始终成对使用 `-print0 | xargs -0`（以 NUL 字节分隔）；在执行批量删除前，先去掉 `-exec rm` 单纯跑一遍 `find` 确认命中清单，永远比事后恢复备份省心。
