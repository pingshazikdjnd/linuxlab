在 Linux 的哲学里，“一切皆文件（Everything is a file）”。本速通实验用三个紧凑且带实时自动校验的任务，带你走完一个普通文件从**分配 Inode 诞生**、**经由标准输出重定向写入数据**到**解除目录链接消亡**的完整生命周期。

## 实验全景与底层系统调用

| 实验步骤 | 核心命令 | 对应内核机制 | 验收目标 |
| --- | --- | --- | --- |
| 步骤 1 | `cd ~` / `pwd` / `touch` | `open(O_CREAT)` + `utimensat()` | 在 `/root` 下创建空文件 `my-new-file` |
| 步骤 2 | `echo ... >` / `>>` / `cat` | FD 1 重定向、`O_TRUNC` vs `O_APPEND` | 创建 `/etc/my-second-file` 并写入 `amazing` |
| 步骤 3 | `ls` / `rm` | `unlink(2)` 解除目录项链接 | 确认并清除冗余文件 `/var/dont-need-this.png` |

> ℹ️ **实验环境已自动就绪**：系统初始化脚本已在 `/var/dont-need-this.png` 预置了待清理的目标文件，并将当前工作目录重置为管理员家目录 `/root`。阅读完本页后，点击下方「下一步」即可开始实操！
