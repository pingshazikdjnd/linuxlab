> 📖 **阅读与对照模式**：当前精简内核镜像未编译启用 SELinux LSM 安全模块，也未安装 `policycoreutils` / `setroubleshoot` 套件（无 `getenforce`、`setenforce`、`semanage`、`restorecon`）。本关系统拆解 RHEL / CentOS / Rocky / Fedora 生产环境中 SELinux 的底层内核模型与正确排障姿势（Ubuntu / Debian 生态对应的同类 MAC 框架为 **AppArmor**）。

几乎每个刚接触 RHEL/CentOS 服务器的工程师都经历过这样的崩溃瞬间：明明 `chmod 777` 都给了、属主也没错，Nginx 还是死活报 `403 Forbidden`，或者改完 SSH 端口重启 `sshd` 报 `Permission denied`——结果网上一搜，第一条答案就是“关掉 SELinux 吧”。

真正的高级 Linux 工程师绝不会靠“拔掉保险丝”来解决跳闸。要驾驭 SELinux，只需花 5 分钟真正看懂它的底层机制。

## 1. 为什么传统 DAC 不够用？理解 MAC 强制访问控制

Linux 文件权限历经两道截然不同的防线（按先后顺序依次检查，**两道全通过才放行**）：

| 防线 | 模型名称 | 判定依据 | 致命弱点 / 核心价值 |
| :--- | :--- | :--- | :--- |
| **第一道** | **DAC**（自主访问控制，`chmod`/`chown`） | 进程的 UID/GID vs 文件的 `rwx` | **一旦高权服务被 0-day 攻破（例如以 root 或高权运行的 Web/数据库进程），攻击者就能任意读写整台机器上的 `/etc/shadow`、SSH 密钥和业务库！** |
| **第二道** | **MAC**（强制访问控制，SELinux / AppArmor） | Linux 内核 **LSM（Linux Security Modules）** 钩子核对**主体标签 + 客体标签 + 内核策略规则** | **最小权限沙箱兜底**：即使 `nginx` 进程被黑客劫持甚至拿到 `root` UID，只要策略没允许 `httpd_t` 读取 `ssh_home_t`（SSH 密钥）或 `mysqld_db_t`（数据库文件），内核依然直接无情拒绝！ |

## 2. 万物皆标签：解码 SELinux 安全上下文（Security Context）

在 SELinux 的世界里，每一个**进程（主体 Subject）**、每一个**文件/目录/套接字/端口（客体 Object）**都贴着一张 4 段式安全标签（通过 `-Z` 参数查看，存储在文件系统的扩展属性 `security.selinux` 中）：

```bash
# 查看进程的安全上下文
ps -eZ | grep httpd
# system_u:system_r:httpd_t:s0     1042 ?   00:00:01 httpd

# 查看文件的安全上下文
ls -lZ /var/www/html/index.html
# -rw-r--r--. 1 root root system_u:object_r:httpd_sys_content_t:s0 /var/www/html/index.html
```

四段标签结构为 **`用户(User) : 角色(Role) : 类型(Type) : 敏感级别(MLS/MCS Level)`**，在默认的 `targeted` 策略下，**99% 的日常排障只需死盯第三段 `Type`（`_t` 结尾）**！

- 策略规则本质上就是一份白名单：`allow httpd_t httpd_sys_content_t : file { read getattr open };`
- 这意味着标为 `httpd_t` 的 Web 进程**只能读取**标为 `httpd_sys_content_t` 的静态网页文件，连写入都不行（除非目录额外标了 `httpd_sys_rw_content_t`），更别提偷看标着 `user_home_t` 或 `shadow_t` 的敏感文件！

## 3. 三种运行模式与热切换规则

| 模式 | 策略拦截 | 记录 AVC 审计日志 | 典型用途 |
| :--- | :---: | :---: | :--- |
| **`Enforcing`**（强制） | ✅ 拦截 | ✅ 记录 | **生产环境标准运行态** |
| **`Permissive`**（宽容） | ❌ 放行 | ✅ 记录（标记为“本应拦截”） | **排障验证与新服务策略调优**（不中断业务，同时收集全量缺失权限） |
| **`Disabled`**（禁用） | ❌ 不加载 | ❌ 不记录 | 不推荐；从 `Disabled` 切回 `Enforcing` 必须重启并触发耗时的全盘重新打标（`/.autorelabel`）！ |

