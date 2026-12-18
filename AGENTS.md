# AGENTS.md — LinuxLab AI 编程与课程协作规范

本文件定义了任何 AI 编程助手与自动化代理在 `LinuxLab`（本地极速 Linux 命令行实战工作台）仓库中开展开发、重构、课程编写与验证时**必须遵守的架构约束、运行时红线与验收标准**。

---

## 1. 项目定位与技术栈红线

- **产品定位**：纯前端、纯离线、零后端依赖的浏览器真机 Linux 学习与实操工作台（非 Killercoda 克隆，严禁在 UI 或文案中残留 `Killercoda` 品牌字样）。
- **核心技术栈**：**TypeScript (strict) + Vite 8 + 零框架原生模块化架构 + xterm.js 6 + v86 (WebAssembly x86 VM) + marked 18 + fzstd + Vitest (happy-dom)**。
- **包管理器**：统一使用 **`pnpm`**（锁定 `pnpm-lock.yaml`），严禁混用 `npm install` 生成 `package-lock.json` 或用 `npx` 污染缓存；脚本与文档示例统一写 `pnpm`。
- **离线与路径要求**：
  - 应用运行时**不得依赖任何外网 CDN**（字体、脚本、WASM、BIOS、镜像、快照均本地提供）。
  - 所有指向 `public/` 下的静态资源 URL 必须通过 [resolveAssetUrl](src/config/vmProfiles.ts)（基于 `import.meta.env.BASE_URL`）构造，**禁止硬编码 `/v86/...` 或 `/courses/...` 根绝对路径**，确保任意子路径部署（`base: './'`）正常。

---

## 2. 分层目录与职责边界

修改代码时必须维持既有分层，不得把业务逻辑重新堆回入口文件：

| 目录 / 文件 | 职责 | 禁止事项 |
| --- | --- | --- |
| `src/main.ts` | 仅做依赖组装与路由分发 | 禁止写 DOM 业务细节、fetch 或 VM 逻辑 |
| `src/config/vmProfiles.ts` | 可插拔 VM 镜像/快照配置与 URL 解析 | 禁止在引擎代码中硬编码内存大小或快照路径 |
| `src/config/cheatSheet.ts` | 内置 Linux 命令与 BusyBox 差异速查数据 | 禁止在 UI 中引导用户“去翻 README” |
| `src/core/router.ts` | Hash 路由解析与历史导航 | 禁止使用 `window.location.reload()` 切页 |
| `src/core/storage.ts` | 学习进度、续学记录与终端偏好持久化 | 必须兼容隐私模式（`localStorage` 异常静默降级） |
| `src/core/vm/vmEngine.ts` | v86 生命周期状态机、单次快照解码与串行队列 | 禁止二次下载/重复解压快照 |
| `src/core/vm/vmBridge.ts` | 串口静默探针（`setup` / `stty` / `verify`）与命令历史追踪 | 禁止未经输出门控直接向串口注入探测文本 |
| `src/core/terminal/terminalController.ts` | xterm.js 封装、流式 UTF-8 编解码与跨视图挂载 | 禁止逐字节 `String.fromCharCode` 破坏中文 |
| `src/core/course/*` | 课程缓存仓储、Markdown 安全扩展、实操验收器 | 禁止绕过 `courseRepository` 重复请求 `index.json` |
| `src/ui/*` | 视图（大厅/详情/工作台/沙盒）与通用组件 | 禁止在 JS/TS 中拼写大段内联 `style="..."` |
| `src/utils/html.ts` | HTML 转义与 `data-*` 属性安全编解码 | 禁止在多处重复实现 `escapeHtml` |
| `src/styles/app.css` | 统一深色 IDE 设计系统（CSS Variables） | 保持无框架、低开销渲染，避免滥用重模糊滤镜 |
| `scripts/*` | `prepare-v86.mjs` / `gen-snapshot.mjs` / `validate-courses.mjs` | 禁止在根目录堆放一次性抓取脚本或备份目录 |
| `tests/*` | Vitest 单元测试 | 新增核心逻辑或修复协议/正则 Bug 必须补回归测试 |

---

## 3. 虚拟机（v86）与串口终端铁律

本项目基于 **Buildroot 2013.08.1 + BusyBox 1.21.1 + ash + Linux 2.6.34（32 MB 内存）** 与 v86 0.5.432 运行，改动 VM/终端代码必须牢记以下实测教训：

