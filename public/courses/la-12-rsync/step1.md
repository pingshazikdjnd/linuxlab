> 📖 **阅读与对照模式**：本关剖析 `rsync` 块级滚动校验算法、尾部斜杠语义陷阱与 `--dry-run -i` 安全演练 SOP，可在本地或测试机同步对照。

发版同步静态站点时，工程师在源路径末尾顺手多敲了一个斜杠 `/` 再配上一个 `--delete`，3 秒钟就把线上 `/var/www/html/` 下原本共存的上传目录和其他子站点清空得干干净净。`rsync` 是跨机房海量数据同步的王者，但驾驭它必须同时吃透两件事：**增量差分机理**与**绝不容错的尾部斜杠规则**。

## 1. 底层黑科技：两层增量同步与原子落盘

相比每次全量重传的 `scp`，`rsync` 靠两层递进策略把 20 GB 同步压缩到几秒钟：

1. **快速元数据跳过（Quick Check）**：默认先比对同名文件的**体积（size）**与**修改时间（mtime）**，两者一致直接跳过，零磁盘读取、零网络流量（仅在内容改写但 size 与 mtime 不变的极少数场景才加 `-c` / `--checksum` 强制逐文件算哈希）。
2. **文件内部块级差分（Rolling Checksum）**：即使 10 GB 的大文件只改了中间 4 KB：
   - **接收端**把旧文件按固定块大小切分，为每块计算**弱校验**（类 Adler-32 滚动哈希，窗口右移 1 字节耗时 `O(1)`）和**强校验**（xxHash / MD5）发给发送端；
   - **发送端**用滑动窗口扫描新文件：先用 `O(1)` 弱校验快筛，命中再算强校验复核；未变动的旧块只发一个“块编号指令”，**网络上只传输真正新增或改动的差异字节**。
3. **临时文件 + `rename()` 原子替换**：`rsync` 先把拼装好的新文件写到同目录隐藏临时文件（如 `.app.bin.a8f91c`），写完校验通过后再调用 **`rename()` 原子替换**原文件，彻底避免中途断网把线上正在读取的文件写残。

## 2. 臭名昭著的“尾部斜杠陷阱”（Trailing Slash）

**源路径末尾有没有 `/`，会彻底改变目标端的目录层级**——先看透这张图，再碰 `--delete`：

~~~text
  源目录树: /data/app/ ──▶ { index.html, config.yaml }

  [无尾部斜杠]  rsync -av /data/app  /backup/   ──▶ 把“app 目录本体”搬进目标目录
                结果: /backup/app/index.html
                      /backup/app/config.yaml

  [有尾部斜杠]  rsync -av /data/app/ /backup/   ──▶ 只把“app 里面的内容”直接摊平到目标目录
                结果: /backup/index.html
                      /backup/config.yaml  (若叠加 --delete，/backup/ 原有其他文件会被全数删除！)
~~~

> ❌ **史上最惨烈清盘事故：`--delete` 撞上斜杠或目录错位**
> 想把 `/data/releases/v2/` 镜像到 `/var/www/html/v2/`，却把目标少写了一级目录，又加了 `--delete`（删除目标端比源端多余的一切文件）：
> ```bash
> # 致命误操作：/var/www/html/ 原有的 uploads/、static/ 与其他项目瞬间蒸发！
> rsync -av --delete /data/releases/v2/ /var/www/html/
> ```
> **铁律**：只要命令里出现 **`--delete`**，正式跑之前 **100% 必须先加 `-n`（`--dry-run`）和 `-i`（`--itemize-changes`）空跑预演**，逐行核对所有 `*deleting` 条目确认零误杀，再去掉 `-n` 执行！

## 3. 生产级安全同步标准 SOP

### 第一步：强制 `--dry-run` 空跑 + 逐项变更审计（`-i`）

```bash
# -a: 归档模式（等价 -rlptgoD，保留递归/软链/权限/时间戳/属主属组）
# -v: 详细输出 | -z: 传输压缩（千兆以上内网或传已压缩文件建议去掉 -z 省 CPU）
# -n: --dry-run 空跑演练，绝不改动任何文件！
# -i: --itemize-changes 打印 11 位变更状态码，谁新建、谁改动、谁被删一目了然
# -P: 等价 --partial --progress（保留大文件断点半成品 + 实时进度）
rsync -avznPi --delete \
  --exclude='.git/' \
  --exclude='node_modules/' \
  --exclude='*.log' \
  /opt/release/dist/ deploy@prod-web-01:/var/www/app/
```

模拟 `--dry-run -i` 输出解码：

~~~text
sending incremental file list
*deleting   old-bundle.8a2f.js
>f+++++++++ assets/main.9c4e.js
>f.st...... index.html
.d..t...... assets/

sent 1,420 bytes  received 68 bytes  2,976.00 bytes/sec
total size is 18,452,190  speedup is 12,400.67 (DRY RUN)
~~~

- **`*deleting`**：目标端多出来的旧文件，正式执行后会被**永久删除**——重点审查对象。
- **`>f+++++++++`**：`>` 表示发往远端，`f` 表示普通文件，一串 `+` 表示全新文件。
- **`>f.st......`**：文件内容变化（`s` = size 变更，`t` = mtime 变更）。

### 第二步：核对零误杀后去掉 `-n`，并加生产带宽限速

```bash
# --bwlimit=50m: 限制带宽上限 50 MB/s，避免打满生产内网网卡拖垮数据库主从复制
# -e "ssh ...": 指定非标 SSH 端口与专用私钥
rsync -avP --delete \
  --bwlimit=50m \
  --exclude='.git/' \
  -e "ssh -p 2222 -i ~/.ssh/id_ed25519_prod" \
  /opt/release/dist/ deploy@prod-web-01:/var/www/app/
```

> ⚠️ **生产避坑：内网传大压缩包别机械套 `-z`**
> 很多人习惯死背 `rsync -avz`。但在千兆/万兆内网同步 `.tar.gz`、`.zst`、`.mp4` 或 `.jpg` 时，`-z` 几乎压不出额外空间，反而把单核 CPU 吃满沦为传输瓶颈！高速内网或同步已压缩资产时改用 `rsync -avP`，吞吐往往反升 3~5 倍。

> 🧠 **核心直觉**：`rsync` 靠“size/mtime 快筛 + 块级滚动校验 + `rename()` 原子替换”实现极速安全同步，而防误删的护身符永远是看清源路径尾部斜杠并先跑 `-ni`。

<details class="micro-quiz">
<summary>🤔 现场微思考：一个固定大小 100 MB 的加密容器文件在本地改写了内部字节，但工具把它的修改时间（mtime）还原成了旧值，为什么执行 <code>rsync -av</code> 时会直接跳过它、完全没同步改动？</summary>

因为 `rsync` 默认启用 **Quick Check（快速元数据比对）**——只要源端与目标端同名文件的**字节大小（size）和修改时间（mtime）都相同**，它就认定文件内容没变并直接跳过，根本不会去读磁盘内容。面对这类原地修改且体积与时间戳均不变的特殊文件，必须显式加上 `-c`（`--checksum`）强制计算文件内容校验和来触发同步。

</details>
