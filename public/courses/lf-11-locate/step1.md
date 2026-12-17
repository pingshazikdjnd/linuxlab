面对动辄数百万文件的生产服务器，全盘跑 `find /` 会给磁盘 I/O 带来巨大压力；而 `locate` 则通过查询预构建的离线索引库实现毫秒级响应。本步先用本机可用的 `find` 练习按范围精准定位文件，再深入剖析 `mlocate`/`plocate` 索引数据库的底层架构与权限安全设计。

### 本机实操：在精简环境中用限定范围的 `find` 替代 `locate`

> 💡 **GNU/Linux 生产环境对照**：当前 Buildroot/BusyBox 精简镜像（以及大多数生产 Docker 容器）并未安装 `mlocate`/`plocate` 及其索引维护工具 `updatedb`。在这类受限环境中，定位文件的标准姿势是用**限定起始路径的 `find`**，同时用 `2>/dev/null` 屏蔽无权限目录的报错噪音。

分别在 `/etc` 中搜索名称包含 `profile` 的系统启动脚本，以及在 `/root/lab_locate` 中搜索配置文件：

```bash
find /etc -name "*profile*" 2>/dev/null
find /root/lab_locate -name "*.conf"
```{{exec}}

预期输出：

~~~text
/etc/profile
/root/lab_locate/etc_mock/nginx.conf
~~~

### `mlocate` 与 `plocate` 的离线索引架构

在完整 Linux 发行版（Debian/Ubuntu/RHEL）上，`locate` 之所以能“秒搜全盘”，本质上是**用空间与时效性换取查询速度**：

1. **后台定期建库（`updatedb`）**：系统通过 `cron` 或 `systemd-timer` 每天定时以 `root` 身份扫描文件系统，将目录与文件名压缩写入离线索引库（`/var/lib/mlocate/mlocate.db` 或新一代 `/var/lib/plocate/plocate.db`）。
2. **倒排索引加速**：传统的 `mlocate` 查询时仍需顺序解压扫描数据库；现代发行版默认的 **`plocate`** 改用基于 3-gram（三字符子串）的倒排索引 + Zstd 压缩，千万级文件检索仅需几毫秒。
3. **SGID 权限隔离防信息泄露**：索引库本身权限通常为 `0640 root:mlocate`（普通用户不能直接 `cat` 偷看全盘文件名）。`/usr/bin/locate` 二进制携带 **SGID** 位，查询时先以 `mlocate` 组权限读取索引，随后**动态检查调用者对每个命中路径的所有祖先目录是否拥有执行权限（`x`）**——只要你无权穿越某个私密目录，它的内部路径就绝不会出现在你的搜索结果里。

在真实 GNU/Linux 服务器上的典型用法：

~~~bash
# 模糊匹配路径包含 nginx.conf 的前 10 条记录
locate nginx.conf | head -n 10
# 忽略大小写(-i) 且仅统计命中数量(-c)
locate -ic "systemd"
# 刚装完新包想立刻纳入索引，手动触发更新
sudo updatedb
~~~

### `/etc/updatedb.conf` 排除策略与工程禁忌

生产主机若挂载了大规模 NFS 网络存储或运行了大量 Docker 容器（OverlayFS），`updatedb` 盲目全盘扫描会把网络和磁盘 I/O 打满。系统通过 `/etc/updatedb.conf` 精准剔除无意义或高开销路径：

~~~text
PRUNEFS = "NFS nfs4 proc sysfs tmpfs devpts overlay fuse.sshfs"
PRUNEPATHS = "/tmp /var/spool /media /var/lib/docker /var/lib/containerd"
~~~

> ❌ **高危反模式 — 在自动化脚本里用 `locate` 找刚创建的文件**：因为索引库默认每天只刷新一次，刚刚安装好的软件包或脚本上一秒刚生成的临时文件根本不在数据库里，依赖 `locate` 会导致脚本偶发“找不到文件”。**一切自动化脚本与实时排障查找新文件，必须使用 `find`**；`locate` 仅适合人类快速翻找历史已存在的系统路径。
