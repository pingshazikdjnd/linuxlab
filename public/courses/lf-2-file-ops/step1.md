刚接手一个新项目，第一件事通常是在硬盘里搭好文件夹骨架、新建几个配置文件。在桌面系统里你可能要点好几次“右键 → 新建文件夹”，还要一层层点进去建子目录；而在 Linux 终端里，用 `mkdir` 和 `touch` 两条命令，两秒钟就能把整套项目结构搭起来。

## 一步建好嵌套目录：`mkdir -p`

`mkdir` 是 Make Directory（创建目录）的缩写。如果直接敲 `mkdir /root/lab_ops/project/src`，但中间的 `project` 目录还不存在，系统会直接报错拒绝；而且如果目录已经建过一次，再次执行普通 `mkdir` 也会报 `File exists` 中断流程。

加上 `-p`（parents，自动补齐父目录）选项后，这两个麻烦会一次解决：
- 中间缺少哪一层父目录，都会顺手帮你一起建好；
- 目标目录如果已经存在，也会静默放行、不报错——反复执行结果一致，不会把自动化脚本卡死（工程上常把这种“重跑不翻车”的特性叫做**幂等性**）。

实验环境已准备好 `/root/lab_ops` 工作区，用 `mkdir -p` 一次建好 `src` 与 `backup` 两个子目录，再用 `ls` 立刻确认：

```bash
mkdir -p /root/lab_ops/project/src /root/lab_ops/project/backup
ls /root/lab_ops/project
```{{exec}}

**预期输出与观察要点**：

~~~text
backup  src
~~~

留意一个小细节：`mkdir -p` 执行成功时屏幕不会打印“创建成功”字样——Linux 命令普遍遵循“没有消息就是好消息”的静默风格，只有在出错时才说话。紧接着的 `ls` 证实 `project` 目录连同里面的 `backup` 与 `src` 都已就位：

~~~text
/root/lab_ops/
├── templates/          （实验预先放好的模板目录）
│   ├── base.conf
│   └── obsolete.tmp
└── project/            ◀ 刚刚用 mkdir -p 建好的项目骨架
    ├── backup/
    └── src/
~~~

## 新建空文件与刷新时间：`touch`

搭好文件夹骨架后，用 `touch` 可以快速创建空白占位文件（还能一次传多个路径批量建好）。在 `src/` 里同时新建 `app.conf` 与 `README.md`，并用 `ls -la` 观察结果：

```bash
touch /root/lab_ops/project/src/app.conf /root/lab_ops/project/src/README.md
ls -la /root/lab_ops/project/src
```{{exec}}

**预期输出与观察要点**：

~~~text
total 8
drwxr-xr-x    2 root     root            80 Dec 17 15:00 .
drwxr-xr-x    4 root     root            80 Dec 17 15:00 ..
-rw-r--r--    1 root     root             0 Dec 17 15:00 README.md
-rw-r--r--    1 root     root             0 Dec 17 15:00 app.conf
~~~

核对输出里的两个关键点：
- 第 5 列文件大小都是 `0`，说明它们是刚建好的 0 字节空白文件；
- 第 1 列开头为 `-`，代表普通文件，并自动带上了默认读写权限（权限位的具体规则会在第 3 课《文件权限模型与授权》中详细讲解）。

**千万别误会 `touch` 的行为**：如果目标文件不存在，`touch` 会顺手新建一个空文件；但如果文件**已经存在**，`touch` **绝对不会清空里面的内容**，它只是轻轻“摸一下”文件，把第 6 列的“最后修改时间”刷新为当前时刻。日常开发和运维里，常会利用这个特性做两件事：一是定期 `touch /tmp/worker.healthy` 当作服务心跳标记，二是触动构建工具或文件监听器重新编译。

> 💡 **GNU/Linux 生产环境对照**：在常见的 Bash 终端里，你可以用花括号展开省掉重复路径前缀，比如 `mkdir -p /root/lab_ops/project/{src,backup}`；但本机精简的 BusyBox `ash` 不支持花括号展开（它会老老实实建出一个名字就叫 `{src,backup}` 的目录！）。写需要到处兼容的 POSIX 脚本时，把完整路径写全最稳妥。

<details>
<summary>🔬 进阶选读：<code>touch</code> 底层调用了什么？新建文件的默认权限怎么算的？</summary>

- **时间戳更新本质**：`touch` 的原始职责是调用 `utimensat()` 系统调用刷新文件的访问时间（`atime`）与修改时间（`mtime`）；只有目标路径不存在时，它才会通过 `open(path, O_CREAT | O_WRONLY, 0666)` 顺手创建空文件。
- **默认权限速览**：新建普通文件的基础权限模板为 `0666`，目录为 `0777`，内核会再按当前进程的权限掩码（`umask`，默认 `0022`）扣除对应位——即按位计算 `0666 & ~umask` 得到 `0644`（`-rw-r--r--`），目录计算 `0777 & ~umask` 得到 `0755`（`drwxr-xr-x`）。完整的八进制权限计算将在第 3 课《文件权限模型与授权》中展开。

</details>

> 🧠 **核心直觉**：建目录随手加 `-p`，嵌套创建不报错、重复执行也安心；`touch` 遇到不存在的文件会新建空文件，遇到已有文件只会更新时间，绝不损坏原数据。
