> 📖 **阅读与对照模式**：本关拆解 RHEL/Rocky 生产机 SELinux 强制访问控制模型、安全上下文标签与 AVC 排障法（Debian/Ubuntu 生态对应 AppArmor）。

把网站目录迁到 `/data/www`，明明连 `chmod 777` 都狠心给了、属主也丝毫不差，Nginx 却依然死活吐出 `403 Forbidden`；或者把 SSH 改到 `2222` 端口后 `sshd` 当场拒启。网上一搜满屏都在教人“直接关掉 SELinux”，但真正成熟的工程师绝不会靠拔保险丝来解决跳闸——花 5 分钟看透它的校验链，排障比关它还快。

## 1. 两道防线：DAC → MAC（LSM）内核校验链

Linux 校验一次文件或端口访问，必须**顺序闯过两道关卡，两道全通过才放行**：

~~~text
  进程 (主体: UID=nginx, scontext=httpd_t) 发起 open("/data/www/index.html", O_RDONLY)
         │
         ▼  [第一道关：DAC 自主访问控制 (chmod / chown)]
         │  核对 UID/GID vs 文件 rwx ──▶ 不通过直接 EACCES（就算给了 777 也只过这一关！）
         │
         ▼  [第二道关：MAC 强制访问控制 (LSM 钩子 / SELinux)]
         │  核对内核策略白名单：allow httpd_t <tcontext> : file { read open } ?
         ├── 文件标签是 httpd_sys_content_t ──▶ 命中白名单 ──▶ 放行！
         └── 文件标签是 default_t / admin_home_t ──▶ 拦截并写入 AVC 审计日志（403 真凶）
~~~

传统 DAC 只要高权进程被 0-day 攻破就能任意读写 `/etc/shadow` 或数据库；而 **MAC（SELinux）** 给每个进程套上内核级最小权限沙箱——即便 Web 进程被黑客拿到 `root` UID，只要策略没放行 `httpd_t` 读取 `shadow_t` 或 `mysqld_db_t`，内核照样当场拦截。

## 2. 万物皆标签：解码四段式安全上下文

SELinux 给所有进程（主体）与文件/端口（客体）贴上存储在扩展属性 `security.selinux` 中的 4 段标签，统一用 **`-Z`** 查看：

```bash
# 查看进程安全上下文（主体）
ps -eZ | grep httpd
# system_u:system_r:httpd_t:s0     1042 ?   00:00:01 httpd

# 查看文件安全上下文（客体）
ls -lZ /var/www/html/index.html
# -rw-r--r--. 1 root root system_u:object_r:httpd_sys_content_t:s0 /var/www/html/index.html
```

四段结构为 **`用户(User) : 角色(Role) : 类型(Type) : 敏感级别(MLS/MCS)`**。在默认 `targeted` 策略下，**99% 的排障只盯第三段 `Type`（`_t` 结尾）**：策略白名单形如 `allow httpd_t httpd_sys_content_t : file { read getattr open };`，决定了 `httpd_t` 只能读网页静态文件，无权越界读写其他目录。

## 3. 三种运行模式与无重启热切换

| 模式 | 策略拦截 | 记录 AVC 日志 | 生产定位 |
| :--- | :---: | :---: | :--- |
| **`Enforcing`**（强制） | ✅ 拦截 | ✅ 记录 | **生产环境标准运行态** |
| **`Permissive`**（宽容） | ❌ 放行 | ✅ 记录（标记本应拦截） | **临时排障定性与策略收集**（不中断业务） |
| **`Disabled`**（禁用） | ❌ 不加载 | ❌ 不记录 | 不推荐；从 `Disabled` 切回 `Enforcing` 需重启并耗时全盘重打标（`/.autorelabel`） |

