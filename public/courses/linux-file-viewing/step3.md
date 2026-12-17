在 CI/CD 流水线、容器启动脚本（Entrypoint）或批量修改百台服务器配置时，不可能手动逐台打开 `vi` 编辑。`sed`（Stream Editor，流编辑器）让你用一行确定性指令完成批量替换、行提取与精准删行。

## 底层原理：模式空间（Pattern Space）执行循环

理解 `sed` 的关键在于它严格按“逐行流水线”运转：
1. 从输入流读取一行（**剥离末尾 `\n`**），放入内存缓冲区——**模式空间（Pattern Space）**；
2. 依次检查每个编辑指令的地址条件（如行号 `1,4` 或正则 `/^#/`）；命中则修改模式空间内容；
3. 本轮脚本执行完毕后，若未指定 `-n`（静默模式），自动把模式空间内容加上 `\n` 打印到标准输出；
4. 清空模式空间，读取下一行循环往复。

### 高频指令速查

- **替换 `s|旧模式|新文本|修饰符`**：默认只替换每行**第 1 次**匹配，加 `g`（Global）替换整行所有匹配；**分隔符不限于 `/`**——替换 URL 或 Linux 路径时改用 `|` 或 `#` 可彻底告别 `\/` 反斜杠地狱！
- **删除 `d`**：清空当前模式空间并立刻跳过后续命令，进入下一行（如 `/^#/d` 删注释行、`/^\s*$/d` 或 `/^$/d` 删空行）。
- **静默提取 `-n '...p'`**：关闭默认输出，只打印匹配地址的行（如 `sed -n '1,4p'` 只看前 4 行）。

## 实操一：无侵入干跑预览（不修改原文件）

**生产铁律：执行 `sed -i` 原地修改前，永远先不加 `-i` 干跑预览！** 环境已预置 `/root/view_lab/nginx.conf`，其中 `server_name` 与两处 `http://old-api.internal` 需要切换为新域名。先在屏幕上预览替换效果：

```bash
sed 's|http://old-api.internal|https://api.prod.local|g' /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 屏幕上 `proxy_pass` 与 `proxy_set_header` 两行已变为 `https://api.prod.local`，但磁盘上的 `/root/view_lab/nginx.conf` 纹丝未动；
- 注意 `server_name old-api.internal;` 没有 `http://` 前缀，因此未被上面那条规则命中——这正是干跑预览帮我们抓出的遗漏！

## 实操二：先备份再 `-i` 就地改造并清理注释与空行

先用 `cp` 保留一份 `.bak` 备份，再通过多条 `-e` 规则一次性完成 URL 替换、主机名替换，以及删除 `#` 注释行与空行：

```bash
cp /root/view_lab/nginx.conf /root/view_lab/nginx.conf.bak
```{{exec}}

```bash
sed -i -e 's|http://old-api.internal|https://api.prod.local|g' -e 's|old-api.internal|api.prod.local|g' -e '/^#/d' -e '/^$/d' /root/view_lab/nginx.conf && cat /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 注释行与空行已彻底清除，配置紧凑整洁；
- `server_name` 变为 `api.prod.local;`，两处上游地址均已更新为 `https://api.prod.local`。

## 实操三：静默提取指定行区间（`-n '1,4p'`）

从改造后的配置文件中精准截取第 1 到第 4 行：

```bash
sed -n '1,4p' /root/view_lab/nginx.conf
```{{exec}}

**预期输出与观察要点**：
- 仅打印 `server {` 起的前 4 行配置，非常适合按行号截取超长配置文件中的某一段。

> 💡 **GNU/Linux 生产环境对照**：GNU `sed` 支持 `-i.bak`（原地修改同时自动生成同名 `.bak` 备份）与 `-E`（开启扩展正则，无需转义 `+`/`?`/`()`）；本机 BusyBox 1.21.1 `sed` 的 `-i` **不支持直接拼接后缀**（需先手动 `cp` 备份），开启扩展正则请用 `-r`。

## 生产避坑与高危反模式

> ❌ **高危反模式：对符号链接直接跑 `sed -i`，或跳步不备份直接改线上配置**
> `sed -i` 的底层实现是**在同目录创建临时文件写入新内容，再 `rename()` 原子覆盖原文件名**——这会改变文件的 inode！如果目标路径是一个软链接（例如 `/etc/nginx/sites-enabled/default -> ../sites-available/default`），直接跑 `sed -i` 会**直接砸断软链接，把它变成独立普通文件**（GNU `sed` 需加 `--follow-symlinks` 才能安全穿透软链接）。
