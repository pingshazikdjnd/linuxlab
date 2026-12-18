> 📖 **阅读与对照模式**：本关拆解生产机大文件下载与断点续传机制，涵盖 `wget` 带宽限速、离线镜像及下载安全红线，可在本地终端对照。

跨机房拉取一个 20 GB 的数据库快照忘加限速，瞬间把生产千兆网卡打满，顺带把同台机器上的 RPC 心跳和主从复制拖到超时告警；或者弱网下载到 98% 时连接一闪断，前功尽弃重头再来。把 `wget` 用成生产利器，既要懂断点续传协议，更要守住限速与完整性红线。

`wget` 与 `curl` 虽然常被并提，定位却壁垒分明：
- **`wget`**：专注**非交互式文件下载与递归镜像**的重卡——默认直接落盘、原生支持断点续传、断网自动重试与整站镜像。
- **`curl`**：专注**HTTP/TLS 协议调试与 API 交互**的瑞士军刀（下一步详解）——默认输出到 `stdout`，精细操控请求头、证书、代理与耗时拆解。

## 1. 断点续传底层协议：`Range` 与 `206 Partial Content`

给 `wget` 加上 **`-c`（`--continue`）** 后，它不会傻傻重头下载，而是通过 HTTP 字节范围协议从断点无缝接续：

~~~text
  本地 wget -c                                         远端文件服务器
       │  1. stat() 查本地半成品体积 = 104,857,600 B          │
       │  2. GET /app.tar.gz + Range: bytes=104857600-       │
       │────────────────────────────────────────────────────▶│
       │  3. HTTP/1.1 206 Partial Content                    │
       │     Content-Range: bytes 104857600-524287999/...    │
       │◀────────────────────────────────────────────────────│
       │  4. 以追加模式写入剩余字节 ──▶ 完成后核验 sha256sum    │
~~~

若服务端支持断点续传（响应头含 `Accept-Ranges: bytes`），就会返回 `206` 直接推送剩余切片；否则返回 `200 OK` 退回全量下载。

## 2. 生产级 `wget` 黄金参数组合

```bash
# 1. 大文件下载标准姿势：断点续传 + 带宽限速（护住生产网卡！）+ 超时重试 + 指定路径
wget -c \
  --limit-rate=20m \
  --tries=5 \
  --timeout=15 \
  -O /data/releases/app-v2.4.tar.gz \
  https://artifacts.internal/releases/app-v2.4.tar.gz

# 2. 后台静默下载（自动脱离终端，不惧 SSH 断线，进度写入日志文件）
wget -b -c -o /var/log/wget-iso.log https://mirror.example.com/debian-12.iso
tail -f /var/log/wget-iso.log

# 3. 批量下载清单文件中的所有 URL
wget -i urls.txt -P /data/downloads/

# 4. 礼貌递归镜像静态文档站（控速、不越界到父目录、重写本地相对链接）
wget --mirror \
  --convert-links \
  --adjust-extension \
  --page-requisites \
  --no-parent \
  --wait=1 --random-wait \
  https://docs.example.com/manual/
```

模拟断点续传输出：

~~~text
--2026-12-17 10:18:02--  https://artifacts.internal/releases/app-v2.4.tar.gz
Resolving artifacts.internal... 10.0.2.50
Connecting to artifacts.internal|10.0.2.50|:443... connected.
HTTP request sent, awaiting response... 206 Partial Content
Length: 524288000 (500M), 124288000 (119M) remaining [application/gzip]
Saving to: '/data/releases/app-v2.4.tar.gz'

app-v2.4.tar.gz     100%[+++++++++==========>] 500.00M  19.8MB/s    in 6.0s
~~~

留意进度条里的 **`+` 号**代表上次本地已有字节区间，**`=` 号**代表本次通过 `206 Partial Content` 新续传的部分。

## 3. 安全红线与生产反模式

> ❌ **四大高危反模式**
> 1. **`wget -qO- https://xxx/install.sh | sudo bash` 盲目管道执行**：既容易遭遇供应链投毒，还有隐蔽的“断流截断”惨剧——脚本传到一半网络断开，残缺行可能把 `rm -rf /tmp/build` 截成 `rm -rf /` 并当场执行！**正确做法**：先落盘到本地 → 审阅内容并核验 `sha256sum` → 再运行。
> 2. **用 `--no-check-certificate` 关闭 HTTPS 证书校验**：内网自签证书报错时切忌一刀切关闭校验（等于向中间人敞开大门），应使用 `--ca-certificate=/etc/ssl/certs/corp-ca.crt` 显式信任企业根证书。
> 3. **`-O` 与 `-c` 混用覆盖同名更新包**：若上游覆盖了同名文件却未改版本号，续传可能把新包的后半截拼在旧包前半截后面导致静默损坏——生产落盘后务必校验 **`sha256sum`**。
> 4. **在生产核心节点不限速拉 GB 级镜像**：打满网卡直接诱发集群心跳超时与误摘节点，生产拉大包必须配 **`--limit-rate`**。

> 🧠 **核心直觉**：生产用 `wget` 拉大包记住四条线——`-c` 走 HTTP `Range` 续传、`--limit-rate` 保网卡、不裸管 `| bash`、下完必验 `sha256sum`。
