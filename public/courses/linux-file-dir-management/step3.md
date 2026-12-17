新目录树就绪后，进入最容易出线上故障的**数据归档与配置切换**环节。很多生产事故源于两个细节：用 `cp -r dir/*` 漏掉了隐藏文件 `.env` 且丢掉了脚本执行权限，或者在线直接覆写配置文件导致业务进程读到“写了一半的残缺文件”。

## 底层原理：`cp -a` 归档模式与 `mv` 的原子 `rename(2)`

1. **为什么迁移必须用 `cp -a` 而非裸 `cp -r`**：
   - `cp -a`（Archive 归档模式，等价于 `-dpR`）会完整保留**文件权限位（如 `start.sh` 的 `+x`）、修改时间戳、软链接本身（不解引用成实体拷贝）以及递归目录结构**。
   - **隐藏文件通配符陷阱**：执行 `cp -r /root/legacy_svc/* /root/deploy_v2/backup/` 时，Shell 展开 `*` **不会匹配 `.env` 和 `.gitignore`**！正确姿势是在源目录后写 **`/.`**（即 `cp -a src/. dst/`），把源目录内含隐藏文件在内的所有内容完整归档过去。
2. **同文件系统下 `mv` 的 `O(1)` 原子性**：
   - 当源路径与目标路径位于**同一个挂载点/文件系统**时，`mv` 直接调用内核 `rename(2)` 系统调用——**零数据块拷贝、Inode 编号保持不变**，且切换动作对并发读进程是**原子的**（要么看到完整旧文件，要么看到完整新文件，绝不会读到写了一半的脏数据）。
   - 线上零停机更新配置、发布静态资源的黄金范式正是：**先写入同目录临时文件 `app.conf.staging` → 校验无误 → `mv app.conf.staging app.conf` 瞬间切换**。
   - 若跨不同挂载点（如 `/tmp` 到 `/var` 位于不同分区），`mv` 会退化为“复制 + 删除”，不再具备原子性且 Inode 会改变。

## 实操一：使用 `cp -a src/.` 完整归档（含隐藏文件与执行权限）

将 `/root/legacy_svc` 的全部资产完整归档至 `/root/deploy_v2/backup/`，并核查隐藏文件 `.env` 与脚本执行权限：

```bash
cp -a /root/legacy_svc/. /root/deploy_v2/backup/ && ls -la /root/deploy_v2/backup /root/deploy_v2/backup/scripts
```{{exec}}

**预期输出与观察要点**：
- `/root/deploy_v2/backup/` 中同时出现了隐藏文件 **`.env`**、**`.gitignore`** 及全部子目录；
- `backup/scripts/start.sh` 完好保留了 `-rwxr-xr-x` 执行权限与原始时间戳。

## 实操二：模拟同目录原子切换并亲眼验证 Inode 不变

先把核心配置拷贝为同目录暂存文件 `app.conf.staging`，记录其 Inode 编号，再通过 `mv` 原子切换为正式的 `app.conf` 并二次比对 Inode：

```bash
cp -a /root/legacy_svc/conf/app.conf /root/deploy_v2/conf/app.conf.staging && ls -li /root/deploy_v2/conf/app.conf.staging
```{{exec}}

```bash
mv /root/deploy_v2/conf/app.conf.staging /root/deploy_v2/conf/app.conf && ls -li /root/deploy_v2/conf/app.conf
```{{exec}}

**预期输出与观察要点**：
- 对比两次 `ls -li` 最左侧的 **Inode 编号**：**完全相同**！这直接证明 `mv` 仅原子改写了目录项映射，没有发生任何数据拷贝；
- 暂存文件 `app.conf.staging` 已消失，正式配置 `/root/deploy_v2/conf/app.conf` 已就位。

> 💡 **GNU/Linux 生产环境对照**：在跨主机或海量目录持续同步时，GNU/Linux 生产环境首选 `rsync -av --delete src/ dst/`（支持断点续传、增量差异与 `--dry-run` 演练）；本地原子替换多文件目录发布（如蓝绿部署 `current -> release_v2`）则常结合 `ln -sfn` + `mv -T` 完成零停机切换。
