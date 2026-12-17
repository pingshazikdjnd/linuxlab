本步清理实验中的过期临时文件与测试副本目录，深入剖析 `unlink()` 释放空间的真实条件，并建立防范毁灭性误删的工程习惯。

### 没有回收站：`rm` 与 `unlink()` 底层真相

Linux 命令行没有“回收站”。执行 `rm` 删除普通文件时，它调用 `unlink()` 系统调用移除目录中的文件名映射（dentry），并将对应 inode 的硬链接计数减 1；删除目录则借助 `rmdir()` 或在 `-r` 递归模式下先清空子项再删目录。

一个在运维值班时极易碰到的现象：**明明用 `rm` 删掉了几十 GB 的大日志文件，`df` 看磁盘占用却纹丝不动！**

原因就在于内核释放磁盘块必须**同时满足两个条件**：
1. 该 inode 的硬链接数（`i_nlink`）降为 `0`；
2. 没有任何正在运行的进程持有指向该 inode 的打开文件描述符（`fd`）。

只要服务进程还抓着那个已删除日志的句柄，数据块就不会归还文件系统——此时需要通知服务重载日志（如 `kill -USR1`）或重启进程；或者一开始就不该 `rm`，而是用 `: > app.log` 原地截断清空。

### 精准清理目标文件与目录

- `rm -f`：强制删除，目标不存在时不报错且不弹交互确认。
- `rm -rf`：递归强制删除整个目录及其全部子内容（最具破坏力的组合）。

清理过期的 `obsolete.tmp` 与上一步创建的副本目录 `src_copy`：

```bash
rm -f /root/lab_ops/templates/obsolete.tmp
rm -rf /root/lab_ops/project/src_copy
ls -la /root/lab_ops/templates /root/lab_ops/project
```{{exec}}

预期输出：

~~~text
/root/lab_ops/project:
total 12
drwxr-xr-x    4 root     root            80 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
drwxr-xr-x    2 root     root            60 Dec 17 15:00 backup
drwxr-xr-x    2 root     root            80 Dec 17 15:00 src

/root/lab_ops/templates:
total 8
drwxr-xr-x    2 root     root            60 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
-rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf
~~~

确认 `obsolete.tmp` 与 `src_copy` 均已消失，而 `base.conf` 和 `src/service.conf` 完好保留。

### 生产环境防删库的三条铁律

> ❌ **经典灾难 1 — 变量未定义**：脚本里写 `rm -rf $BUILD_DIR/*`，如果 `$BUILD_DIR` 拼错或为空，Shell 展开后就变成 `rm -rf /*`！务必使用 POSIX 参数断言 `${BUILD_DIR:?BUILD_DIR is unset}`，变量为空时 Shell 直接中止执行：
> ~~~bash
> rm -rf "${BUILD_DIR:?must be set}"/*
> ~~~

> ❌ **经典灾难 2 — 多敲一个空格**：`rm -rf / tmp/cache` 会把 `/` 和 `tmp/cache` 当作两个独立参数。删除通配符前先用 `ls` 或 `echo` 预览展开结果，养成先看再删的肌肉记忆。

> 💡 **特殊文件名技巧**：若误创建了以 `-` 开头的文件（如 `-rf`），直接 `rm -rf` 会被解析为选项。使用双横杠 `--` 结束选项解析（`rm -- -rf`）或加上路径前缀（`rm ./-rf`）即可安全删除。现代 GNU `rm` 默认启用 `--preserve-root` 拦截直接 `rm -rf /`，但对 `rm -rf /*` 依然无能为力。
