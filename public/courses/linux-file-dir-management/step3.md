流量高峰期想热更新线上 `app.conf`，如果直接用 `cp` 或重定向原地覆盖，恰好同时热加载配置的业务进程可能读到一份“刚写了一半的残缺配置”直接崩溃；而归档旧目录时敲成 `cp -r legacy_svc/* backup/`，不仅会把 `.env` 扔在原地，还会让脚本丢掉执行位。这一步我们用 `cp -a src/.` 与同分区 `mv` 原子切换，把生产级发布动作做到滴水不漏。

## 底层原理：`cp -a` 归档模式与 `mv` 的原子 `rename(2)`

1. **为什么迁移必须用 `cp -a` 而非裸 `cp -r`**：
   - `cp -a`（Archive 归档模式，等价于 `-dpR`）会完整保留**权限位（如 `start.sh` 的 `+x`）、修改时间戳、软链接本身（不解引用成实体拷贝）以及递归目录结构**。
   - **隐藏文件通配符陷阱**：执行 `cp -r /root/legacy_svc/* /root/deploy_v2/backup/` 时，Shell 展开 `*` **不会匹配 `.env` 和 `.gitignore`**！正确姿势是在源目录后写 **`/.`**（即 `cp -a src/. dst/`），把源目录内含隐藏文件在内的全部内容一网打尽。
2. **同文件系统下 `mv` 的 `O(1)` 原子性**：
   - 当源路径与目标路径位于**同一个挂载点/文件系统**时，`mv` 直接调用内核 `rename(2)` 系统调用——**零数据块拷贝、Inode 编号保持不变**，且切换瞬间对并发读进程完全**原子**：读者要么看到完整旧文件，要么看到完整新文件，绝不会读到半成品。
   - 线上零停机更新配置、发布静态资源的黄金范式正是：**先写入同目录暂存文件 `app.conf.staging` → 校验无误 → `mv app.conf.staging app.conf` 瞬间切换**。
   - 若跨不同挂载点（如 `/tmp` 到 `/var` 分属不同磁盘分区），`mv` 会退化为“复制 + 删除”，不仅耗时，还会失去原子性且 Inode 改变。

## 实操一：使用 `cp -a src/.` 完整归档（含隐藏文件与执行权限）

将 `/root/legacy_svc` 的全部资产完整归档至 `/root/deploy_v2/backup/`，并核查隐藏文件 `.env` 与脚本执行权限：

```bash
cp -a /root/legacy_svc/. /root/deploy_v2/backup/ && ls -la /root/deploy_v2/backup /root/deploy_v2/backup/scripts
```{{exec}}

**预期输出与观察要点**：
- `/root/deploy_v2/backup/` 中完整出现了隐藏文件 **`.env`**、**`.gitignore`** 及全部子目录；
- `backup/scripts/start.sh` 完好保留了 `-rwxr-xr-x` 执行权限与原始时间戳。

## 实操二：模拟同目录原子切换并亲眼验证 Inode 不变

先把核心配置拷贝为同目录暂存文件 `app.conf.staging`，记下其 Inode 编号，再通过 `mv` 原子切换为正式的 `app.conf` 并二次比对 Inode：

```bash
cp -a /root/legacy_svc/conf/app.conf /root/deploy_v2/conf/app.conf.staging && ls -li /root/deploy_v2/conf/app.conf.staging
```{{exec}}

```bash
mv /root/deploy_v2/conf/app.conf.staging /root/deploy_v2/conf/app.conf && ls -li /root/deploy_v2/conf/app.conf
```{{exec}}

**预期输出与观察要点**：
- 对比两次 `ls -li` 最左侧的 **Inode 编号**：**完全相同**！这直接证明 `mv` 仅原子改写了目录项映射，没有发生任何数据块拷贝；
- 暂存文件 `app.conf.staging` 已消失，正式配置 `/root/deploy_v2/conf/app.conf` 已就位。

> 💡 **GNU/Linux 生产环境对照**：跨主机或海量目录持续同步时，GNU/Linux 生产环境首选 `rsync -av --delete src/ dst/`（支持断点续传、增量差异与 `--dry-run` 预演）；本地原子切换多文件发布目录（如蓝绿部署 `current -> release_v2`）则常结合 `ln -sfn` + `mv -T` 实现零停机切流。

> 🧠 **核心直觉**：归档迁移认准 `cp -a src/. dst/` 保全隐藏文件与权限位，上线切配置认准“同目录写临时文件 + `mv` 原子 `rename(2)`”。

<details class="micro-quiz">
<summary>🤔 现场微思考：某部署脚本把新配置先生成在 <code>/tmp/app.conf.new</code>，再执行 <code>mv /tmp/app.conf.new /etc/app/app.conf</code>；如果 <code>/tmp</code> 是独立的 <code>tmpfs</code> 挂载点而 <code>/etc</code> 在根分区磁盘上，这次 <code>mv</code> 还是原子的吗？</summary>

不是原子的！内核的 `rename(2)` 只能在同一文件系统内原子改写目录项；跨挂载点执行 `mv` 时会返回 `EXDEV`，`mv` 程序随即退化为“打开目标写入数据块 + 删除源文件”，不仅 Inode 编号会变、耗费完整磁盘 I/O，写到一半时并发读取进程还可能读到残缺配置。因此暂存文件必须与目标配置建在**同一个目录下**（如 `/etc/app/.app.conf.tmp`）。

</details>
