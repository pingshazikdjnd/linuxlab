> 📖 **阅读与对照模式**：当前浏览器离线虚拟机没有外部互联网连接，且未安装完整版 GNU `wget` 与 `curl`。本关聚焦生产服务器下载大文件、断点续传、带宽治理及 HTTP 接口排错的底层协议原理与标准用法对照。

在命令行工具箱里，`wget` 与 `curl` 常被混为一谈，其实两者的定位壁垒分明：
- **`wget`** 是专注**非交互式文件下载与递归镜像**的重型卡车——默认直接把远程文件落盘、原生支持 HTTP/FTP 递归抓站、自动断点续传与断网重试。
- **`curl`** 是专注**网络协议调试与 API 交互**的瑞士军刀（下一节详解）——默认将响应输出到 `stdout`，支持 20+ 种协议、精细控制请求头/TLS/代理与微服务排错。

## 1. 断点续传底层机制：HTTP `Range` 与 `206 Partial Content`

在跨机房或弱网环境下下载几十 GB 的数据库备份或 OS ISO 镜像时，最怕下到 98% 网络一抖动前功尽弃。加上 **`-c`（`--continue`）** 后，`wget` 的协议交互如下：
1. `wget` 先用 `stat()` 读取本地已下载半成品文件的当前字节大小（例如 `104857600` 字节 = 100 MB）。
2. 向服务端发送带 **`Range: bytes=104857600-`** 请求头的 HTTP GET 报文。
3. 若服务器支持断点续传（响应头含 `Accept-Ranges: bytes`），服务端返回 **`HTTP/1.1 206 Partial Content`**，并直接从第 `104857600` 字节开始推送剩余数据；`wget` 以追加模式写入本地文件，实现秒级续传。

## 2. 生产级 `wget` 黄金参数组合

```bash
# 1. 下载大文件并显式指定落盘路径 + 断点续传 + 限速（防止打满生产网卡挤垮业务流量！）
wget -c \
  --limit-rate=20m \
  --tries=5 \
  --timeout=15 \
  -O /data/releases/app-v2.4.tar.gz \
  https://artifacts.internal/releases/app-v2.4.tar.gz

# 2. 后台静默下载（自动脱离终端，不惧 SSH 断开，进度写入 wget-log）
wget -b -c -o /var/log/wget-iso.log https://mirror.example.com/debian-12.iso
tail -f /var/log/wget-iso.log

# 3. 批量下载清单文件中的所有 URL
wget -i urls.txt -P /data/downloads/

# 4. 礼貌递归镜像静态文档站点（控制抓取间隔、不向上越界到父目录、重写本地相对链接）
wget --mirror \
  --convert-links \
  --adjust-extension \
  --page-requisites \
  --no-parent \
  --wait=1 --random-wait \
  https://docs.example.com/manual/
```

模拟断点续传与限速输出：

```text
--2026-12-17 10:18:02--  https://artifacts.internal/releases/app-v2.4.tar.gz
Resolving artifacts.internal... 10.0.2.50
Connecting to artifacts.internal|10.0.2.50|:443... connected.
HTTP request sent, awaiting response... 206 Partial Content
Length: 524288000 (500M), 124288000 (119M) remaining [application/gzip]
Saving to: ‘/data/releases/app-v2.4.tar.gz’

app-v2.4.tar.gz     100%[+++++++++==========>] 500.00M  19.8MB/s    in 6.0s
```

注意进度条里的 **`+` 号**代表上次已下载的本地字节区间，**`=` 号**代表本次通过 `206 Partial Content` 新续传的部分。

## 3. 安全红线与生产反模式

> ❌ **四大高危反模式**
> 1. **`wget -qO- https://xxx/install.sh | sudo bash` 盲目管道执行**：这是供应链投毒与中间人劫持的重灾区！更隐蔽的风险是：如果下载在脚本写到一半时网络断开，残缺脚本可能把 `rm -rf /tmp/build` 截断成 `rm -rf /` 并直接执行！**正确做法**：先下载到本地 → 检查代码与 `sha256sum` 校验和 → 确认无误后再运行。
> 2. **用 `--no-check-certificate` 绕过 HTTPS 证书校验**：遇到内网自签证书报错时切忌一刀切关闭证书验证（这会让 TLS 退化为可被任意中间人监听篡改的通道），正确做法是通过 `--ca-certificate=/etc/ssl/certs/corp-ca.crt` 显式信任企业根证书。
> 3. **把 `-O` 和 `-c` 混用于同名覆盖场景**：`-O file` 会在开始前截断目标文件，而与 `-c` 同用时若上游文件已更新却未改名，可能把新文件的后半截拼在旧文件前半截后面造成文件静默损坏——生产下载后务必做 **`sha256sum`** 完整性校验。
> 4. **在生产核心业务机不限速拉取 GB 级镜像**：千兆网卡被打满会导致同一台机器上的 RPC 心跳超时、集群误判节点宕机。生产拉大包必须加 **`--limit-rate`**。
