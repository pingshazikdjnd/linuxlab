线上 100 GB 的业务盘只剩 15 GB 可用空间，此时需要备份一个 40 GB 的日志目录——如果傻傻地先打成一个 40 GB 的 `app.tar` 再去 `gzip`，第一步还没跑完就会把磁盘直接撑爆拖垮业务；靠 Unix 管道，你可以一块临时磁盘都不多占，边打包边压缩直出目标包。

## 管道流式压缩的底层原理

在 `tar -cf -` 中，把 `-f` 后的目标文件名写成短横杠 `-`，表示“不落地写磁盘，直接把归档字节流吐向标准输出（stdout，fd 1）”。配合管道 `|` 接上 `gzip`，内核在内存中维护一块环形缓冲区，实现生产者—消费者的**零临时文件流式压缩**：

~~~text
app/ 目录 ──▶ [ tar -cf - (写 stdout) ] ──(内核内存 pipe 缓冲)──▶ [ gzip DEFLATE 压缩 ] ──▶ app.tar.gz
               无需先生成 40 GB 中间 .tar 文件，边读边压边落盘！
~~~

完整版 GNU `tar` 的 `-z` 参数底层干的也是完全相同的活——`fork()` 出 `gzip` 子进程并用 `pipe()` 把归档流喂给它。掌握显式管道写法，你不仅能看穿 `-z` 的本质，还能无缝套用到跨机 SSH 备份（`tar -cf - app | gzip | ssh backup "cat > app.tar.gz"`）。

现在通过管道打包压缩 `/root/lab_tar/app`，并直接对比 `.tar` 与 `.tar.gz` 的文件体积：

```bash
tar -C /root/lab_tar -cf - app | gzip > /root/lab_tar/app.tar.gz
ls -lh /root/lab_tar/app.tar /root/lab_tar/app.tar.gz
```{{exec}}

**预期输出与观察要点**（10 KB 归档流里的零填充与重复日志瞬间被压到约 200~400 字节）：

~~~text
-rw-r--r--    1 root     root       10.0K Dec 17 15:00 /root/lab_tar/app.tar
-rw-r--r--    1 root     root         312 Dec 17 15:00 /root/lab_tar/app.tar.gz
~~~

压缩率超过 95%——因为文本日志和 `tar` 的 512 字节零填充都存在极高重复度，正是 `gzip`（DEFLATE 算法）最擅长的猎物。

> 💡 **GNU/Linux 生产环境对照**：本机 BusyBox `tar` 裁剪了内置压缩开关，因此采用显式管道 `tar -cf - ... | gzip > xxx.tar.gz`。在标准 GNU/Linux 服务器上可直接使用语法糖选项，并常结合日期时间戳自动化归档：
> ~~~bash
> tar -C /root/lab_tar -czvf "app_$(date +%Y%m%d).tar.gz" app
> ~~~
> 特别留意日期格式里小写 `%m` 是月份、大写 `%M` 是分钟，备份脚本里极易手滑写反！

## 常见压缩算法选型参考

| 算法 | GNU `tar` 参数 | 压缩率 | 速度与 CPU 开销 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `gzip` | `-z` (`.tar.gz`) | 中等 | 快，单核低内存 | 最通用的日志归档、跨平台分发 |
| `bzip2` | `-j` (`.tar.bz2`) | 较高 | 较慢 | 传统源码发布包（现多被 `xz`/`zstd` 取代） |
| `xz` | `-J` (`.tar.xz`) | 极高 | 压缩极慢、耗内存 | 内核源码、离线安装包等一次压缩多次分发 |
| `zstd` | `--zstd` (`.tar.zst`) | 高 | 极快，原生多线程 | 现代容器镜像、虚拟机快照与高频大体积备份 |

> ⚠️ **压缩反模式**：① 不要对已经高度压缩的数据（如 `.jpg`、`.mp4`、`.zip`、`.zst`）反复 `gzip`，几乎零收益却白白打满 CPU；② Linux 虽不靠后缀决定格式，但切忌把 gzip 压缩流错命名为 `backup.tar` 误导值班同事，务必严格遵守 `.tar` 与 `.tar.gz` 命名约定。

> 🧠 **核心直觉**：`tar -cf - | gzip` 把磁盘中间态彻底消灭在内存管道里——这既是 GNU `tar -z` 的真实底层，也是流式备份与跨机传输的通用范式。
