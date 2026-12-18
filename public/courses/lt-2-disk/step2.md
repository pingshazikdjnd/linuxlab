> ⚠️ **环境适配说明**：本关已通过初始化脚本在 `/root/disk_lab` 下预置了多个不同体积的模拟故障文件（总计约 384 KB，既能清晰对比体量，又为 3.7 MB 精简根分区保留充裕可用空间）。由于 BusyBox `sort` **不支持 `-h`（按人性化单位排序）**，本机必须使用 `du -k` 统一输出 KiB 数值，再交由 `sort -nr` 按纯数字降序排列。

## 告警现场：根分区使用率 99%，如何在 30 秒内锁定罪魁祸首并安全止血？

`df` 通过读取文件系统超级块（Superblock）元数据，瞬间告诉你“**哪块盘满了**”；但面对根目录下几十个子目录，要想在监控彻底红透前揪出“**到底是哪个目录、哪个文件吃光了空间**”，就必须用 `du`（Disk Usage）沿目录树逐层下钻——而且**最后一步“怎么清”决定了你是救火英雄还是制造二次事故**：

~~~text
[ 确认目标挂载点已满（如 / 或 /data） ]
                 │
                 ▼  Step 1: 一级目录按体积降序排行（生产必加 -x 防跨挂载点）
   du -k /target/* | sort -nr      (GNU: du -xh --max-depth=1 /target | sort -hr)
                 │
                 ▼  Step 2: 钻入 Top 1 目录核实大文件
          ls -lh <Top目录>
                 │
                 ▼  Step 3: 释放前的生死判断——该文件正被活进程写入吗？
        ┌────────┴────────┐
        ▼ 是 (日志/数据)   ▼ 否 (历史归档/临时 dump)
  严禁直接 rm -f !          安全清理 rm -f
  改用 : > <文件> 截断       (百万小文件改用 find ... | xargs rm -f)
  + 配置 logrotate 治本
~~~

## 实操一：用 `du -sh` 概览各子目录体量

先查看模拟故障目录 `/root/disk_lab` 下各个一级子项的总占用空间：

```bash
du -sh /root/disk_lab/*
```{{exec}}

**预期输出与观察要点**：
- `-s`（summary）只汇总每个参数的总大小，不展开下级子文件；`-h` 以 `K` / `M` 等单位展示。
- 你会看到 `/root/disk_lab/cache`（约 `96.0K`）、`/root/disk_lab/logs`（约 `256.0K`）、`/root/disk_lab/README.txt`、`/root/disk_lab/tmp`（约 `32.0K`）。
- 缺陷显而易见：当一级目录下有几十上百个子目录时，输出按字母顺序排列，肉眼很难立刻找出最大的 Top N。

## 实操二：用 `du -k | sort -nr` 精准排序定位 Top 目录

将单位统一为 KiB（`-k`），配合管道交给 `sort -nr`（`-n` 按数值而非字典序，`-r` 降序），瞬间揪出体积第一的罪魁祸首：

```bash
du -k /root/disk_lab/* | sort -nr
```{{exec}}

**预期输出与观察要点**：
- 第一行就是体积最大的目录：`256    /root/disk_lab/logs`（含元数据块约 257–260），其次是 `96    /root/disk_lab/cache` 和 `32    /root/disk_lab/tmp`。
- **为什么要加 `-n`？** 如果只写 `sort -r`（按字符字典序），`96` 会排在 `256` 前面（因为字符 `'9' > '2'`），这在排障时会造成极其危险的误判。

继续下钻 `/root/disk_lab/logs`，核实具体的大日志文件：

```bash
ls -lh /root/disk_lab/logs
```{{exec}}

**预期输出与观察要点**：
- 可以看到 `app-error.log` 大小恰好为 `256.0K`（在真实线上，这里往往是一个忘记配置 `logrotate` 的几十 GB 级 `catalina.out` 或 `nginx-access.log`）。

> 💡 **GNU/Linux 生产环境对照**：完整发行版的 GNU `coreutils` 支持 `sort -h`（人类可读单位排序）与 `du --max-depth=1`（或 `-d 1`），以及 **`-x`（不跨越其他文件系统挂载点）**——在根目录 `/` 排查时强烈建议带上 `-x`，避免扫描 `/proc`、`/sys` 或动辄数十 TB 的 NFS 数据盘：
> ```bash
> du -xh --max-depth=1 / | sort -hr | head -n 15
> ```
> 若需要交互式钻取大目录，生产运维也常安装 `ncdu` 工具。

## 线上清理大日志的“生死红线”

揪出几十 GB 的异常大日志后，**千万别条件反射直接敲 `rm -f app-error.log`**！

> ❌ **线上反模式：直接 `rm` 正在被进程持续写入的日志文件**
> 当 Java / Nginx / MySQL 进程正打开着该日志文件的句柄（FD）时，直接 `rm` 只会删除文件名，**磁盘空间 1 字节都不会释放**，而且服务继续往看不见的匿名 inode 狂写，最终彻底把磁盘撑爆（详见下一关《文件描述符与占用追踪 (lsof / /proc/fd)》）。

> ✅ **SRE 安全释放空间标准动作**：
> 1. 若进程仍在运行且无法立即重启，使用 **重定向清空（truncate）**，保持 inode 与 FD 不变，瞬间归零文件大小并立刻释放数据块：
>    ```bash
>    : > /var/log/app-error.log
>    ```
>    （注意：要求进程以 `O_APPEND` 追加模式打开日志，否则可能产生稀疏空洞文件；长期治本必须配置 `logrotate` + `copytruncate` 或向进程发 `USR1` 信号重载日志句柄。）
> 2. 排查 Inode 爆满（百万小文件）时，先用目录内文件计数定位重灾区，再用 `find <dir> -type f | xargs rm -f` 分批清理（直接 `rm -f *` 会因参数过长触发 `Argument list too long`）。

<details class="micro-quiz">
<summary>🤔 现场微思考：生产机 <code>/var</code> 分区 100% 告警，排查发现 <code>nginx/access.log</code> 占了 45 GB。值班同学情急之下执行了 <code>rm -f /var/log/nginx/access.log</code>，结果 <code>df -h</code> 依然纹丝不动停在 100%。怎么急救，今后又该如何正确操作？</summary>

直接 `rm` 只解除了文件名目录项，Nginx worker 进程仍握着该文件描述符不放，内核不会回收这 45 GB 数据块。**立即急救**：执行 `nginx -s reopen`（向主进程发送 `USR1` 信号重新打开日志文件），旧 FD 一关闭，45 GB 空间瞬间释放，全程无需停服；**正确防呆**：今后面对活进程日志，先用 `: > access.log` 原地截断止血，再通过 `logrotate` 配合 `postrotate` 自动切分归档。

</details>

> 🧠 **核心直觉**：`df` 看超块定挂载点，`du -x` 逐层排序找元凶；活进程正在写的大日志，永远截断（`: >`）或重载句柄，绝不裸 `rm`。
