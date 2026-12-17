> 💡 **实验预置说明**：系统已在 `/root/alias_lab` 准备了普通文件与隐藏文件 `.env.secret`，方便直观对比 `ls` 与 `alias ll='ls -la'` 的行为差异。

`alias`（命令别名）并不是操作系统内核机制，也不是独立可执行程序，而是 **Shell 词法解析器（Lexer / Parser）内建的文本宏替换机制**。每当你敲下一行命令，Shell 在进行变量展开、通配符展开与查找 `PATH` **之前**，会先检查命令行的**第一个单词**（以及前一个别名末尾带空格时的下一个单词）是否命中别名表——若命中，就先做纯字符串替换，再重新交给解析器继续解析。

## 1. 实战 A：定义别名并用 `type` 透视命令真实来源

为高频长命令 `ls -la` 创建简短别名 `ll`，用 `type` 查看 Shell 眼中的真实解析优先级，并在 `/root/alias_lab` 上验证效果：

```bash
alias ll='ls -la'
type ll
ll /root/alias_lab
```{{exec}}

**预期输出 / 观察要点**：

~~~text
ll is an alias for ls -la
total 12
drwxr-xr-x    2 root     root          1024 ... .
drwxr-xr-x    3 root     root          1024 ... ..
-rw-r--r--    1 root     root            15 ... .env.secret
-rw-r--r--    1 root     root            10 ... app.conf
-rw-r--r--    1 root     root            18 ... deploy.sh
~~~

在 POSIX Shell 中，命令解析优先级从高到低依次为：**`alias`（别名） → Shell 关键字（`if`/`for`） → Shell 函数（Function） → 内建命令（Builtin） → 外部可执行程序（`$PATH`）**。正因别名排在最前面，它甚至可以“劫持”原生系统命令（例如很多 RHEL/CentOS 发行版默认预置 `alias rm='rm -i'`）。

## 2. 实战 B：临时绕过别名的两种标准写法

假设线上主机把 `rm` 设成了 `alias rm='rm -i'`，你想一次性批量清理而不被提示几百次确认，又不想删掉全局别名，如何跳过别名展开直接调用原始命令？

先临时把 `ls` 覆盖为 `ls -la`，然后分别用 **反斜杠转义（`\ls`）** 与 **`command` 内建指令** 临时绕过别名：

```bash
alias ls='ls -la'
echo "=== via alias (includes dotfiles) ==="
ls /root/alias_lab
echo "=== bypass via backslash ==="
\ls /root/alias_lab
echo "=== bypass via command builtin ==="
command ls /root/alias_lab
unalias ls
```{{exec}}

**预期输出 / 观察要点**：
- 第一段 `ls /root/alias_lab` 展开了别名，列出长格式及隐藏文件 `.env.secret`。
- 第二段 `\ls` 和第三段 `command ls` 均跳过了别名表，直接执行 `/bin/ls`，只输出简洁的 `app.conf  deploy.sh`。
- 原理：加上反斜杠（或单/双引号 `'ls'`）后，词法分析器在展开阶段看到的单词带有引用标记，不触发别名查表；而 `command` 内建指令会显式跳过别名与函数，直奔内建/外部命令。

## 3. 实战 C：验证子 Shell / 脚本不继承别名 + 撤销与持久化

根据 POSIX 规范，**别名仅存在于当前交互式 Shell 内存中**：
1. 既不会像 `export` 变量那样传给子进程；
2. 在非交互式脚本（`sh script.sh`）中也默认禁用别名展开。

亲自验证新启动的 `sh -c` 子进程无法识别 `ll`，并练习用 `unalias` 撤销临时别名、将 `ll` 写入启动配置文件 `~/.profile` 实现持久化：

```bash
sh -c 'type ll 2>&1 || true'
alias tmp_hi='echo hello'
tmp_hi
unalias tmp_hi
echo "alias ll='ls -la'" >> ~/.profile
cat ~/.profile
```{{exec}}

**预期输出 / 观察要点**：
- `sh -c 'type ll ...'` 会报告 `ll: not found`，坐实“脚本不能依赖交互别名”。
- `tmp_hi` 输出 `hello` 后被 `unalias tmp_hi` 干净卸载。
- `~/.profile` 中已写入 `alias ll='ls -la'`（当前虚拟机的登录 Shell 是 BusyBox `ash`，登录时读取 `/etc/profile` 与 `~/.profile`；在完整发行版的 Bash 下通常写入 `~/.bashrc`，Zsh 下写入 `~/.zshrc`，修改后通过 `. ~/.profile` 或 `source ~/.bashrc` 立即生效）。

> ❌ **生产环境两大经典反模式**
> 1. **在个人环境中给危险命令设“伪安全”别名形成肌肉依赖**：比如在测试机设了 `alias rm='rm -i'` 或 `alias cp='cp -i'`，久而久之习惯了不检查路径直接敲 `rm *` 靠确认弹窗兜底；某天登录一台没设该别名的生产容器或极简主机，一回车直接把核心数据删个精光！**安全操作靠敬畏与 `--dry-run`，绝不能依赖别名兜底。**
> 2. **把带参数逻辑的复杂需求硬塞进 `alias`**：`alias` 只是纯前缀字符串替换，无法接收位置参数（如 `$1`、`$2`）。只要逻辑需要传参、判断或管道中间插值，立刻改写为 **Shell 函数（Function）**：
>    ~~~bash
>    # 正确示范：需要传参时定义函数而非 alias
>    mkcd() { mkdir -p "$1" && cd "$1"; }
>    ~~~
