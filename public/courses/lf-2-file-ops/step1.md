本步将在 `/root/lab_ops` 下练习用 `mkdir -p` 幂等地构建多级目录树，并用 `touch` 创建空文件、理解其真正的设计初衷。

### `mkdir -p`：为什么脚本里永远推荐带 `-p`

不带参数的 `mkdir a/b/c` 要求父目录 `a/b` 必须预先存在，而且一旦目标目录已经存在就会返回非零退出码报错。加上 POSIX 标准选项 `-p`（parents）后，`mkdir` 会逐级调用 `mkdir()` 系统调用补齐缺失的父目录；如果目录已存在，它也静默返回 `0`（成功），这正是自动化部署脚本追求的**幂等性（Idempotency）**。

在实验工作区一次建好 `src` 与 `backup` 两个子目录：

```bash
mkdir -p /root/lab_ops/project/src /root/lab_ops/project/backup
```{{exec}}

预期输出：无输出即代表执行成功（Linux 遵循“无消息即好消息”的静默哲学）。

### `touch` 的真相：时间戳更新器

很多人以为 `touch` 是“新建文件命令”，实际上它的原始职责是调用 `utimensat()` 系统调用更新文件的访问时间（`atime`）与修改时间（`mtime`）。只有在目标路径不存在时，`touch` 才会通过 `open(path, O_CREAT | O_WRONLY, 0666)` 顺手创建一个 0 字节的空文件。

新建的普通文件权限默认为 `0666 & ~umask`（默认 `umask` 为 `0022` 时得到 `0644`），目录则为 `0777 & ~umask`（得到 `0755`）。

一次性创建两个空文件并检查结果：

```bash
touch /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/README.md
ls -la /root/lab_ops/project/src
```{{exec}}

预期输出：

~~~text
total 8
drwxr-xr-x    2 root     root            80 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
-rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
-rw-r--r--    1 root     root             0 Dec 17 15:00 app.conf
~~~

观察要点：新文件大小为 `0` 字节，权限为 `-rw-r--r--`（644），目录权限为 `drwxr-xr-x`（755）。

> 💡 **工程实战用法**：在线上服务中，`touch` 常用于两类经典场景——① 容器探针或定时任务通过 `touch /tmp/worker.healthy` 刷新心跳时间戳，监控脚本检查文件 mtime 判断进程是否卡死；② 触发 `make` 或文件监听器的增量重编译。

> 💡 **GNU/Linux 生产环境对照**：在 Bash 中可以借助花括号展开一次创建更复杂的目录结构，例如 `mkdir -p project/{src,backup,logs}`；而本机 BusyBox `ash` 不支持花括号展开（会把 `{src,backup}` 当作字面文件名！），编写跨平台 POSIX 脚本时请显式写出各个路径参数。
