拿到一个陌生 `.tar.gz` 压缩包时，最忌讳直接就地解压。本步演练“先预览目录树、再定向释放”的工业级安全解压流程。

### 防范 “Tarbomb（压缩包炸弹）”

有些不规范的压缩包在制作时没有包裹顶层目录，而是直接把几百个散落文件塞在根层级。如果你在 `/root` 或 `/etc` 里盲目执行解压，几百个文件会瞬间喷涌出来，与原有文件混杂在一起，极难清理——运维圈称这种事故为 **Tarbomb**。

安全解压有两条铁律：
1. **先看后解**：先用 `gunzip -c <包> | tar -tvf -` 检查包内路径结构（`-c` 让 `gunzip` 把解压流输出到 stdout，**不会**删掉或修改原 `.tar.gz` 文件）；
2. **隔离目标目录**：先 `mkdir -p` 建好干净的释放目录，再用 `-C <目标目录>` 精准落盘。

先预览 `app.tar.gz` 的内部结构：

```bash
gunzip -c /root/lab_tar/app.tar.gz | tar -tvf -
```{{exec}}

预期输出：

~~~text
drwxr-xr-x root/root         0 2026-12-17 15:00 app/
-rw-r--r-- root/root        24 2026-12-17 15:00 app/README.txt
drwxr-xr-x root/root         0 2026-12-17 15:00 app/conf/
-rw-r--r-- root/root        29 2026-12-17 15:00 app/conf/app.conf
drwxr-xr-x root/root         0 2026-12-17 15:00 app/logs/
-rw-r--r-- root/root       100 2026-12-17 15:00 app/logs/boot.log
~~~

确认全部路径都规整地收拢在 `app/` 之下后，创建 `/root/lab_tar/restore` 目录，通过管道将解压流释放进去并核验配置文件：

```bash
mkdir -p /root/lab_tar/restore
gunzip -c /root/lab_tar/app.tar.gz | tar -C /root/lab_tar/restore -xvf -
ls -la /root/lab_tar/restore/app/conf
cat /root/lab_tar/restore/app/conf/app.conf
```{{exec}}

预期输出：

~~~text
app/
app/README.txt
app/conf/
app/conf/app.conf
app/logs/
app/logs/boot.log
total 12
drwxr-xr-x    2 root     root            60 Dec 17 15:00 .
drwxr-xr-x    4 root     root           100 Dec 17 15:00 ..
-rw-r--r--    1 root     root            29 Dec 17 15:00 app.conf
port=8080
env=prod
workers=4
~~~

### 解压时的属主与权限恢复差异

在底层提取文件时，`tar` 对元数据的处理因执行者身份而异：
- **以 `root` 身份解压**：默认会尽量还原归档头里记录的原始 UID/GID 和权限位。如果压缩包来自另一台服务器（甚至外部第三方），原本的 UID `1000` 在本机可能恰好映射到另一个无关账号，导致意料之外的权限暴露！
- **以普通用户身份解压**：无权调用 `chown()` 改属主，提取出的所有文件归当前普通用户所有，且权限受 `umask` 过滤。

> 💡 **GNU/Linux 生产环境对照**：标准 GNU `tar` 支持自动识别压缩格式（`tar -tvf app.tar.gz`、`tar -xvf app.tar.gz -C /opt/`，无需手写 `-z`/`-j`/`-J`）。以 `root` 解压第三方软件发布包时，生产上建议显式追加 `--no-same-owner`，避免把外部构建机的 UID/GID 带入本机文件系统。
