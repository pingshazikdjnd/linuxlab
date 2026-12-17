> 📖 **阅读与对照模式**：当前精简离线镜像未安装 `rsync` 及 SSH 传输通道。本关深入剖析 `rsync` 远超 `cp`/`scp` 的底层增量同步算法、引发无数数据覆盖事故的“尾部斜杠陷阱”，以及生产环境必须严格遵守的 `--dry-run` 安全演练 SOP。

当你需要把一个 20 GB 的数据库快照或包含 10 万个小文件的静态站点同步到灾备机房时，`scp` 每次都会把全部 20 GB 重新加密传一遍；而 **`rsync`**（Remote Sync）往往能在几秒钟内只传输真正变动的那几 MB 字节，同时完整保留文件权限、属主、软链接和时间戳。

## 1. 底层黑科技：滚动校验增量同步算法（Delta-Transfer）

`rsync` 的高效分两层递进实现：

1. **快速元数据跳过（Quick Check）**：默认先比对源端与目标端同名文件的**文件大小（size）**和**最后修改时间（mtime）**。两者都一致则直接跳过，零磁盘内容读取、零网络传输（极少数按字节改写但大小与时间戳不变的场景，需加 `-c` / `--checksum` 强制逐文件哈希比对）。
2. **文件内部块级差分（Rolling Checksum）**：若大文件发生了局部修改（例如 10 GB 的日志文件或 VM 镜像改了中间 4 KB）：
   - **接收端**把旧文件切成固定大小的数据块（如 `S` 字节），为每一块计算两个校验值发给发送端：
     - **弱校验（类 Adler-32 滚动哈希）**：计算极快，滑动窗口每次右移 1 字节可在 `O(1)` 时间内算出新哈希；
     - **强校验（xxHash / MD5）**：抗碰撞，用于最终确认数据块 100% 一致。
   - **发送端**用滑动窗口扫描新文件：先用 `O(1)` 弱校验快速比对，只有弱校验命中哈希表时才算强校验二次核实。命中的旧块只发一个“块编号指令”，**网络上只传输真正新增或改动的差异字节流**！
   - **原子落盘保障**：`rsync` 默认先将新文件拼装写入同目录下的隐藏临时文件（如 `.app.bin.a8f91c`），写完校验无误后再调用 **`rename()` 原子替换**原文件，防止同步中途断网把线上正在读取的文件写坏成半成品。

## 2. 臭名昭著的“尾部斜杠陷阱”（Trailing Slash）

这是 `rsync` 新手甚至老手最容易翻车的语义规则——**源路径末尾有没有斜杠 `/`，完全改变目标目录层级**：

| 命令写法 | 语义解释 | 最终落盘结果 |
| :--- | :--- | :--- |
| `rsync -av /data/app /backup/`（**无**尾部斜杠） | 把 **`app` 目录本身** 连同内容一起拷过去 | 生成 **`/backup/app/...`** |
| `rsync -av /data/app/ /backup/`（**有**尾部斜杠） | 只把 **`app` 目录里面的内容** 铺到目标目录下 | 内容直接散落在 **`/backup/...`** |

> ❌ **史上最惨烈的数据清空事故：`--delete` + 少写/多写一个斜杠！**
> 某工程师想把 `/data/releases/v2/` 镜像同步到 `/var/www/html/v2/`，却不小心把目标路径写成 `/var/www/html/` 并加上了 `--delete`（删除目标端比源端多余的一切文件）：
> ```bash
> # 致命误操作：/var/www/html/ 下原本并存的 uploads/、static/、其他项目瞬间灰飞烟灭！
> rsync -av --delete /data/releases/v2/ /var/www/html/
> ```
> **铁律**：只要命令里出现 **`--delete`**，执行前 **100% 必须先加 `-n`（`--dry-run`）与 `-i`（`--itemize-changes`）空跑演练**，肉眼逐行核对将要被 `deleting` 的清单，确认零误杀后再去掉 `-n` 正式执行！

## 3. 生产级安全同步标准 SOP

### 第一步：强制 `--dry-run` 安全演练 + 变更审计（`-i`）

```bash
# -a: 归档模式（等价 -rlptgoD，保留递归/软链/权限/时间戳/属组/属主/设备）
# -v: 详细输出 | -z: 传输层压缩（内网万兆或已压缩的 .gz/.jpg/.mp4 建议去掉 -z 省 CPU）
# -n: --dry-run 演练，绝不修改任何文件！
# -i: --itemize-changes 逐条打印变更编码（谁新建、谁改内容、谁要被删除一目了然）
# -P: 等价 --partial --progress（保留大文件断点续传半成品 + 进度条）
rsync -avznPi --delete \
  --exclude='.git/' \
  --exclude='node_modules/' \
  --exclude='*.log' \
  /opt/release/dist/ deploy@prod-web-01:/var/www/app/
```

模拟 `--dry-run -i` 输出与变更码解码：

```text
sending incremental file list
*deleting   old-bundle.8a2f.js
>f+++++++++ assets/main.9c4e.js
>f.st...... index.html
.d..t...... assets/

sent 1,420 bytes  received 68 bytes  2,976.00 bytes/sec
total size is 18,452,190  speedup is 12,400.67 (DRY RUN)
```

读懂 `-i` 变更码（11 位状态字）：
- **`*deleting`**：目标端存在但源端没有，正式运行时会被**永久删除**——重点审查它！
- **`>f+++++++++`**：`>` 表示发往远端，`f` 表示普通文件，一串 `+` 表示**全新文件**。
- **`>f.st......`**：文件内容发生变化（`s` = size 变了，`t` = mtime 变了）。

### 第二步：核对无误后去掉 `-n`，并加上生产带宽限速

```bash
# --bwlimit=50m: 限制同步带宽最高 50 MB/s，避免打爆生产内网网卡影响数据库主从复制
# -e "ssh -p 2222": 指定非标准 SSH 端口或自定义密钥
rsync -avP --delete \
  --bwlimit=50m \
  --exclude='.git/' \
  -e "ssh -p 2222 -i ~/.ssh/id_ed25519_prod" \
  /opt/release/dist/ deploy@prod-web-01:/var/www/app/
```

> 💡 **进阶提示：传输已压缩大文件别盲目加 `-z`**
> 许多人习惯机械背诵 `rsync -avz`。但在千兆/万兆内网同步 `.tar.gz`、`.zst`、`.mp4` 或 `.jpg` 时，`-z` 几乎压不动体积，反而把单核 CPU 吃满变成传输瓶颈！千兆以上内网或传输压缩包时，请直接用 `rsync -avP`（不加 `-z`），速度往往反升 3~5 倍。
