迁移归档验收完毕后，最后一步是下线清理遗留缓存与旧目录。Linux 命令行**没有回收站机制**，`rm` 一旦敲下回车，数据几乎无法靠常规手段找回——掌握安全清理的“三步习惯”与防误删红线，比学会任何高阶技巧都值钱。

## 底层原理：`unlink(2)` 机制与 `rmdir` 安全契约

1. **`rm` 干了什么**：`rm` 对每个文件调用 `unlink(2)`，仅从目录表中抹去文件名并将对应 Inode 的硬链接计数减 1。只有当 **`硬链接数 == 0` 且没有任何运行中进程持有该文件的打开描述符（fd）** 时，内核才会真正回收磁盘数据块。
2. **为什么优先使用 `rmdir` 删除目录**：`rmdir` 具备**强制防误删契约**——只要目录里哪怕还藏着一个隐藏文件，它就会拒绝删除并报错（`Directory not empty`）。在清理脚本中“先删明确文件，再 `rmdir`”远比上来就 `rm -rf` 安全得多。

## 实操一：先查后删 + `rmdir` 移除空缓存目录

严格遵循**“先 `ls` 核实目标 → 精准删除缓存文件 → `rmdir` 安全收尾”**三步曲清理 `/root/legacy_svc/tmp`：

```bash
ls -la /root/legacy_svc/tmp
```{{exec}}

```bash
rm /root/legacy_svc/tmp/stale.cache /root/legacy_svc/tmp/debug.tmp && rmdir /root/legacy_svc/tmp
```{{exec}}

**预期输出与观察要点**：
- `ls -la` 确认 `tmp/` 中确实只有两份预期临时文件；
- 删除两份文件后，`rmdir /root/legacy_svc/tmp` 顺利通过且无报错（若遗漏任一文件，`rmdir` 会立即拦截）。

## 实操二：核对归档后再安全下线遗留目录

先确认备份与新项目配置均已落盘完好，再使用**明确绝对路径**移除旧目录 `/root/legacy_svc`：

```bash
ls -la /root/deploy_v2/backup/.env /root/deploy_v2/conf/app.conf
```{{exec}}

```bash
rm -rf /root/legacy_svc && ls -la /root/deploy_v2
```{{exec}}

**预期输出与观察要点**：
- 旧目录 `/root/legacy_svc` 已被彻底清除；
- 新项目目录树 `/root/deploy_v2` 及其 `backup/.env`、`conf/app.conf`、`secrets` 完好无损。

## 生产防误删红线与高危反模式

> ❌ **高危反模式 1：自动化脚本中的“未定义变量核弹” `rm -rf $BUILD_DIR/*`**
> 如果 `$BUILD_DIR` 因为拼写错误或上游失败变成**空字符串**，这条命令会被 Shell 直接展开成 **`rm -rf /*`**！哪怕 GNU `rm` 默认自带 `--preserve-root` 拦截 `rm -rf /`，但它**完全拦不住 `rm -rf /*`**（因为通配符 `/*` 在传给 `rm` 之前就已被 Shell 展开成 `/bin /etc /home /usr ...`）！
> **铁律防御写法**：在脚本开头启用 `set -u`（引用未定义变量立即报错终止），并对删除路径使用强制非空断言：
> ```sh
> rm -rf "${BUILD_DIR:?BUILD_DIR must be set}"/*
> ```

> ⚠️ **防误删实践 2：删除 `-` 开头的怪异文件名**
> 若误操作生成了名为 `-rf` 或 `-i` 的文件，直接 `rm -rf` 会被解析成选项！应使用参数终止符 `rm -- -rf` 或加相对路径前缀 `rm ./-rf`。
