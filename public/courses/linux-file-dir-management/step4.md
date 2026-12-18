某次发布清理脚本里写了一句 `rm -rf $BUILD_DIR/*`，结果因为上游变量名拼错导致 `$BUILD_DIR` 为空——命令瞬间展开成 `rm -rf /*`，哪怕 GNU `rm` 默认开了 `--preserve-root` 也完全拦不住。Linux 命令行**没有回收站**，`rm` 敲下回车几乎无法反悔；下线遗留目录 `/root/legacy_svc` 前，先练熟“先查后删 + `rmdir` 兜底 + 变量断言”三道保险。

## 底层原理：`unlink(2)` 机制与 `rmdir` 安全契约

1. **`rm` 的真实动作**：`rm` 对每个文件调用 `unlink(2)`，仅从目录项表中抹掉文件名并把对应 Inode 的硬链接计数减 1。只有当 **`硬链接数 == 0` 且没有任何运行中进程持有该文件的打开描述符（FD）** 时，内核才会真正回收磁盘数据块。
2. **为什么优先使用 `rmdir` 删除目录**：`rmdir` 自带**强制防误删契约**——只要目录里哪怕多藏了一个隐藏文件，它就会直接拒绝并报错（`Directory not empty`）。在清理脚本里“先删明确文件，再 `rmdir`”远比上来就 `rm -rf` 稳妥。

## 实操一：先查后删 + `rmdir` 移除空缓存目录

严格执行“**先 `ls` 核实目标 → 精准删除缓存文件 → `rmdir` 安全收尾**”三步曲清理 `/root/legacy_svc/tmp`：

```bash
ls -la /root/legacy_svc/tmp
```{{exec}}

```bash
rm /root/legacy_svc/tmp/stale.cache /root/legacy_svc/tmp/debug.tmp && rmdir /root/legacy_svc/tmp
```{{exec}}

**预期输出与观察要点**：
- `ls -la` 确认 `tmp/` 中确实只有两份待清缓存；
- 精准删掉两份文件后，`rmdir /root/legacy_svc/tmp` 顺利通过且无报错（一旦漏删任何隐藏文件，`rmdir` 会立即刹车拦截）。

## 实操二：核对归档后再安全下线遗留目录

先复核备份与新项目配置均已完整落盘，再使用**明确绝对路径**移除旧目录 `/root/legacy_svc`：

```bash
ls -la /root/deploy_v2/backup/.env /root/deploy_v2/conf/app.conf
```{{exec}}

```bash
rm -rf /root/legacy_svc && ls -la /root/deploy_v2
```{{exec}}

**预期输出与观察要点**：
- 旧目录 `/root/legacy_svc` 已彻底清除；
- 新项目目录树 `/root/deploy_v2` 及其 `backup/.env`、`conf/app.conf`、`secrets` 完好无损。

## 生产防误删红线与高危反模式

> ❌ **高危反模式 1：自动化脚本里的“空变量核弹” `rm -rf $BUILD_DIR/*`**
> 一旦 `$BUILD_DIR` 因拼写错误或上游失败变成**空字符串**，Shell 会先一步把它展开成 **`rm -rf /*`**！哪怕 GNU `rm` 自带 `--preserve-root` 拦截 `rm -rf /`，它也**完全拦不住 `rm -rf /*`**（通配符 `/*` 在传给 `rm` 前就被 Shell 展开成 `/bin /etc /home /usr ...`）。
> **铁律防御写法**：在脚本开头启用 `set -u`（引用未定义变量立即报错中止），并对删除路径加非空断言：
> ```sh
> rm -rf "${BUILD_DIR:?BUILD_DIR must be set}"/*
> ```

> ⚠️ **防误删实践 2：删除 `-` 开头的怪异文件名**
> 误操作生成名为 `-rf` 或 `-i` 的文件时，直接 `rm -rf` 会被当成选项解析！应使用参数终止符 `rm -- -rf` 或加相对路径前缀 `rm ./-rf`。

> 🧠 **核心直觉**：删除操作永远遵循“先 `ls` 确认、能 `rmdir` 不 `rm -rf`、脚本变量必加 `${VAR:?}` 非空断言”的三道防线，把不可逆风险锁死在敲回车之前。

<details class="micro-quiz">
<summary>🤔 现场微思考：现代 Linux 发行版的 GNU <code>rm</code> 默认启用 <code>--preserve-root</code> 会拒绝 <code>rm -rf /</code>，为什么自动化脚本里的 <code>rm -rf $BUILD_DIR/*</code> 在 <code>$BUILD_DIR</code> 为空时依然能毁掉整台机器？</summary>

因为通配符展开是由 **Shell 在调用 `rm` 之前**完成的！当 `$BUILD_DIR` 为空时，Shell 把 `/*` 展开成 `/bin /boot /etc /home /usr /var ...` 作为独立参数列表传给 `rm`。`rm` 根本没收到 `/` 本身，而是收到了根目录下的每一个一级子目录，因此 `--preserve-root` 保护机制完全不会触发。

</details>