1. **快照单次下载解压**：由 `vmEngine.fetchAndDecodeSnapshot()` 单次拉取并 `fzstd.decompress()` 成独立 `ArrayBuffer`，以 `.slice(0)` 同时供给 `initial_state: { buffer }` 首次恢复与后续 `restore_state` 重置。
2. **串行化与异步停止**：`emulator.stop()` 是异步方法，必须 `await`；所有启动、重置、探针操作必须经过 `vmEngine.runExclusive()` 串行队列，杜绝竞态。
3. **恢复后 UART 稳定窗口**：`emulator-ready` 后需保留约 140 ms、`restore_state` + `run()` 后需保留约 80 ms 稳定窗口，再向串口发送 `setup` 命令，否则早期字节可能被未唤醒的 16550 UART IRQ 丢弃。
4. **大脚本分阶段节流发送与输入门控**：`vmBridge.runSetup()` 通过 `buildSetupPhases()` 将 `stty -echo`（55 ms 隔离）、`sendChunked()`（**48 字节 / 6 ms** 节流写入主体）、`stty echo`（35 ms 隔离）与哨兵输出分 4 阶段串行隔离；同时在静默探针期 `vmEngine.isBusy()` 为 `true`，终端输入门控自动屏蔽键盘按键，防止回显风暴撑爆模拟 UART 或按键撕裂 heredoc。
5. **防回显误匹配哨兵与多行注释隔离**：`buildSetupPayload` 与 `buildVerifyPayload` 必须使用 `printf` 拆分格式化参数（如 `printf '\n__LLB_V_%s:' '${token}'`），保证命令回显文本在数学上绝对无法提前匹配完整结果标记；`buildVerifyPayload` 使用换行隔离 `(\n...\n)` 防止末行 `#` 注释吞掉闭合括号。
6. **UTF-8 与 TTY 安全**：
   - 输入优先走 `TextEncoder` + `emulator.serial_send_bytes(0, bytes)`；输出用 `TextDecoder('utf-8', { fatal: false })` 配合 `{ stream: true }` 按帧批量刷入 xterm。
   - **禁止在窗口缩放事件中向活跃终端静默发送 `stty`**（用户在 `vi`/`less`/`top` 中会导致字符注入）；仅在初始化、重置或用户主动点击「同步尺寸」时同步 `stty rows/cols`。
7. **快照强绑定约束**：更换 `linux.iso`、修改 `memoryMB` 或升级 `v86` 后，必须执行 `pnpm run gen:snapshot` 重新生成并递增快照文件名版本号，同步更新 `src/config/vmProfiles.ts`。

---

## 4. 课程内容、文案风格与 BusyBox 兼容红线

修改或新增 `public/courses/` 下的课程内容必须同时满足以下全部规则，且通过 `pnpm run validate:courses`（**0 错误、0 警告**）：

### 4.1 索引与结构一致性
- [public/courses/courses_db.json](public/courses/courses_db.json) 为 6 大模块索引，每个 `scenario.id` 必须与 `public/courses/<id>/` 一一对应，不允许孤儿目录或重复 ID。
- 每个场景必须准确标注 `mode`：`hands-on`（完全可实操）、`partial`（适配可实操）、`reading`（深度阅读课），并填写中文 `title`、`description`、`tags` 与 `estimatedMinutes`。
- `index.json` 中的 `title`、`description`、`steps[].title` 统一使用专业规范中文。

### 4.2 写作风格（系统深入与导师带教风）
- **禁止在 Markdown 顶部重复写一级标题**（工作台顶部已渲染 `step.title`）；**正文中主节标题统一使用 `##`**，子节使用 `###`，禁止跳过 `##` 直接通篇使用 `###`。
- **禁止手写 `⌨️ 请在右侧终端手动敲入并执行：`** 等冗余前缀（`.exec-card` 组件自带提示与复制/执行按钮）。
- **场景钩子开篇、去八股、讲透机制**：开篇用 1–2 句真实开发/运维故障痛点或直觉冲突切入（避免“本步将确认……”教科书腔）；围绕真实 Linux 内核/系统调用/POSIX/协议栈机理展开，配清晰紧凑的 `~~~text` ASCII 链路/排错决策树图解与一线高危反模式。
- **灵魂收尾（核心直觉 + 折叠微思考题）**：
  - 核心步骤末尾以 `> 🧠 **核心直觉**：...` 收束（前端自动渲染为 `.callout-insight` 高亮卡片）。
  - 每关至少在核心步或末步配 1 道原生可折叠微思考题：`<details class="micro-quiz"><summary>🤔 现场微思考：...</summary>`（标签内外留空行；`<summary>` 为原始 HTML，内部行内代码必须写 `<code>...</code>` 并转义 `<`/`>`/`&`，不要写反引号或冗余的“（点击展开解析）”后缀，CSS 已自带胶囊提示）。
