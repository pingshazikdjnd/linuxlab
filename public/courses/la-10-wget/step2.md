CI/CD 发布脚本里用 `curl` 调健康检查接口，服务端明明已经返回了 `HTTP 500`，流水线却一路绿灯把故障版本推向全量流量——原因出在默认行为上：**只要 TCP 没断，`curl` 收到 404/500 时退出码依然是 `0`！** 用好 `curl` 做排障和自动化，必须掌握全链路透视、灰度直连与脚本防翻车四件套。

## 1. 排障第一式：透视 TCP、TLS 握手与完整报文（`-v` / `-I`）

接口报 `502`、`403` 或 TLS 握手异常时，`-v`（verbose）能把 DNS 解析、TCP 建连、TLS 证书有效期、请求头（`>`）与响应头（`<`）一次性摊开在眼前：

```bash
# 查看完整握手、请求头与响应头（丢弃 HTML 正文防刷屏）
curl -v -o /dev/null https://api.example.com/v1/health

# 仅发 HEAD 请求快速核查响应头、跳转链与缓存命中（若接口禁 HEAD 可改用 -D - -o /dev/null）
curl -I -L https://example.com
```

典型 `-v` 诊断片段：

~~~text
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
~~~

## 2. REST API 调试与 `--resolve` 灰度节点直连

```bash
# 携带 Bearer Token 与 JSON Body 发送 POST 请求
curl -sS -X POST https://api.example.com/v1/orders \
  -H "Authorization: Bearer ${API_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"sku":"LINUX-PRO","qty":2}'

# 从本地文件读取大段 JSON 载荷（彻底告别 Shell 引号转义地狱）
curl -sS -X PUT https://api.example.com/v1/config \
  -H "Content-Type: application/json" \
  --data-binary @payload.json

# 负载均衡排障神器：不改 /etc/hosts，把域名直指指定后端 IP 且保留完整 TLS SNI！
curl -v --resolve api.example.com:443:10.0.1.23 https://api.example.com/v1/health
```

> 💡 **为什么 `--resolve` 完胜 `curl -H "Host: ..." https://10.0.1.23`？**
> HTTPS 握手阶段的 **SNI（Server Name Indication）** 与证书域名校验发生在发送 HTTP `Host` 头之前。直接连 IP 再改 `Host` 头会导致 SNI 缺失或证书主机名不匹配；而 `--resolve host:port:ip` 只改写底层连接 IP，TLS 层仍照常发送域名 SNI 并严格校验证书，精准定位负载均衡后面某一台病灶节点时堪称核武器。

## 3. 自动化脚本防翻车四件套

> ❌ **高危反模式：在 CI/CD 与告警脚本里裸写 `curl https://...`**
> 默认 `curl` 有两大深坑：一是收到 `HTTP 404/500` 仍返回退出码 `0`，导致 `set -e` 脚本浑然不觉；二是没有总超时上限，遇上上游半开连接会无限挂死整个流水线。

生产自动化调用请固定套用以下组合：

```bash
curl --fail --silent --show-error --location \
  --connect-timeout 5 \
  --max-time 30 \
  --retry 3 \
  --retry-delay 2 \
  --retry-all-errors \
  https://api.example.com/v1/deploy/status
```

- **`-f` / `--fail`**（新版可用 `--fail-with-body` 保留错误响应体）：遇 `HTTP >= 400` 立刻返回非零退出码 `22`。
- **`-sS`**：关闭进度条噪音，但遇网络异常依然向 `stderr` 报错。
- **`-L`**：自动跟随 `301`/`302`/`307` 重定向。
- **`--connect-timeout 5 --max-time 30`**：同时封顶建连等待与请求总耗时，杜绝僵尸任务。

## 4. 全链路耗时拆解：`-w` 一锤定音慢在哪里

接口响应慢到 1 秒，究竟慢在 DNS、TCP、TLS 还是后端业务/数据库（TTFB）？用 `-w` 模板拆出完整时间瀑布：

~~~text
  0s ──▶ [DNS 解析] ──▶ [TCP 握手] ──▶ [TLS 协商] ──▶ [后端处理 TTFB] ──▶ [下载完成]
      namelookup      connect      appconnect     starttransfer        total
~~~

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

示例输出与归因判断：

~~~text
dns_lookup:    0.004s   # 飙高 → 查 /etc/resolv.conf 或 CoreDNS 拥塞
tcp_connect:   0.018s   # 飙高 → 查跨区 RTT 或丢包重传
tls_handshake: 0.049s   # 差值 31ms → TLS 协商耗时正常
ttfb_start:    0.892s   # 差值高达 843ms！实锤瓶颈在后端应用或慢 SQL，网络无罪
total_time:    0.895s
http_code:     200
~~~

> 🧠 **核心直觉**：排障看握手用 `-v`，灰度测单机用 `--resolve`，写脚本必加 `-fsSL` 与双超时，定责慢接口靠 `-w` 算各阶段差值。

<details class="micro-quiz">
<summary>🤔 现场微思考：排查线上 HTTPS 集群某台后端节点 <code>10.0.1.23</code> 时，为什么执行 <code>curl -H "Host: api.example.com" https://10.0.1.23/v1/health</code> 会报证书校验失败，而 <code>--resolve api.example.com:443:10.0.1.23</code> 能完美通过？</summary>

因为 **TLS 握手早于 HTTP 请求头发送**。前者 URL 主机是裸 IP `10.0.1.23`，TLS 握手阶段无法发送 `api.example.com` 的 SNI（导致 Nginx 多虚拟主机可能下发错误默认证书），且 `curl` 会拿 IP 去比对证书里的域名而校验失败；后者用 `--resolve` 保持 URL 域名不变，仅把 TCP 目标定向到 `10.0.1.23`，TLS 层的 SNI 与域名证书校验均完全真实还原线上流量。

</details>
