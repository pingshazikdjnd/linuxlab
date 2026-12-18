凌晨三点收到磁盘 100% 告警，你火速 `rm -f` 删掉了 50 GB 的业务大日志，转头一敲 `df -h`，磁盘占用率竟然纹丝不动——文件明明从目录里消失了，空间究竟卡在哪里？

## 没有回收站：`rm` 与 `unlink()` 释放空间的真相

Linux 命令行没有“回收站”。执行 `rm` 删除普通文件时，它调用 `unlink()` 系统调用移除目录中的文件名映射（dentry），并将对应 inode 的硬链接计数（`i_nlink`）减 1；删除目录则借助 `rmdir()` 或在 `-r` 递归模式下先清空子项再删目录。

内核真正把磁盘数据块还给文件系统，必须**同时满足两个条件**：

~~~text
rm app.log ──▶ unlink() 摘除文件名，i_nlink 减 1
                    │
                    ├── i_nlink == 0 且 进程打开句柄数 == 0 ──▶ 立即回收 Inode 与磁盘块
                    └── 仍有服务进程持有打开的 fd           ──▶ 目录里看不到，但空间照占不误！
~~~

这就是删完 50 GB 日志 `df` 仍满盘的元凶：应用进程还死死抓着已删除文件的句柄（`fd`）。此时必须通知服务重载日志（如 `kill -USR1`）或重启进程才能释放空间；而从一开始更稳妥的做法是原地截断 `: > app.log`，而非直接 `rm`。

## 精准清理目标文件与目录

- `rm -f`：强制删除，目标不存在时不报错且不弹确认提示；
- `rm -rf`：递归强制删除整个目录树（命令行破坏力最强的组合）。

清理过期的 `obsolete.tmp` 与上一步复制出来的 `src_copy`，然后检查剩余目录树：

```bash
rm -f /root/lab_ops/templates/obsolete.tmp
rm -rf /root/lab_ops/project/src_copy
ls -la /root/lab_ops/templates /root/lab_ops/project
```{{exec}}

预期输出与观察要点：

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
drwxr-xr-x    3 root     root            60 Dec 17 15:00 ..
-rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf
~~~

核对输出：`obsolete.tmp` 与 `src_copy` 已彻底消失，而 `base.conf` 与 `src/service.conf` 毫发无损。

## 生产环境防删库的三条铁律

> ❌ **经典灾难 1 — 变量为空变成删根**：脚本里写 `rm -rf $BUILD_DIR/*`，一旦 `$BUILD_DIR` 拼错或未定义，展开瞬间就变成 `rm -rf /*`！务必使用 POSIX 参数断言 `${BUILD_DIR:?must be set}`，变量为空时 Shell 直接终止执行：
> ~~~bash
> rm -rf "${BUILD_DIR:?must be set}"/*
> ~~~

> ❌ **经典灾难 2 — 多敲一个空格**：`rm -rf / tmp/cache` 会被解析成删除 `/` 和 `tmp/cache` 两个目标。涉及通配符清理前，养成先用 `ls` 或 `echo` 预览展开结果的肌肉记忆。

> 💡 **GNU/Linux 生产环境对照**：若误建了以 `-` 开头的文件（如 `-rf`），直接 `rm -rf` 会被当成选项，用双横杠结束选项解析（`rm -- -rf`）或加路径前缀（`rm ./-rf`）即可安全删除。现代 GNU `rm` 默认开启 `--preserve-root` 拦住 `rm -rf /`，但对 `rm -rf /*` 依然无能为力。

> 🧠 **核心直觉**：`rm` 摘掉的只是目录里的文件名映射，唯有硬链接数与进程打开句柄同时归零，磁盘空间才会真正释放。

<details class="micro-quiz">
<summary>🤔 现场微思考：不重启正在持续写日志的服务，如何立刻把一个 30 GB 的活跃日志 app.log 释放出磁盘空间？</summary>

不要直接 `rm app.log`，因为服务进程仍持有它的打开句柄，空间不会被回收。正确做法是原地截断文件，例如执行 `: > app.log`（或在 GNU 环境用 `truncate -s 0 app.log`），它会保留原有 inode 和路径，直接把文件长度清零并释放底层磁盘块。前提是应用以追加模式（`O_APPEND`）打开日志，否则后续写入可能会从旧偏移量继续写，产生空洞文件。

</details>
