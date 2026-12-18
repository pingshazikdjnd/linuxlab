站点突然遭遇接口刷量，你急着从网关日志里揪出 Top 10 来源 IP 封禁，随手一敲 `cut -d ' ' -f 1 access.log | uniq -c`，屏幕上同一个攻击 IP 却碎成十几条计数为 `1` 的残片——因为 `uniq` 从来不是全局哈希表，它只是一台死盯“上一行”的流式状态机。

## 底层原理：O(1) 内存的相邻比较状态机

`uniq` 遵循典型的 Unix 流式过滤器设计：它不会把整个文件加载到内存建哈希表，而是仅维护一个**上一行缓冲区**（`prev_line`）和计数器。

- 每读入一行 `curr_line`，只与 `prev_line` 比对；
- 若相等，则吞掉当前行（带 `-c` 时计数器加 1）；
- 若不等，则输出 `prev_line`（及计数），并用 `curr_line` 覆盖缓冲区。

**核心推论**：如果两条相同记录在文件中**不相邻**，`uniq` 会把它们当成两条独立记录分别输出！因此常规聚合必须遵循 **`sort | uniq`** 范式——先用 `sort` 把相同行聚拢在一起，再交给 `uniq` 归并计数。

## 实操一：复现“未排序直接 uniq”的统计错误

环境已在 `/root/sort_lab/access.log` 预置了 12 条模拟网关访问日志（第 1 列为客户端 IP，重复 IP 彼此穿插分布）。先直接 `uniq -c` 观察现象：

```bash
cut -d ' ' -f 1 /root/sort_lab/access.log | uniq -c
```{{exec}}

**预期输出与观察要点**：
- 你会看到 `10.0.1.12` 和 `10.0.1.8` 被拆成多条计数为 `1` 的零散输出，完全无法反映真实请求总量。

## 实操二：生产级 Top-N 频次统计管道

将标准流程串联起来：`提取列 → 排序聚拢 → 计数去重 → 按频次数值降序排名`，并将最终榜单保存到 `/root/sort_lab/ip_rank.txt`：

```bash
cut -d ' ' -f 1 /root/sort_lab/access.log | sort | uniq -c | sort -nr > /root/sort_lab/ip_rank.txt && cat /root/sort_lab/ip_rank.txt
```{{exec}}

**预期输出与观察要点**：
- 输出中两次调用了 `sort`：第一次 `sort` 按字符串把相同 IP 聚合在一起供 `uniq -c` 计数；第二次 `sort -nr` 按第 1 列的频次数字降序排名；
- 榜单第 1 名应为 `4 10.0.1.12`，第 2 名为 `3 10.0.1.8`，随后是 `2 192.168.1.5` 与 `2 172.16.0.4`，末位为 `1 10.0.1.99`。

## 实操三：精准筛选重复项（`-d`）与唯一项（`-u`）

排查配置冲突或只出现一次的异常节点时，`-d`（仅输出重复行）和 `-u`（仅输出未重复的孤立行）非常顺手；而若只需去重列表，直接 `sort -u` 少起一个进程：

```bash
cut -d ' ' -f 1 /root/sort_lab/access.log | sort | uniq -d
```{{exec}}

```bash
cut -d ' ' -f 1 /root/sort_lab/access.log | sort | uniq -u
```{{exec}}

```bash
cut -d ' ' -f 1 /root/sort_lab/access.log | sort -u
```{{exec}}

**预期输出与观察要点**：
- `uniq -d` 只输出出现次数 `>= 2` 的 4 个 IP；
- `uniq -u` 只输出仅出现 1 次的 `10.0.1.99`；
- `sort -u` 输出全部 5 个不重复 IP，且在排序阶段即完成去重，省去管道传递与额外进程开销。

> 💡 **GNU/Linux 生产环境对照**：GNU `uniq` 支持 `-w N`（仅比较前 N 个字符）、`-f N`（跳过前 N 个字段）与 `--all-repeated`；在大日志只需“保序去重”而不需要排序时，生产环境常用哈希单遍扫描 `awk '!seen[$0]++' access.log`，时间复杂度 `O(N)`，避免了 `sort` 的 `O(N log N)` 与临时磁盘 I/O，但需确保去重后的唯一键集合能放进内存。

> ⚠️ **生产避坑**：不要把 `uniq -u` 理解成“去重”！`-u` 的含义是“**仅保留原本就没重复过的行**”，所有出现 2 次及以上的行都会被直接丢弃。普通去重请用不带 `-u` 的 `uniq` 或直接用 `sort -u`。

> 🧠 **核心直觉**：`uniq` 是只记上一行的 `O(1)` 内存状态机，必须先 `sort` 聚拢再交它归并；需要按频次出 Top-N 榜单时，永远是 `sort | uniq -c | sort -nr` 两段排序。

<details class="micro-quiz">
<summary>🤔 现场微思考：生产日志有 500 万行，你只需要按原有先后顺序去掉重复 URL（不需要排序），用 <code>sort -u</code> 合适吗？更优解是什么？</summary>

不合适：`sort -u` 不仅会彻底打乱原始日志的时间先后顺序，还会引入 `O(N log N)` 排序开销甚至写爆 `/tmp` 临时空间。若唯一 URL 集合能放进内存，生产首选单遍哈希过滤 `awk '!seen[$0]++' urls.log`，时间复杂度 `O(N)` 且严格保留每条 URL 首次出现的位置。

</details>
