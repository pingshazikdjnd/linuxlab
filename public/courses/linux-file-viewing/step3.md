要把集群里几十台 Nginx 节点的旧上游域名切换成新 HTTPS 地址，逐台开 `vi` 手改既慢又容易漏改；可一旦图省事没做干跑预览就直接上 `sed -i`，不仅可能漏掉不带 `http://` 前缀的 `server_name`，还可能一脚把 `sites-enabled/` 里的配置软链接原地砸断。用好 `sed`（Stream Editor，流编辑器），关键在于摸清它的逐行模式空间与原地落盘机制。

## 底层原理：模式空间（Pattern Space）执行循环

`sed` 严格按照“逐行流水线”处理输入流：
1. 从输入流读取一行（**剥离末尾 `\n`**），放入内存缓冲区——**模式空间（Pattern Space）**；
2. 依次检查每条编辑指令的地址条件（如行号 `1,4` 或正则 `/^#/`），命中即修改模式空间内容；
3. 本轮脚本执行完毕后，若未指定 `-n`（静默模式），自动把模式空间补回 `\n` 打印到标准输出；
4. 清空模式空间，读取下一行循环往复。

### 高频指令速查

- **替换 `s|旧模式|新文本|修饰符`**：默认只替换每行**第 1 次**匹配，加 `g`（Global）替换整行全部匹配；**分隔符不限于 `/`**——替换 URL 或 Linux 路径时改用 `|` 或 `#` 可彻底告别 `\/` 反斜杠地狱。
- **删除 `d`**：清空当前模式空间并立即跳过后续指令进入下一行（如 `/^#/d` 删注释行、`/^\s*$/d` 或 `/^$/d` 删空行）。
- **静默提取 `-n '...p'`**：关闭默认输出，仅打印命中地址的行（如 `sed -n '1,4p'` 只取前 4 行）。

## 实操一：无侵入干跑预览（不修改原文件）

**生产铁律：执行 `sed -i` 原地修改前，永远先不加 `-i` 干跑预览！** 环境已预置 `/root/view_lab/nginx.conf`，其中 `server_name` 与两处 `http://old-api.internal` 需要切换为新域名。先在屏幕上预览替换效果：

```bash
sed 's|http://old-api.internal|https://api.prod.local|g' /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 屏幕上 `proxy_pass` 与 `proxy_set_header` 两行已变为 `https://api.prod.local`，而磁盘上的 `/root/view_lab/nginx.conf` 纹丝未动；
- 留意 `server_name old-api.internal;` 因为不含 `http://` 前缀未被命中——这正是干跑预览帮我们提前抓出的漏网之鱼。

## 实操二：先备份再 `-i` 就地改造并清理注释与空行

先用 `cp` 留好 `.bak` 备份，再通过多条 `-e` 规则一次性完成 URL 替换、主机名替换，以及清理 `#` 注释行与空行：

```bash
cp /root/view_lab/nginx.conf /root/view_lab/nginx.conf.bak
```{{exec}}

```bash
sed -i -e 's|http://old-api.internal|https://api.prod.local|g' -e 's|old-api.internal|api.prod.local|g' -e '/^#/d' -e '/^$/d' /root/view_lab/nginx.conf && cat /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 注释行与空行已全部清除，配置紧凑清晰；
- `server_name` 变为 `api.prod.local;`，两处上游地址也已统一更新为 `https://api.prod.local`。

## 实操三：静默提取指定行区间（`-n '1,4p'`）

从改造后的配置文件中精准截取第 1 到第 4 行：

```bash
sed -n '1,4p' /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 仅打印 `server {` 起的前 4 行配置，按行号截取超长配置文件片段时非常顺手。

> 💡 **GNU/Linux 生产环境对照**：GNU `sed` 支持 `-i.bak`（原地修改同时自动生成同名 `.bak` 备份）与 `-E`（开启扩展正则，无需转义 `+`/`?`/`()`）；本机 BusyBox 1.21.1 `sed` 的 `-i` **不支持直接拼接后缀**（需先手动 `cp` 备份），开启扩展正则请用 `-r`。

## 生产避坑与高危反模式

> ❌ **高危反模式：对符号链接直接跑 `sed -i`，或跳步不备份直接改线上配置**
> `sed -i` 的底层实现是**在同目录新建临时文件写入新内容，再 `rename()` 原子覆盖原文件名**——这会更换文件的 Inode！如果目标路径是一个软链接（如 `/etc/nginx/sites-enabled/default -> ../sites-available/default`），直接跑 `sed -i` 会**当场砸断软链接，把它变成独立普通文件**（GNU `sed` 需加 `--follow-symlinks` 才能穿透修改源目标）。

> 🧠 **核心直觉**：`sed` 靠逐行模式空间实现流式改造，写生产替换时永远坚持“自定义 `|` 分隔符 + 不带 `-i` 先预览 + 先备份再原地落盘”。

<details class="micro-quiz">
<summary>🤔 现场微思考：对软链接 <code>/etc/nginx/sites-enabled/app.conf</code>（指向 <code>../sites-available/app.conf</code>）直接执行 <code>sed -i 's/80/8080/g'</code> 后，为什么发现 <code>sites-available/app.conf</code> 纹丝未动，且软链接消失了？</summary>

因为 `sed -i` 并非直接打开原文件原地覆写字节，而是在 `sites-enabled/` 目录下创建临时文件写完新内容，再用 `rename(2)` 把临时文件原子替换掉原来的目录项 `app.conf`。结果原有的符号链接被新的普通文件覆盖，`sites-available/app.conf` 从头到尾没被改过；生产环境应对源文件本体执行修改，或在 GNU `sed` 中显式加 `--follow-symlinks`。

</details>
