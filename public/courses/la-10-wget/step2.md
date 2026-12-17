> 📖 **阅读与对照模式**：`curl` 基于 `libcurl` 库，是后端开发、SRE 与网络工程师排查 API 报错、Nginx 反代配置、DNS 路由和 TLS 证书链的头号利器。本节提供覆盖完整排障闭环的生产级 `curl` 实战手册。

## 1. 排障第一式：透视 TCP、TLS 握手与完整 HTTP 报文（`-v` / `-I`）

当线上接口报 `502 Bad Gateway`、`403 Forbidden` 或 TLS 证书过期时，`-v`（verbose）能把 DNS 解析、TCP 连接、TLS 证书详情、完整请求头（`>` 开头）和响应头（`<` 开头）毫无保留地摊开在终端里：

```bash
# 查看完整握手、请求头与响应头（丢弃大段 HTML 正文免刷屏）
curl -v -o /dev/null https://api.example.com/v1/health

# 仅发送 HEAD 请求快速检查响应头、状态码与缓存命中情况（注意：部分 API 不允许 HEAD，可用 -D - -o /dev/null）
curl -I -L https://example.com
```

模拟 `-v` 关键诊断输出：

```text
*   Trying 104.21.18.42:443...
* Connected to api.example.com (104.21.18.42) port 443 (#0)
* ALPN: offers h2,http/1.1
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384
* Server certificate:
*  subject: CN=api.example.com
*  expire date: Mar 15 23:59:59 2027 GMT
*  SSL certificate verify ok.
> GET /v1/health HTTP/2
> Host: api.example.com
> User-Agent: curl/8.5.0
>
< HTTP/2 200
< content-type: application/json
< x-upstream-node: app-03
```

## 2. REST API 调试：Method、Headers、JSON 载荷与鉴权

```bash
# 发送带 Bearer Token 与 JSON Body 的 POST 请求
curl -sS -X POST https://api.example.com/v1/orders \
  -H "Authorization: Bearer ${API_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"sku":"LINUX-PRO","qty":2}'

# 从本地文件读取大段 JSON 载荷（避免 Shell 引号地狱）
curl -sS -X PUT https://api.example.com/v1/config \
  -H "Content-Type: application/json" \
  --data-binary @payload.json

# 灰度和多节点排障神技：不改 /etc/hosts，强制把域名解析到指定后端 IP（同时保留正确 TLS SNI！）
curl -v --resolve api.example.com:443:10.0.1.23 https://api.example.com/v1/health
```

> 💡 **为什么 `--resolve` 远胜于 `curl -H "Host: ..." https://10.0.1.23`？**
> 在 HTTPS 场景中，直接请求 IP + 改 `Host` 头会导致 TLS 握手阶段的 **SNI（Server Name Indication）** 缺失或证书域名不匹配报错；而 `--resolve host:port:ip` 会在 TCP 建连层直连目标内网 IP `10.0.1.23`，同时在 TLS 层照常发送 `api.example.com` 的 SNI 并完整校验证书——排查负载均衡后面哪一台后端机器异常时堪称核武器！

## 3. 自动化脚本与重试排错的“防翻车四件套”

在 CI/CD 脚本、健康检查探针或自动化运维任务中调用 `curl`，**默认行为有两个致命陷阱**：
1. 服务器返回 `HTTP 404` / `HTTP 500` 时，`curl` 默认退出码依然是 **`0`（成功）**！脚本会误以为调用成功继续往下跑！
2. 默认无总超时限制，上游半开连接（Half-open TCP）挂住时，脚本会无限卡死！

生产脚本请务必套用以下黄金组合：

```bash
curl --fail --silent --show-error --location \
  --connect-timeout 5 \
  --max-time 30 \
  --retry 3 \
  --retry-delay 2 \
  --retry-all-errors \
  https://api.example.com/v1/deploy/status
```

参数逐一拆解：
- **`-f` / `--fail`**（或新版 `--fail-with-body`）：遇到 HTTP `>= 400` 时返回非零退出码（22），让 `set -e` 脚本立即感知失败。
- **`-sS`**（`--silent --show-error`）：关闭烦人的进度条噪音，但发生网络错误时依然把错误信息打到 `stderr`。
- **`-L`**（`--location`）：自动跟随 `301`/`302`/`307` 重定向。
- **`--connect-timeout 5 --max-time 30`**：TCP 建连最多等 5 秒，整次请求最多等 30 秒，彻底杜绝僵尸任务挂死。

## 4. 精准拆解接口慢在哪里：`-w` 全链路延迟透视

客户投诉接口慢，到底慢在 DNS、TCP 建连、TLS 握手，还是后端业务处理（TTFB）？用 `-w`（write-out）模板一锤定音：

```bash
curl -sS -o /dev/null -w \
"dns_lookup:    %{time_namelookup}s\n\
tcp_connect:   %{time_connect}s\n\
tls_handshake: %{time_appconnect}s\n\
ttfb_start:    %{time_starttransfer}s\n\
total_time:    %{time_total}s\n\
http_code:     %{http_code}\n" \
https://api.example.com/v1/orders
```

模拟输出与根因判断：

```text
dns_lookup:    0.004s   # 若飙高 → 排查 /etc/resolv.conf / CoreDNS 拥塞
tcp_connect:   0.018s   # 若飙高 → 排查跨区 RTT 或丢包重传
tls_handshake: 0.049s   # 差值 (0.049 - 0.018 = 31ms) 反映 TLS 协商耗时
ttfb_start:    0.892s   # 差值高达 843ms！实锤瓶颈在后端应用/数据库慢查询，与网络无关！
total_time:    0.895s
http_code:     200
```