- **零穿帮与零残留**：禁止出现 `<br>`、`TODO`、未渲染的裸 LaTeX 数学语法（如 `$O(1)$`、`$$...$$`，本项目仅使用 `marked`，数学表达请用纯文本/Unicode 与反引号）、CommonMark 粗体解析断裂（避免闭合 `**` 紧跟全角 `）`/`”` 后直连中文，应将括注或引号移至 `**` 外侧，如 `**系统调用**（System Call）`）、裸内部关卡 ID（如 `lt-3-lsof`、`lf-3-permissions`，正文中一律使用可读中文关卡名）或中英文割裂残篇。
- **每个实操命令块必须附带「预期输出 / 观察要点」**，让学习者能立即核对执行结果。
- **防跨块正则吞并**：虽然 `markdownRenderer.ts` 与 `validate-courses.mjs` 已加固正则（`((?:(?!```)[\s\S])*?)`），仍建议在写非执行代码块与 `{{exec}}` 混排时保持围栏闭合干净（预期输出或对照块可使用 `~~~text` / `~~~bash` 或规范闭合的三反引号）。

### 4.3 BusyBox 1.21.1 + ash 实操兼容红线
- 对 `hands-on` / `partial` 关卡：**每一个 `{{exec}}` 命令块都必须在当前虚拟机中 100% 无报错跑通**！
- **绝对禁止在 `{{exec}}` 中使用以下本机缺失或裁剪项**：
  - `tar -z/-j/-J`（改用 `tar -cf - ... | gzip > x.tar.gz` / `gunzip -c x.tar.gz | tar -xf -`）
  - `free -h`（改用 `free -m`）
  - `find -size +NM`（改用 `k` 单位，如 `-size +10k`）与 `find -delete`（改用 `-exec rm -f {} +`）
  - `ls --all` / `ls --human-readable`（改用 `-la` / `-lh`）
  - `sort -h`（改用 `du -k | sort -nr`）、`df -i`（改用 `df -h`）、`dmesg -T`（改用 `dmesg | tail`）
  - `cat -n`（改用 `grep -n '^'`）、`date -d "YYYY-MM-DD"`（BusyBox `date -d` 需带时间部分 `YYYY-MM-DD HH:MM:SS`）
  - `useradd` / `usermod` / `userdel`（改用 `adduser -D` / `deluser`）、`sudo`（改用 `su`）
  - `vim` / `nano`（改用 `vi`）、`history`（改用查看 `~/.ash_history`）、`source`（改用 POSIX `.`）
  - 缺失工具：`git`、`kubectl`、`kubeadm`、`systemctl`、`journalctl`、`ss`、`strace`、`tcpdump`、`nc`、`curl`、`rsync`、`tmux`、`screen`、`locate`、`updatedb`、`whereis`、`cal`、`stat`、`lscpu`、`lsblk`、`nproc`、`pkill`、`pgrep`。
- 只要本机写法与标准 GNU/Linux 不同，必须在 `{{exec}}` 紧下方补充 `> 💡 **GNU/Linux 生产环境对照**：...` 讲清生产标准写法。
- 对 `reading` 关卡：**严禁出现任何 `{{exec}}`**，全部使用普通代码块，且首步骤开头保留 `> 📖 **阅读与对照模式**：...` 说明。

### 4.4 `setup` 与 `check` 自动验收规范
- `details.setup` 必须使用纯 POSIX `sh`（BusyBox `ash`）兼容语法（避免 bash 数组、花括号展开 `{a,b}`、`[[ ... ]]`），优先使用纯 ASCII 文本与小体量样本（避免在 32 MB 内存镜像中生成 > 1 MB 大文件）。
- `steps[].check` 至少配置 `description`、`hint` 以及 `shell` 或 `commandPatterns` 之一：
  - `shell` 断言必须为 BusyBox 兼容的 POSIX 表达式（如 `[ -f ... ]`、`[ -x ... ]`、`[ -L ... ]`、`grep -q`、`id`），**严禁使用 `stat`**。
  - 凡涉及文件/权限/链接/目录/用户变更的步骤优先使用 `shell` 真实状态校验；纯查看类步骤使用 `commandPatterns` 校验。

---

## 5. 改动验收与提交流程

任何代码或课程改动在提交前**必须全部通过以下检查**：

```bash
pnpm run typecheck         # TypeScript 严格模式 0 错误
pnpm run test              # Vitest 单元测试全部通过
pnpm run validate:courses  # 课程结构、排版与 BusyBox 兼容性 0 错误、0 警告（含警告即返回非 0 退出码）
pnpm run build             # Vite 生产打包通过
```

若修改涉及 `vmEngine`、`vmBridge`、`terminalController`、`workspaceView` 或 `setup`/`verify` 机制，还需在生产构建（`pnpm run preview` 或静态服 `dist/`）下实测：
1. 快照仅单次下载且无控制台报错 / 404；
2. 实操关自动 `setup`、命令执行与「验证本步」全链路通过；
3. 切关重置后环境干净、无上一关残留文件；
4. 阅读课默认进入专注阅读模式且不误触发虚拟机启动。

### Git 提交规范
- 使用清晰、语义化的中文或 Conventional Commits 标题（如 `refactor: ...`、`feat: ...`、`fix: ...`、`docs: ...`、`content: ...`）。
- 提交前确认 `git status` 干净，不把 `node_modules/`、`dist/`、临时调试脚本或编辑器私有配置纳入版本控制。
