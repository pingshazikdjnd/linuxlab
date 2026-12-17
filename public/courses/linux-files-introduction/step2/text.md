本步任务：**通过标准输出重定向创建 `/etc/my-second-file`，并写入包含 `amazing` 的文本内容**。

## 底层原理：文件描述符（FD）与 `>` / `>>` 的系统调用差异

Linux 为每个新建进程默认打开三条标准流通道：
- **FD 0（`stdin`）**：标准输入（默认连接键盘）；
- **FD 1（`stdout`）**：标准输出（默认连接终端屏幕）；
- **FD 2（`stderr`）**：标准错误（默认连接终端屏幕）。

当你在命令末尾写下重定向符号时，Shell 会在执行命令前先替进程**偷换 FD 1 指向的目标文件**：

| 操作符 | 底层 `open()` 标志位 | 文件已存在时的行为 | 典型用途 |
| --- | --- | --- | --- |
| `>` | `O_WRONLY \| O_CREAT \| O_TRUNC` | **立即截断清空原内容后重写** | 生成全新配置文件、初始化快照 |
| `>>` | `O_WRONLY \| O_CREAT \| O_APPEND` | **保留原内容并在文件末尾原子追加** | 写入日志、向 `~/.profile` 追加配置 |

## 实操演练

先使用覆盖重定向 `>` 创建 `/etc/my-second-file` 并写入 `amazing`：

```bash
echo "amazing" > /etc/my-second-file
```{{exec}}

接着体验追加重定向 `>>` 在保留首行的前提下追加第二行，并用 `cat` 核验落盘结果：

```bash
echo "redirect-append-ok" >> /etc/my-second-file && cat /etc/my-second-file
```{{exec}}

**预期输出与观察要点**：
- `cat /etc/my-second-file` 完整输出两行：第一行为 `amazing`，第二行为 `redirect-append-ok`；
- 如果你误把第二条命令里的 `>>` 敲成单箭头 `>`，第一行的 `amazing` 会被当场抹除，导致本步校验失败！

> 💡 **生产防呆技巧（`noclobber`）**：在交互式 Shell 中执行 `set -C`（开启 `noclobber` 模式）后，再用 `>` 覆写已存在文件会被 Shell 直接拦截报错，防止手滑覆盖核心配置；确认要强制覆盖时只需写成 `>|`。
