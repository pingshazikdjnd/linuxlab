很多初学者第一次把只有一百多字节的配置文件打成 `app.tar`，一看体积竟然暴涨到 `10 KB`，以为命令敲错了；更糟的是，有人打包时直接传入绝对路径甚至加了 `-P`，结果把包传到测试机一解压，直接覆盖了系统的真实目录。

## 为什么打包（Archive）不等于压缩（Compress）

`tar` 源自 **Tape Archive（磁带归档）**。遵循“每个工具只做好一件事”的 Unix 哲学，Linux 把“归档”和“压缩”彻底解耦成两步：

~~~text
app/ 目录树 ──▶ [ tar 归档 ] ──▶ 连续字节流（保留目录/权限/属主/时间，不做压缩）
  ┌──────────────┬────────────────────┬──────────────┬───────────────────┬─────────────┐
  │ 512B 文件头   │ 数据块 + 0 字节对齐 │ 512B 文件头   │ 数据块 + 0 字节对齐│ 1024B 结束块 │
  └──────────────┴────────────────────┴──────────────┴───────────────────┴─────────────┘
                                             │
                                             ▼ (按需交给单一字节流压缩器)
                                    [ gzip / xz / zstd ] ──▶ .tar.gz / .tar.xz / .tar.zst
~~~

- **`tar` 只管打包**：把成百上千个零散文件连同权限位、UID/GID、软链接与修改时间，按 **512 字节对齐的 POSIX ustar 头部 + 数据块**串成一个顺序字节流；因为头部和块对齐填充，未压缩的 `.tar` 往往比原文件总和更大。
- **`gzip`/`xz`/`zstd` 只管压缩**：它们只认单个连续字节流，完全不管目录树和权限元数据。两者组合，才构成经典的 `.tar.gz` 生态。

## 核心选项与 `-C` 干净封装

| 选项 | 含义 |
| :--- | :--- |
| `-c` | Create，创建新归档 |
| `-t` | List，仅列出归档目录清单而不解包 |
| `-v` | Verbose，输出处理到的每个文件路径 |
| `-f <file>` | 指定归档文件名（**`-f` 后必须紧跟文件名**；写 `-` 代表标准输入/输出） |
| `-C <dir>` | 先切换工作目录到 `<dir>` 再执行打包或解包，避免包内混入冗长绝对前缀 |

将预置的 `/root/lab_tar/app` 打包为 `/root/lab_tar/app.tar`，随后查看内部清单与真实体积：

```bash
tar -C /root/lab_tar -cvf /root/lab_tar/app.tar app
tar -tvf /root/lab_tar/app.tar
ls -lh /root/lab_tar/app.tar
```{{exec}}

**预期输出与观察要点**：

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

盯紧两个细节：
1. 借助 `-C /root/lab_tar app`，包内路径全部干净地收束在 `app/` 顶层目录下，没有夹带 `root/lab_tar/` 这种环境强耦合前缀；
2. 原始文件加起来不到 200 字节，`app.tar` 却占 `10.0K`——这正是磁带时代遗留的 **20 × 512B = 10 KB 阻塞因子**（blocking factor）零填充，也直接证明 `tar` 自身不做任何压缩。

> ⚠️ **绝对路径打包反模式**：若直接执行 `tar -cvf backup.tar /etc/nginx`，现代 `tar` 默认会自动剥离前导 `/`（提示 `Removing leading '/'`）防止误覆盖；如果有人强行加 `-P` 保留绝对路径，将来在另一台机器上解压时就会把对方真实的 `/etc/nginx` 覆盖酿成故障。始终用 `-C <父目录> <相对目录名>` 是最干净的打包习惯。

> 🧠 **核心直觉**：`tar` 负责把目录树与元数据序列化为 512 字节对齐的顺序流，本身不省空间；养成 `-C <父目录> <子目录>` 的打包肌肉记忆，能从源头杜绝路径污染。
