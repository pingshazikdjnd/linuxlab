本步任务：**定位并永久删除系统在 `/var/` 目录下预置的冗余文件 `/var/dont-need-this.png`**。

## 底层原理：`unlink(2)` 与 Linux 后缀名的真相

1. **文件名扩展名不决定文件类型**：本步目标虽叫 `dont-need-this.png`，但它其实只是一个纯文本占位文件。在 Linux 内核眼中，文件的真实类型由**文件头魔数（Magic Bytes）**与 Inode 模式位决定，`.png`/`.txt`/`.sh` 仅仅是给人类和上层工具看的命名习惯。
2. **不可逆的 `unlink(2)`**：`rm` 并不把文件送进“回收站”，而是直接移除目录项并将 Inode 引用计数减 1。当引用计数归零且无进程打开该文件时，数据块立即标记为可覆盖。因此线上删文件前必须坚持**“先 `ls` 核实，再 `rm` 删除，再 `ls` 复核”**的三步规范。

## 实操演练

首先确认 `/var/dont-need-this.png` 确实存在并检查其大小与内容：

```bash
ls -lh /var/dont-need-this.png && cat /var/dont-need-this.png
```{{exec}}

**预期输出与观察要点**：
- `ls -lh` 显示文件存在（约 21 字节），`cat` 输出 `temporary-junk-asset`。

确认无误后执行删除，并再次用 `ls` 复核其是否已从文件系统中彻底消失：

```bash
rm /var/dont-need-this.png
```{{exec}}

```bash
ls /var/dont-need-this.png
```{{exec}}

**预期输出与观察要点**：
- 执行 `rm` 时静默成功（无输出即成功，Unix 沉默哲学）；
- 再次 `ls /var/dont-need-this.png` 明确报错 `No such file or directory`，证明该文件已被彻底清除！

> ❌ **生产高危反模式**：切忌把 `rm -f` 当成默认习惯。`-f`（Force）会同时**吞掉文件不存在的报错**并**跳过只读文件的二次确认**，在人工交互清理时极易掩盖拼写错误或误删只读保护文件。交互式删除单个普通文件直接用 `rm <路径>` 即可。
