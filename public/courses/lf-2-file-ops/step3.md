在 Windows 或 macOS 里误删了文件，你还能打开“回收站”一键恢复；但走进 Linux 命令行，必须先牢记一条铁律：**`rm` 删除文件没有回收站，按下回车就会立刻彻底清除**。学会怎么干脆利落地清理冗余文件，更要从第一天起就把防误删的好习惯刻进肌肉记忆。

## 先确认再动手：删除文件与整个目录

`rm`（Remove）最常用的组合有四个：
- `rm 文件名`：删除普通文件；如果直接拿它删目录，系统会报 `Is a directory` 拦住你；
- `rm -r 目录名`：递归删除整个目录及其内部所有子文件（`-r` 代表 recursive，和 `cp -r` 一样）；
- `rm -f`：强制删除（`-f` 代表 force），不弹出逐条询问，且目标不存在时不报错；
- `rm -rf 目录名`：递归 + 强制删除，命令行里破坏力最强的组合，**按回车前一定要核对清楚路径**。

养成第一条黄金习惯：**准备删除前，先用 `ls` 确认要删的目标是不是自己想删的那几个**。先检查我们要清理的过期文件 `obsolete.tmp` 和上一步演练复制出来的 `src_copy`：

```bash
ls -ld /root/lab_ops/project/src_copy /root/lab_ops/templates/obsolete.tmp
```{{exec}}

**预期输出与观察要点**：

~~~text
drwxr-xr-x    2 root     root            80 Dec 17 15:00 /root/lab_ops/project/src_copy
-rw-r--r--    1 root     root            17 Dec 17 15:00 /root/lab_ops/templates/obsolete.tmp
~~~

确认无误（一个是过期的缓存文件，一个是副本目录），现在执行精准清理，再检查剩下的目录树是否完好：

```bash
rm -f /root/lab_ops/templates/obsolete.tmp
rm -rf /root/lab_ops/project/src_copy
ls -la /root/lab_ops/project /root/lab_ops/templates
```{{exec}}

**预期输出与观察要点**：

~~~text
/root/lab_ops/project:
total 12
drwxr-xr-x    4 root     root            80 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
drwxr-xr-x    2 root     root            60 Dec 17 15:00 backup
drwxr-xr-x    2 root     root            80 Dec 17 15:00 src

/root/lab_ops/templates:
total 8
drwxr-xr-x    2 root     root            60 Dec 17 15:00 .
drwxr-xr-x    3 root     root            60 Dec 17 15:00 ..
-rw-r--r--    1 root     root            23 Dec 17 15:00 base.conf
~~~

核对结果：`obsolete.tmp` 与 `src_copy` 已经彻底消失，而 `base.conf`、`backup/` 以及 `src/service.conf` 毫发无损。

## 防误删的三条实用铁律

绝大多数“误删重要文件”的事故，都不是因为不懂 `rm`，而是下面这几个不起眼的手滑细节：

~~~text
原本想删：rm -rf /tmp/cache/*
变量为空：rm -rf $BUILD_DIR/*  ──▶ 若 $BUILD_DIR 未赋值，瞬间展开成 rm -rf /* ！
多敲空格：rm -rf / tmp/cache   ──▶ 被拆成两个目标：先删根目录 /，再删 tmp/cache ！
~~~

把这三条保命习惯记住，能避开 99% 的误删坑：

1. **带通配符 `*` 删文件前，先用 `ls` 预演**：想批量删 `*.tmp` 或某个目录下的内容时，先把 `rm -rf` 换成 `ls` 敲一遍，亲眼确认屏幕上列出来的全是要清理的目标，再把开头的 `ls` 改成 `rm -rf`。
2. **脚本里绝不裸写 `rm -rf $DIR/*`**：一旦 `$DIR` 拼错或为空，整句命令会直接展开成毁灭性的 `rm -rf /*`。安全做法是用 POSIX 非空断言写法 `rm -rf "${BUILD_DIR:?must be set}"/*`——只要变量为空，Shell 会直接报错停手，根本不会执行 `rm`。
3. **留神多余空格与 `-` 开头的怪文件名**：敲绝对路径时千万别在 `/` 后面手滑多按空格；如果意外建出了以横杠开头的文件（如 `-rf`），直接 `rm -rf` 会被当成选项解析，用路径前缀 `rm ./-rf` 或双横杠结束选项解析 `rm -- -rf` 即可安全删掉。

> 💡 **GNU/Linux 生产环境对照**：现代 GNU `rm` 默认开启了 `--preserve-root` 保护，能拦住手滑敲出的 `rm -rf /`；但注意它**拦不住 `rm -rf /*`**（因为 `*` 会被 Shell 提前展开成 `/bin /etc /home ...` 逐一传给 `rm`），所以上面三条习惯在任何 Linux 上都不可替代。

<details>
<summary>🔬 进阶选读：为什么有时 <code>rm</code> 删掉超大日志后，磁盘空间没有立刻释放？</summary>

在底层，删除普通文件调用的是 `unlink()` 系统调用：它只是把目录里的文件名映射摘除，并将对应文件实体（`inode`）的硬链接计数（`i_nlink`）减 1。内核真正把磁盘数据块还给文件系统，必须**同时满足两个条件**：

~~~text
rm app.log ──▶ unlink() 摘除文件名，i_nlink 减 1
                    │
                    ├── i_nlink == 0 且 没有进程正打开它 ──▶ 立即回收磁盘块
                    └── 仍有服务进程持有打开的文件句柄   ──▶ 目录里看不到了，但空间照占不误！
~~~

因此如果直接 `rm` 一个正被服务持续写入的巨型日志，就会出现“目录里找不到文件，但 `df -h` 依然满盘”的现象。此时需通知服务重载日志（如 `kill -USR1`）或重启进程才能释放空间；平时清理活跃大日志更稳妥的做法是原地截断 `: > app.log`。这类排查实战会在后续故障排查模块的《文件描述符与占用追踪》中专门演练。

</details>

> 🧠 **核心直觉**：Linux 命令行没有回收站——删文件用 `rm`，删目录加 `-r`；敲下回车前先用 `ls` 确认目标，脚本里永远防范空变量把路径展开成 `/*`。

<details class="micro-quiz">
<summary>🤔 现场微思考：清理脚本里写了一句 <code>rm -rf $BUILD_DIR/*</code>，如果运行前忘了给 <code>BUILD_DIR</code> 赋值（或把变量名拼错了），真正执行时会发生什么？应该怎么改才安全？</summary>

当 `BUILD_DIR` 未定义或为空时，Shell 会把它替换成空字符串，于是 `rm -rf $BUILD_DIR/*` 在真正运行前会被展开成 **`rm -rf /*`**——它会绕过常见的 `/` 保护，直接从根目录下的所有子目录开始递归强制删除！

稳妥的改法有两层：
1. 在脚本里改用 POSIX 非空断言：`rm -rf "${BUILD_DIR:?BUILD_DIR must be set}"/*`，一旦变量为空，Shell 直接报错退出，绝不会触发 `rm`；
2. 如果要先切换目录再清理，务必写成 `cd "$BUILD_DIR" || exit 1` 锁住退出码；平时在终端手动执行带 `*` 的清理前，先用 `ls` 预览一遍目标清单再删。

</details>
