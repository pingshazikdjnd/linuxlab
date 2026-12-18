export type CompatibilityStatus = 'supported' | 'adapted' | 'missing'

export interface CheatSheetItem {
  command: string
  category: '文件目录' | '文本处理' | '权限用户' | '系统进程' | '网络归档' | 'Shell 与工具' | '退出码与排错'
  summary: string
  gnuExample: string
  busyboxExample?: string
  status: CompatibilityStatus
  note?: string
}

export const CHEAT_SHEET_ITEMS: readonly CheatSheetItem[] = [
  // 文件目录
  {
    command: 'pwd / cd / ls',
    category: '文件目录',
    summary: '查看当前路径、切换目录、列出文件详情',
    gnuExample: 'ls -la / ls -lh / ls --all',
    busyboxExample: 'ls -la / ls -lh',
    status: 'adapted',
    note: 'BusyBox ls 不支持 --all、--human-readable 等 GNU 长选项，请统一用短选项。',
  },
  {
    command: 'mkdir / touch / cp / mv / rm',
    category: '文件目录',
    summary: '创建多级目录、空文件，以及复制、移动与删除',
    gnuExample: 'mkdir -p a/b/c && cp -r src dst && rm -rf tmp',
    status: 'supported',
  },
  {
    command: 'ln',
    category: '文件目录',
    summary: '创建软链接（-s）与硬链接',
    gnuExample: 'ln -s /path/to/target link_name',
    status: 'supported',
  },
  {
    command: 'find',
    category: '文件目录',
    summary: '按名称、类型、大小实时递归查找文件',
    gnuExample: 'find . -type f -size +10M -delete',
    busyboxExample: 'find . -type f -size +10240k -exec rm -f {} +',
    status: 'adapted',
    note: 'BusyBox find 不支持 M 单位与 -delete，请改用 k 单位和 -exec rm -f {} +。',
  },
  {
    command: 'locate / whereis',
    category: '文件目录',
    summary: '基于索引快速定位文件或可执行程序',
    gnuExample: 'locate nginx.conf / whereis ls',
    busyboxExample: 'which ls / find / -name "*passwd*" 2>/dev/null',
    status: 'missing',
    note: '精简镜像未安装 mlocate 数据库，可用 which 与 find 替代。',
  },

  // 文本处理
  {
    command: 'cat / head / tail / less',
    category: '文本处理',
    summary: '查看全文、首尾抽样与分页浏览大日志',
    gnuExample: 'cat -n app.log / head -n 20 app.log && tail -n 10 app.log',
    busyboxExample: "grep -n '^' app.log / head -n 20 app.log",
    status: 'adapted',
    note: '本机 BusyBox cat 未启用 -n 行号选项，显示行号请改用 grep -n "^" 或 awk \'{print NR, $0}\'。',
  },
  {
    command: 'grep',
    category: '文本处理',
    summary: '正则检索文本行，支持 -i 忽略大小写、-n 显示行号、-E 扩展正则',
    gnuExample: 'grep -inE "error|warn" app.log',
    status: 'supported',
  },
  {
    command: 'sed',
    category: '文本处理',
    summary: '流式文本替换、删除与提取',
    gnuExample: "sed 's/foo/bar/g' file.txt",
    status: 'supported',
  },
  {
    command: 'awk',
    category: '文本处理',
    summary: '按列提取、过滤与聚合统计结构化文本',
    gnuExample: "awk -F ':' '{print $1, $7}' /etc/passwd",
    status: 'supported',
  },
  {
    command: 'sort / uniq / wc / cut / diff',
    category: '文本处理',
    summary: '排序、去重、行数统计、按列切割与文件差异比对',
    gnuExample: 'sort -nr data.txt | uniq -c | wc -l',
    busyboxExample: 'sort -nr（不支持 -h）；diff 默认输出 unified 格式',
    status: 'adapted',
    note: 'BusyBox sort 不支持 -h（人类可读单位排序），请配合 du -k | sort -nr。',
  },
  {
    command: 'vi / vim / nano',
    category: '文本处理',
    summary: '终端文本编辑器（i 进入编辑，Esc 退出，:wq 保存退出，:q! 强制退出）',
    gnuExample: 'vim config.conf / nano config.conf',
    busyboxExample: 'vi config.conf',
    status: 'adapted',
    note: '本机仅内置 BusyBox vi，基本命令模式与 Vim 完全一致。',
  },

  // 权限用户
  {
    command: 'chmod / chown',
    category: '权限用户',
    summary: '修改文件读写执行权限位与归属用户/组',
    gnuExample: 'chmod 755 run.sh && chmod u+x run.sh',
    status: 'supported',
  },
  {
    command: 'chattr / lsattr',
    category: '权限用户',
    summary: '设置/查看文件隐藏属性（如 +i 禁止修改删除）',
    gnuExample: 'chattr +i lock.txt && lsattr lock.txt',
    status: 'supported',
    note: '仅在 ext2/3/4 文件系统支持完整属性，内存 tmpfs 上可按步骤演示报错差异。',
  },
  {
    command: 'adduser / su / passwd',
    category: '权限用户',
    summary: '创建用户、修改密码、切换运行身份',
    gnuExample: 'useradd newbie && sudo -u newbie whoami',
    busyboxExample: 'adduser -D newbie && su newbie -c "whoami"',
    status: 'adapted',
    note: '镜像无 useradd/sudo，请用 BusyBox adduser -D 与 su 替代。',
  },

  // 系统进程
  {
    command: 'ps / top / kill / jobs',
    category: '系统进程',
    summary: '查看运行进程、动态监控、发送信号与前后台任务控制',
    gnuExample: 'ps -ef / top / kill -9 <PID>',
    busyboxExample: 'ps / top -d 1 / kill <PID> / jobs',
    status: 'adapted',
    note: 'BusyBox ps 忽略 -f/-ef 参数，直接输入 ps 即可查看完整进程列表。',
  },
  {
    command: 'free / df / du / dmesg',
    category: '系统进程',
    summary: '内存、磁盘容量、目录占用与内核环形缓冲区日志排查',
    gnuExample: 'free -h / df -ih / du -sh * / dmesg -T',
    busyboxExample: 'free -m / df -h / du -sh * / dmesg | tail -n 20',
    status: 'adapted',
    note: 'BusyBox free 不支持 -h，df 不支持 -i，dmesg 不支持 -T。',
  },
  {
    command: 'lsof',
    category: '系统进程',
    summary: '列出进程打开的文件描述符',
    gnuExample: 'lsof -i :80 / lsof /var/log/syslog',
    busyboxExample: 'lsof | head -n 20',
    status: 'adapted',
    note: 'BusyBox lsof 为极简版，会忽略筛选参数，请配合 grep 过滤输出。',
  },
  {
    command: 'systemctl / journalctl / strace / lscpu',
    category: '系统进程',
    summary: 'systemd 服务治理、系统调用追踪与硬件拓扑查看',
    gnuExample: 'systemctl status nginx / lscpu / lsblk',
    busyboxExample: 'cat /proc/cpuinfo / cat /proc/partitions',
    status: 'missing',
    note: '精简镜像无 systemd 与 strace，硬件信息可直接读取 /proc 伪文件系统。',
  },

  // 网络归档
  {
    command: 'tar / gzip / gunzip',
    category: '网络归档',
    summary: '归档打包与压缩解压',
    gnuExample: 'tar -czvf app.tar.gz dir/ && tar -xzvf app.tar.gz',
    busyboxExample: 'tar -cf - dir/ | gzip > app.tar.gz && gunzip -c app.tar.gz | tar -xf -',
    status: 'adapted',
    note: 'BusyBox tar 仅支持 -cf/-xf/-tf，压缩解压请通过管道配合 gzip / gunzip。',
  },
  {
    command: 'ip / netstat / ping',
    category: '网络归档',
    summary: '查看网卡地址、端口监听状态与回环连通性测试',
    gnuExample: 'ip addr / ss -tuln / ping -c 3 127.0.0.1',
    busyboxExample: 'ip addr / netstat -tuln / ping -c 3 127.0.0.1',
    status: 'adapted',
    note: '纯离线沙盒仅支持回环地址 127.0.0.1 测试；端口查看用 netstat 替代 ss。',
  },
  {
    command: 'ssh / scp / curl / rsync / tcpdump',
    category: '网络归档',
    summary: '远程登录、文件传输、HTTP 调试与抓包分析',
    gnuExample: 'curl -I https://example.com / ssh user@host',
    status: 'missing',
    note: '浏览器离线虚拟机无外网与上述二进制，建议在阅读课理解原理后于本机实操。',
  },

  // Shell 与工具
  {
    command: 'env / export / alias / xargs',
    category: 'Shell 与工具',
    summary: '环境变量、命令别名与标准输入参数批处理',
    gnuExample: 'export APP_ENV=prod && alias ll="ls -la" && echo "a b" | xargs touch',
    status: 'supported',
  },
  {
    command: 'history / .bashrc / source',
    category: 'Shell 与工具',
    summary: '命令历史回溯与 Shell 配置文件加载',
    gnuExample: 'history / source ~/.bashrc',
    busyboxExample: 'cat ~/.ash_history / . ~/.profile',
    status: 'adapted',
    note: '本机默认 Shell 为 ash，历史保存在 ~/.ash_history，加载配置请用 POSIX 点号 `.` 命令。',
  },
  {
    command: 'date / cal',
    category: 'Shell 与工具',
    summary: '格式化输出系统时间、解析日期与终端日历',
    gnuExample: 'date "+%Y-%m-%d %H:%M:%S" / date -d "2026-10-01" +%s / cal',
    busyboxExample: 'date "+%Y-%m-%d %H:%M:%S" / date -d "2026-10-01 00:00:00" +%s',
    status: 'adapted',
    note: 'BusyBox date -d 必须携带完整时间（YYYY-MM-DD HH:MM:SS），不支持仅日期字符串；cal 未内置。',
  },
  {
    command: 'git / kubectl',
    category: 'Shell 与工具',
    summary: '版本控制与 Kubernetes 集群管理',
    gnuExample: 'git status / kubectl get pods',
    status: 'missing',
    note: '当前精简离线镜像未内置 git 与 K8s 集群，相关课程以深度精读与生产命令对照形式呈现。',
  },

  // 退出码与排错
  {
    command: '退出码 0 / 1 / 2',
    category: '退出码与排错',
    summary: '查看上条命令退出状态（echo $?）：0 成功、1 通用失败、2 语法或参数误用',
    gnuExample: 'grep -q "ERROR" app.log; echo $?',
    status: 'supported',
    note: 'grep 命中返回 0、未命中返回 1、文件不存在等错误返回 2，写脚本条件判断时非常关键。',
  },
  {
    command: '退出码 126 / 127',
    category: '退出码与排错',
    summary: '126 文件存在但无执行权限（或无法执行），127 命令在 PATH 中找不到',
    gnuExample: './deploy.sh  # 126 -> chmod +x deploy.sh；127 -> 检查 PATH 或拼写',
    status: 'supported',
    note: '遇到 ./script.sh 报 127 却文件存在，常见隐蔽原因是脚本首行 shebang 含 Windows 回车符 \\r (^M)。',
  },
  {
    command: '退出码 130 / 137 / 143',
    category: '退出码与排错',
    summary: '被信号终止（128 + 信号号）：130 Ctrl+C(SIGINT)、137 强杀/OOM(SIGKILL)、143 优雅停机(SIGTERM)',
    gnuExample: 'kill -15 <PID>  # 143 优雅退出；OOMKilled 容器常返回 137 (128+9)',
    status: 'supported',
    note: 'K8s Pod 或线上进程看到 Exit Code 137，优先检查 dmesg OOM 日志与容器内存 limits。',
  },
  {
    command: '> / >> / 2>&1 / /dev/null',
    category: '退出码与排错',
    summary: '标准输出覆写、追加、合并标准错误流与静默丢弃报错',
    gnuExample: 'find / -name "*.conf" 2>/dev/null && cmd > run.log 2>&1',
    status: 'supported',
    note: '注意顺序：必须先写 > run.log 再写 2>&1；写成 2>&1 > run.log 会让 stderr 仍打到屏幕。',
  },
  {
    command: 'sed -i 软链接与原位修改陷阱',
    category: '退出码与排错',
    summary: '原位修改前先备份，避免直接覆写破坏软链接指向或半途中断丢失配置',
    gnuExample: 'cp app.conf app.conf.bak && sed -i "s/dev/prod/g" app.conf',
    status: 'supported',
    note: 'sed -i 本质是写临时文件再 rename 替换，会改变 inode 并把软链接覆盖成普通文件（GNU 可加 --follow-symlinks）。',
  },
]