```bash
# 查看当前模式与策略详情
getenforce
sestatus

# 热切换（立即生效免重启，仅支持 Enforcing(1) <-> Permissive(0) 互切）
sudo setenforce 0    # 临时切宽容态，10 秒确认故障是否由 SELinux 触发
sudo setenforce 1    # 定位完毕立刻切回强制态恢复防护

# 永久配置位于 /etc/selinux/config（改 Disabled <-> Enforcing 需重启生效）
cat /etc/selinux/config
```

## 4. 生产排障两步根治法（拒绝一关了之）

### 第一步：用 `Permissive` 定性 + 查 AVC 审计日志定因

```bash
# 检索最近的 SELinux AVC 拒绝记录（真相全在 scontext 与 tcontext 里）
sudo ausearch -m AVC,USER_AVC -ts recent

# 若安装了 setroubleshoot-server，可直接翻译成中文/英文修复建议
sudo sealert -a /var/log/audit/audit.log
```

典型 AVC 日志一眼解码：

~~~text
type=AVC msg=audit(1797475210.123:418): avc: denied { read } for pid=1043 comm="nginx"
  name="index.html" dev="vda1" ino=524312
  scontext=system_u:system_r:httpd_t:s0
  tcontext=unconfined_u:object_r:default_t:s0
  tclass=file permissive=0
~~~

真相大白：`scontext=httpd_t` 试图 `{ read }` 文件，但新目录 `/data/www` 贴着 `tcontext=default_t`，不在 `httpd_t` 的白名单内。

### 第二步：按三大高频场景精准放行

```bash
# 【场景 1：自定义数据目录标签不对】（如迁网站到 /data/www）
sudo semanage fcontext -a -t httpd_sys_content_t "/data/www(/.*)?"
sudo restorecon -Rv /data/www

# 【场景 2：服务改用非标准端口】（如 sshd 改 2222，Nginx 监听 8888）
sudo semanage port -a -t ssh_port_t -p tcp 2222
sudo semanage port -a -t http_port_t -p tcp 8888
sudo semanage port -l | grep -E 'ssh_port_t|http_port_t'

# 【场景 3：开启服务预设高阶开关（Booleans）】（如允许 Nginx 反代连接后端端口）
getsebool -a | grep httpd_can_network
sudo setsebool -P httpd_can_network_connect on
```

> ❌ **两个最隐蔽的生产运维反模式**
> 1. **只用临时 `chcon` 改标签，不写 `semanage fcontext`**：`chcon` 只涂改单个文件扩展属性，一旦系统更新或有人跑全盘 `restorecon`，标签立刻被打回原形、业务深夜复发 403！持久修复永远遵循 **`semanage fcontext -a` + `restorecon -Rv`** 两步走。
> 2. **出问题随手把 `/etc/selinux/config` 改成 `Disabled`**：相当于拆掉整台主机的内核纵深防御，而且日后想重新启用还必须忍受停机重启与漫长全盘重新打标。

> 🧠 **核心直觉**：SELinux 是压在 `rwx` 之上的第二道白名单标签防线；排障牢记“先 `setenforce 0` 定性、查 `ausearch -m AVC` 看 `scontext`/`tcontext`，再按目录/端口/布尔开关精准放行”。

<details class="micro-quiz">
<summary>🤔 现场微思考：把在 <code>/root/index.html</code> 写好的网页用 <code>mv /root/index.html /var/www/html/</code> 移进网站根目录后 Nginx 立刻报 403，而改用 <code>cp</code> 复制过去却访问正常，底层原因是什么？</summary>

同分区 **`mv`** 只修改目录项指针、**沿用原来的 inode**，因此文件会死死带着 `/root` 目录的 `admin_home_t` 标签搬进 `/var/www/html/`，被只认 `httpd_sys_content_t` 的 Nginx 策略拦截；而 **`cp`** 会在目标目录创建**全新的 inode**，自动继承目标目录的 `httpd_sys_content_t` 标签。如果已经用了 `mv`，只需执行 `sudo restorecon -Rv /var/www/html` 按策略库重置标签即可瞬间恢复。

</details>