```bash
# 查看当前 SELinux 实时模式与策略详情
getenforce
sestatus

# 临时热切换模式（立刻生效，无需重启；仅支持 Enforcing(1) <-> Permissive(0) 互切！）
sudo setenforce 0    # 切为 Permissive，快速验证故障是否确由 SELinux 引起
sudo setenforce 1    # 定位完立刻切回 Enforcing 恢复安全防护！

# 永久配置位于 /etc/selinux/config（修改 Disabled <-> Enforcing 需重启生效）
cat /etc/selinux/config
# SELINUX=enforcing
# SELINUXTYPE=targeted
```

## 4. 生产环境标准排障四步法（拒绝一关了之！）

假设你将网站根目录迁到了 `/data/www`，或把 `sshd` 改到了非标准端口 `2222`，服务立刻报 `Permission denied`。按以下四步 2 分钟精准根治：

### 第一步：用 `Permissive` 定性 + 查 AVC 审计日志定因

```bash
# 检索最近的 SELinux AVC（Access Vector Cache）拒绝记录（真相全在这里！）
sudo ausearch -m AVC,USER_AVC -ts recent

# 若安装了 setroubleshoot-server，可直接把晦涩的审计日志翻译成“人话 + 修复命令建议”
sudo sealert -a /var/log/audit/audit.log
```

典型 AVC 拒绝日志解码：

```text
type=AVC msg=audit(1797475210.123:418): avc: denied { read } for pid=1043 comm="nginx"
  name="index.html" dev="vda1" ino=524312
  scontext=system_u:system_r:httpd_t:s0
  tcontext=unconfined_u:object_r:default_t:s0
  tclass=file permissive=0
```

一眼定位：`scontext`（源进程）是 `httpd_t`，试图 `{ read }` 目标文件 `index.html`，但目标文件的 `tcontext` 却是 `default_t`（因为 `/data/www` 是你新建的非标准目录），策略里没有放行 `httpd_t -> default_t`！

### 第二步：对症下药（三大经典修复场景）

```bash
# 【场景 1：自定义数据目录标签不匹配】（如 /data/www 给 Nginx 用）
# 1) 把规则永久写入 SELinux 文件上下文策略库（切忌只用临时性的 chcon！）
sudo semanage fcontext -a -t httpd_sys_content_t "/data/www(/.*)?"
# 2) 按策略库递归刷新磁盘上实际文件的标签
sudo restorecon -Rv /data/www

# 【场景 2：服务修改了非标准端口】（如把 sshd 改到 2222，或 Nginx 监听 8888）
sudo semanage port -a -t ssh_port_t -p tcp 2222
sudo semanage port -a -t http_port_t -p tcp 8888
# 查看某服务当前允许绑定的全部端口
sudo semanage port -l | grep -E 'ssh_port_t|http_port_t'

# 【场景 3：需要开启服务的特定高阶能力】（如允许 Nginx 反代连接后端网络端口）
# SELinux 预设了大量“布尔开关（Booleans）”，-P 表示永久持久化
getsebool -a | grep httpd_can_network
sudo setsebool -P httpd_can_network_connect on
```

> ❌ **两个最隐蔽的生产运维反模式**
> 1. **用 `mv` 把网页文件从 `/root/` 移到 `/var/www/html/`，然后纳闷为何报 403**：
>    - **`cp`**（复制）会在目标目录创建新 inode，因此自动**继承目标目录**的 `httpd_sys_content_t` 标签；
>    - **`mv`**（同分区移动）只改目录项指针不建新 inode，会**死死带着源目录 `/root` 的 `admin_home_t` 标签一起搬过去**！Nginx 自然无权读取！用 `mv` 跨业务目录迁文件后，顺手补一句 `restorecon -Rv /var/www/html` 即可药到病除。
> 2. **只用 `chcon` 改标签而不用 `semanage fcontext`**：`chcon` 只是临时涂改单个文件的扩展属性，一旦系统更新或管理员执行全盘 `restorecon`，标签立刻被打回原形导致业务深夜复发 403！**持久化标签修复永远遵循 `semanage fcontext -a` + `restorecon -Rv` 两步走。**
