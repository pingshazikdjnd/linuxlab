上一步生成的 `app.tar` 包含大量 512 字节零填充与重复日志文本。本步利用 Unix 管道将 `tar` 输出流直接送入 `gzip` 压缩，彻底消除中间大文件的磁盘开销。

### 管道流式压缩的底层原理

在 `tar -cf -` 中，把文件名写成短横杠 `-` 代表“不写磁盘文件，而是把归档字节流写向标准输出（stdout，fd 1）”。再通过管道 `|` 连接到 `gzip`，内核在内存中开辟一块环形管道缓冲区，实现生产者—消费者**零临时文件流式压缩**：

~~~text
app/ ──▶ [tar -cf -] ──(内核 pipe 缓冲)──▶ [gzip DEFLATE 压缩] ──▶ app.tar.gz
~~~

即便要备份 50 GB 的业务目录，磁盘上也**不需要**额外预留 50 GB 去存放未压缩的 `.tar` 中间文件！事实上，完整版 GNU `tar` 的 `-z` 参数底层做的也是完全相同的事——`fork()` 出 `gzip` 子进程并用 `pipe()` 把数据喂给它。

通过管道打包压缩 `/root/lab_tar/app`，并对比 `.tar` 与 `.tar.gz` 的文件体积：

```bash
tar -C /root/lab_tar -cf - app | gzip > /root/lab_tar/app.tar.gz
ls -lh /root/lab_tar/app.tar /root/lab_tar/app.tar.gz
```{{exec}}

预期输出（10KB 归档包瞬间被压缩到约 200~400 字节！）：

~~~text
-rw-r--r--    1 root     root       10.0K Dec 17 15:00 /root/lab_tar/app.tar
-rw-r--r--    1 root     root         312 Dec 17 15:00 /root/lab_tar/app.tar.gz
~~~

> 💡 **GNU/Linux 生产环境对照**：本机 BusyBox `tar` 裁剪了内置压缩开关，因此采用显式管道 `tar -cf - ... | gzip > xxx.tar.gz`。在标准 GNU/Linux 服务器上可直接使用语法糖选项，并常配合时间戳自动化备份：
> ~~~bash
> tar -C /root/lab_tar -czvf "app_$(date +%Y%m%d).tar.gz" app
> ~~~
> 注意日期格式里 `%m` 是月份、`%M` 是分钟，备份脚本里极易写错！

### 常见压缩算法选型参考

| 算法 | GNU `tar` 参数 | 压缩率 | 速度与 CPU 开销 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `gzip` | `-z` (`.tar.gz`) | 中等 | 快，单核低内存 | 最通用的日志归档、跨平台分发 |
| `bzip2` | `-j` (`.tar.bz2`) | 较高 | 较慢 | 传统源码发布包（现多被 xz/zstd 取代） |
| `xz` | `-J` (`.tar.xz`) | 极高 | 压缩很慢，耗内存 | 内核源码、离线安装包等一次压缩多次分发 |
| `zstd` | `--zstd` (`.tar.zst`) | 高 | 极快，支持多线程 | 现代容器镜像、虚拟机快照与高频备份 |

> ⚠️ **压缩反模式**：① 不要对已经高度压缩的数据（如 `.jpg`、`.mp4`、`.zip`、`.zst`）再次 `gzip`，不仅几乎零收益还会白白吃满 CPU；② Linux 不靠后缀识别格式，但切忌把 gzip 压缩流命名为 `backup.tar` 欺骗后来接手的同事，严格遵守 `.tar` 与 `.tar.gz` 命名规范。
