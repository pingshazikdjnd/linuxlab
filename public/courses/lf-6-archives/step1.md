本步将使用 `tar` 把 `/root/lab_tar/app` 目录整棵封装为单一归档文件 `app.tar`，并理解 Unix 为何把“打包”与“压缩”拆分成两件独立的事。

### 为什么打包（Archive）不等于压缩（Compress）

`tar` 源自 **Tape Archive（磁带归档）**。遵循“一个工具只做好一件事”的 Unix 哲学：
- **`tar` 只负责打包**：把成百上千个分散的文件、目录、权限位、UID/GID、软链接与修改时间，按 **512 字节对齐的 POSIX ustar 文件头 + 原始数据块**顺序拼接成一个连续字节流。它本身**不做任何压缩**，反而会因为文件头和块填充略微增加体积。
- **`gzip`/`xz`/`zstd` 只负责压缩**：它们只处理单个字节流，完全不懂目录树与权限元数据。两者协作，才构成了经典的 `.tar.gz` / `.tar.xz`。

### 核心选项与 `-C` 干净封装

| 选项 | 含义 |
| :--- | :--- |
| `-c` | Create，创建新归档 |
| `-t` | List，仅列出归档目录清单而不解压 |
| `-v` | Verbose，打印处理到的每个文件路径 |
| `-f <file>` | 指定归档文件名（**`-f` 后面必须紧跟目标文件名**；写 `-` 表示标准输入/输出） |
| `-C <dir>` | 先切换到 `<dir>` 再执行打包或解压，避免在归档里带入冗长的绝对前缀 |

将 `/root/lab_tar/app` 打包为 `/root/lab_tar/app.tar`，再查看清单与体积：

```bash
tar -C /root/lab_tar -cvf /root/lab_tar/app.tar app
tar -tvf /root/lab_tar/app.tar
ls -lh /root/lab_tar/app.tar
```{{exec}}

预期输出：

~~~text
app/
app/README.txt
app/conf/
app/conf/app.conf
app/logs/
app/logs/boot.log
drwxr-xr-x root/root         0 2026-12-17 15:00 app/
-rw-r--r-- root/root        24 2026-12-17 15:00 app/README.txt
drwxr-xr-x root/root         0 2026-12-17 15:00 app/conf/
-rw-r--r-- root/root        29 2026-12-17 15:00 app/conf/app.conf
drwxr-xr-x root/root         0 2026-12-17 15:00 app/logs/
-rw-r--r-- root/root       100 2026-12-17 15:00 app/logs/boot.log
-rw-r--r--    1 root     root       10.0K Dec 17 15:00 /root/lab_tar/app.tar
~~~

观察两个细节：
1. 由于使用了 `-C /root/lab_tar app`，包内路径统一以 `app/` 开头，既整洁又不会污染外部目录；
2. 明明原始文本只有一百多字节，`app.tar` 却有 `10.0K`——这正是 `tar` 传统磁带 **20 × 512B = 10KB 阻塞因子（blocking factor）**填充的结果，也说明它尚未压缩。

> ⚠️ **绝对路径打包反模式**：若直接执行 `tar -cvf backup.tar /etc/nginx`，现代 `tar` 默认会自动剥离前导 `/`（提示 `Removing leading '/'`）防止误覆盖；如果有人强行加上 `-P` 保留绝对路径，将来在另一台机器上解压时就会把对方真实的 `/etc/nginx` 覆盖酿成故障。坚持用 `-C <父目录> <相对目录名>` 是最稳妥的打包姿势。
