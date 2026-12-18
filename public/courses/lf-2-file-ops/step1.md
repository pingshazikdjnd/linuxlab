自动化部署脚本第一次跑通、第二次重跑却因 `mkdir: File exists` 直接报错中断；而容器探针里一句不起眼的 `touch /tmp/worker.healthy`，却能让监控秒懂服务是否卡死——这两个基础命令背后，藏着**幂等性**与**时间戳**的设计哲学。

## `mkdir -p`：为什么脚本里永远推荐带 `-p`

不带参数的 `mkdir a/b/c` 要求父目录 `a/b` 必须提前存在，而且目标目录一旦已存在就会返回非零退出码导致脚本中止。加上 POSIX 标准选项 `-p`（parents）后，`mkdir` 会逐级调用 `mkdir()` 系统调用补齐缺失父目录；若目标已存在则静默返回 `0`（成功），完美满足部署脚本追求的**幂等性（Idempotency）**。

在 `/root/lab_ops` 工作区一次建好 `src` 与 `backup` 两个子目录：

```bash
mkdir -p /root/lab_ops/project/src /root/lab_ops/project/backup
```{{exec}}

预期输出与观察要点：无任何输出即代表创建成功（Linux 遵循“无消息即好消息”的静默哲学；如果再次执行同一条命令，同样不会报错）。

## `touch` 的真相：时间戳更新器

很多人把 `touch` 当成“新建空文件命令”，但它的原始职责其实是调用 `utimensat()` 系统调用刷新文件的访问时间（`atime`）与修改时间（`mtime`）。只有在目标路径不存在时，`touch` 才会通过 `open(path, O_CREAT | O_WRONLY, 0666)` 顺手创建一个 0 字节的空文件——**对已有文件执行 `touch` 绝不会清空内容**。

新建普通文件的默认权限由 `0666 & ~umask` 算出（默认 `umask` 为 `0022` 时得到 `0644`），目录则为 `0777 & ~umask`（得到 `0755`）。

一次性创建两个空文件并观察权限与字节大小：

```bash
touch /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/README.md
ls -la /root/lab_ops/project/src
```{{exec}}

预期输出与观察要点：

~~~text
total 8
drwxr-xr-x    2 root     root            80 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
-rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
-rw-r--r--    1 root     root             0 Dec 17 15:00 app.conf
~~~

核对两个细节：新建普通文件大小为 `0` 字节、权限为 `-rw-r--r--`（`644`），目录权限为 `drwxr-xr-x`（`755`）。

> 💡 **工程实战用法**：线上常把 `touch` 用在两类场景——① 容器探针或常驻 Worker 定期 `touch /tmp/worker.healthy` 刷新心跳时间戳，外部监控通过检查 mtime 判断进程是否假死；② 触发 `make` 或文件监听器的增量重编译。

> 💡 **GNU/Linux 生产环境对照**：在 Bash 中可以借助花括号展开一次创建多分支目录，如 `mkdir -p project/{src,backup,logs}`；但本机 BusyBox `ash` 不支持花括号展开（会把 `{src,backup}` 当成字面目录名！），编写可移植 POSIX 脚本时务必把每个路径参数显式写全。

> 🧠 **核心直觉**：`mkdir -p` 用幂等性保护自动化脚本，而 `touch` 的本质是拨动时间戳——不存在才新建，已存在绝不毁数据。
