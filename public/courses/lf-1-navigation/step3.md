在 Linux 里，几乎所有常见命令都能在 `/bin` 下找到独立的可执行文件，唯独 `cd` 如果做成外部程序根本跑不通；更惊险的是，线上清理脚本里少写半句 `cd` 失败检查，就能当场把错误目录删个精光。

## 为什么 `cd` 必须是 Shell 内建命令

当你运行 `/bin/ls` 这类外部二进制时，Shell 会通过 `fork()` 派生一个子进程再用 `execve()` 加载执行；子进程退出后，父进程（当前终端 Shell）的状态纹丝不动。

如果 `cd` 也是外部程序，子进程调用 `chdir()` 修改的就只是**子进程自己**的工作目录，一退出终端还在原地！因此 POSIX 强制把 `cd` 做成 Shell **内建命令（Builtin）**，由当前 Shell 亲自修改自身状态：

~~~text
外部命令 (/bin/ls):  Shell ──fork()──▶ 子进程执行 ──退出──▶ 父 Shell CWD 不变
内建命令 (cd):       Shell ──亲自调用 chdir()──▶ 直接改写当前 Shell 的 fs_struct->pwd
~~~

> ℹ️ **权限细节**：能不能 `cd` 进入一个目录，内核检查的不是读权限（`r`），而是路径上每一级目录的**执行/穿越权限（`x`）**。有 `x` 无 `r` 时你照样能进目录并打开已知文件，只是不能 `ls` 列出清单。

## 绝对路径、相对路径与高频跳转

以 `/` 开头的路径是**绝对路径**（从根出发，走到哪都指向同一处）；不以 `/` 开头的是**相对路径**（基于当前 CWD 解析）。

先用绝对路径切入配置目录，再用相对路径 `..` 退回上一级：

```bash
cd /root/lab_nav/configs && pwd
cd .. && pwd
```{{exec}}

预期输出与观察要点：

~~~text
/root/lab_nav/configs
/root/lab_nav
~~~

在配置目录与日志目录之间反复横跳时，Shell 内建的两个快捷目标能省下大量敲路径的时间：
- `cd -`：利用环境变量 `$OLDPWD`，在**当前目录与上一次所在目录**之间乒乓往返；
- `cd ~`（或直接不带参数的 `cd`）：一步回到当前用户的 `$HOME` 家目录。

立即体验这两个跳转动作：

```bash
cd - && pwd
cd ~ && pwd
```{{exec}}

预期输出与观察要点：

~~~text
/root/lab_nav/configs
/root/lab_nav/configs
/root
~~~

注意 `cd -` 本身就会自动把切过去的目标目录打印一遍，加上后面的 `&& pwd`，所以屏幕上会出现两行 `/root/lab_nav/configs`，随后 `cd ~` 回到 `/root`。

> 💡 **GNU/Linux 生产环境对照**：生产服务器的 Bash / Zsh 还支持 `pushd` 与 `popd` 维护多级目录栈（类似浏览器的前进/后退）；BusyBox `ash` 未内置目录栈，日常用 `cd -` 或子 Shell 写法 `(cd /target && command)` 即可在不改变主终端位置的前提下临时切目录执行命令。

## 线上运维脚本的致命陷阱

无数次生产误删事故，都起源于下面这两行看似无害的清理脚本：

~~~bash
# ❌ 致命写法：若目录不存在或权限不足，cd 失败但脚本继续在原目录狂删！
cd /var/cache/myapp
rm -rf *
~~~

正确做法是死死锁住 `cd` 的退出码，一旦切换失败立刻中止脚本：

~~~bash
# ✅ 安全写法：确保切换成功后才允许执行后续清理
cd /var/cache/myapp || exit 1
rm -rf -- ./*
~~~

> 🧠 **核心直觉**：`cd` 改的是当前 Shell 进程的内核工作目录，因此只能内建于 Shell；脚本里凡是 `cd` 后面跟着写删操作，必须挂上 `|| exit 1` 兜底。

<details class="micro-quiz">
<summary>🤔 现场微思考：我写了个脚本 go.sh 内容只有一行 cd /var/log，为什么执行 sh go.sh 结束后，当前终端的 pwd 依然停在 /root？</summary>

运行 `sh go.sh` 时，当前 Shell 会 `fork()` 出一个全新的子 Shell 进程去执行脚本。脚本里的 `cd /var/log` 确实修改了**子 Shell** 的工作目录，但子进程执行完毕就销毁了，父 Shell 自己的 `fs_struct->pwd` 丝毫不受影响。想让目录切换作用于当前终端，必须用 POSIX 点号 `. ./go.sh`（Bash 中也可用 `source`）在当前 Shell 进程内直接执行，或者封装成 Shell 函数。

</details>
