<div align="center">

# LinuxLab

**零后端 · 纯离线 · 浏览器真机 Linux 命令行实战工作台**

[![在线体验](https://img.shields.io/badge/Live_Demo-GitHub_Pages-22c55e?style=flat-square&logo=githubpages&logoColor=white)](https://pingshazikdjnd.github.io/linuxlab/)
[![License](https://img.shields.io/badge/License-MIT-3b82f6?style=flat-square)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Vite](https://img.shields.io/badge/Vite-8-646cff?style=flat-square&logo=vite&logoColor=white)](vite.config.ts)
[![v86 WASM](https://img.shields.io/badge/v86-WebAssembly_x86_VM-f59e0b?style=flat-square)](src/core/vm/vmEngine.ts)
[![Courses](https://img.shields.io/badge/Courses-62_Scenarios_%2F_116_Steps-10b981?style=flat-square)](#课程模块总览)

**[在线体验（GitHub Pages）](https://pingshazikdjnd.github.io/linuxlab/)** · **[快速开始](#快速开始)** · **[界面预览](#界面预览)** · **[课程模块总览](#课程模块总览)** · **[v2 镜像升级路线](docs/VM_UPGRADE_PLAN.md)**

</div>

---

**LinuxLab** 是一款基于 **TypeScript (strict) + Vite 8 + xterm.js 6 + v86 (WebAssembly x86 VM) + marked 18 + fzstd** 构建的零框架纯前端 Linux 学习与实操平台。无需安装虚拟机软件、无需云端服务器、无需任何外网 CDN——打开浏览器即可在约 **1 秒**内从内存快照恢复一台真实运行的 Linux 虚拟机，边读深入原理解析、边敲真实命令、边一键自动验收。

---

## 界面预览

### 课程大厅 · 6 大模块 62 关进度总览
深色 IDE 视觉风格，支持按难度/模式筛选、实时关键词检索与上次续学定位。

![LinuxLab 课程大厅](docs/screenshots/home.png)

### 实战工作台 · 深入教程 + 真机终端 + 一键自动验收
左栏提供结构化机制图解、可执行命令卡与折叠微思考题，右栏直连浏览器真机 Linux 终端，点击「验证本步」实时探测虚拟机真实状态。

![LinuxLab 实战工作台](docs/screenshots/workspace.png)

### 自由沙盒 · 一键预置实验环境与 `Ctrl+K` 速查
内置日志分析、文件权限归档、文本数据集三套沙盒环境，随时开练 `awk`/`grep`/`sed`/`find`/`tar` 等组合命令。

![LinuxLab 自由沙盒](docs/screenshots/sandbox.png)

---

## 核心特性

### 1. 极速浏览器真机虚拟化与高可靠串口机制
- **单次快照解码，秒级启动与重置**：流式拉取并单次解压 `vm.state-v1.bin.zst`（8.88 MB），同时供给首次 `initial_state` 恢复（含实验环境初始化约 1–1.5 s）与切关 `restore_state` 重置（约 0.5–1.2 s）；具备 30 s 超时控制，快照缺失或损坏时自动降级为 ISO 冷启动。
- **闲置自动挂起与无感恢复**：切离实战/沙盒视图或隐藏终端 1.5 s 后自动 `pause()` 释放浏览器 CPU，切回终端或执行命令时自动 `resume()`；全链路串行队列与并发令牌彻底消除状态竞态。
- **完整 UTF-8 与防撕裂静默探针**：输入采用 `TextEncoder` + `serial_send_bytes`，输出采用流式 `TextDecoder` 批量刷入 xterm；长 `setup` 脚本按 48 字节分片步调写入，探针期间自动启用键盘门控与 `\x15`/`\x03` 清理，解决中文乱码、`vi`/`top`/`less` 错行与串口回显干扰。
- **可插拔 VM 配置底座**：[src/config/vmProfiles.ts](src/config/vmProfiles.ts) 抽象镜像与快照配置，支持 `/?fresh=1` 冷启动救援及向现代 GNU/Git 镜像平滑切换。

### 2. 「学-练-验-查」全链路打磨的 62 关深度教程
- **系统深入、去八股的原创打磨文案**：覆盖 6 大模块 **62 关 / 116 步**，每步围绕真实运维痛点、内核/POSIX 机制与一线高危反模式展开，内置 **107 处「核心直觉」高亮卡片**、**72 道可折叠「现场微思考」互动题**、**90 张 ASCII 机制链路/排错决策树图解**，并对 BusyBox 与 GNU/Linux 生产写法逐一给出对照。
- **静默初始化 + 真实状态自动验收**：**34 关**支持浏览器真机实操（**66 步**接入自动验收），通过 [vmBridge.ts](src/core/vm/vmBridge.ts) 自动布设关卡样本，点击「验证本步」实时校验真实 VM 文件系统、权限位、链接、扩展属性与命令历史。
- **双模式工作台与专注阅读**：实操课提供可拖拽分栏、终端字号缩放、一键重置环境与「手敲练习 / 允许一键执行」开关；**28 关**深度阅读课默认进入居中专注模式（不空耗启动 VM，随时可一键呼出终端实验）。
- **自由沙盒 + `Ctrl+K` 速查手册 + 进度持久化**：随时一键生成日志/权限/CSV 沙盒数据集，全局 `Ctrl+K` 呼出可搜索的 Linux 命令与 BusyBox 差异速查抽屉；学习进度、模块完成度与终端偏好经强校验持久化在本地 `localStorage`。

### 3. 严格工程质量与自动化门禁
- 零第三方前端框架、严格 TypeScript 编译（0 错误）、**8 个 Vitest 单元测试套件（45 条回归用例）**，覆盖 VM 状态机并发、串口探针、Markdown 围栏渲染、路由、存储校验与验收器。
- 内置 [validate-courses.mjs](scripts/validate-courses.mjs) 自动化课程巡检器，校验全量 62 关索引一致性、相对路径安全、排版规范与 BusyBox 1.21.1 兼容性（**0 错误、0 警告**）。

---

## 快速开始

### 环境要求
- **Node.js** `>= 22.15.0`
- **pnpm**（推荐 v10+）

### 克隆并本地启动

```bash
git clone https://github.com/pingshazikdjnd/linuxlab.git
cd linuxlab
pnpm install
pnpm run dev
```

打开浏览器访问 `http://localhost:5173/` 即可开始学习。

- **Windows 一键启动**：直接双击根目录的 [启动学习平台.bat](启动学习平台.bat)，脚本会自动检查 Node.js / pnpm、安装依赖、核查并补齐 `public/v86/` 资源后自动打开浏览器。
- **开箱即用离线资源**：本仓库已内置精简运行时镜像与内存快照（`public/v86/` 合计约 16.8 MB），Clone 后无需额外下载大体积镜像即可完全离线运行。

> **注意**：请始终通过 `pnpm run dev`、`pnpm run preview` 或任意静态 HTTP 服务器访问，不要直接用 `file://` 协议打开 `index.html`。项目已配置 `base: './'` 与 `import.meta.env.BASE_URL`，支持部署在根路径或任意子路径下。

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm run dev` | 启动 Vite 本地开发服务器 |
| `pnpm run build` | 执行严格 TypeScript 类型检查并构建生产包到 `dist/` |
| `pnpm run preview` | 本地预览 `dist/` 生产构建产物 |
| `pnpm run typecheck` | 运行 `tsc --noEmit` 严格类型检查 |
| `pnpm run test` | 运行 Vitest 单元测试（8 套件 / 45 条用例） |
| `pnpm run validate:courses` | 运行全量 62 关课程结构、排版与 BusyBox 兼容性巡检 |
| `pnpm run prepare:v86` | 从本地 `v86` 包复制运行时文件并原子下载 BIOS |
| `pnpm run gen:snapshot` | 通过 Puppeteer 重新生成 zstd 压缩的虚拟机内存快照 |

---

## 课程模块总览

| 模块 | 难度 | 关卡数 | 实操 / 适配 / 阅读 | 覆盖重点 |
| --- | --- | ---: | --- | --- |
| Linux 核心基础实战 | 入门 | 18 | 11 / 5 / 2 | 目录导航、文件操作、权限与特殊位、find/grep、软硬链接、tar/gzip、su/sudo、vi、文本处理、Shell 配置 |
| Linux 文件、文本与用户综合专题 | 入门 | 4 | 3 / 1 / 0 | 大日志查看与 sed/grep、项目目录治理、重定向速通、多用户体系与 `/etc/passwd` 解剖 |
| Linux 进阶：进程、文本引擎与系统治理 | 进阶 | 17 | 5 / 3 / 9 | 进程与信号、AWK 聚合、网络接口与端口、systemd/journalctl、防火墙、cron、SSH/rsync/tmux、xargs/chattr |
| Linux 故障排查与运维诊断实战 | 实战 | 10 | 1 / 5 / 4 | CPU/内存 OOM、磁盘/Inode、lsof 幽灵句柄、dmesg、strace、ping/tcpdump/nc、登录审计、`/proc` 硬件拓扑 |
| Git 版本控制深度指南 | 入门 | 8 | 0 / 0 / 8 | 三棵树、对象哈希链、轻量分支、合并与 rebase、远程协作、log/bisect、reset/revert/reflog 抢救 |
| Kubernetes 与容器网络拓展阅读 | 进阶 | 5 | 0 / 0 / 5 | 单节点集群架构、Dashboard 与 RBAC、PV/PVC/StorageClass、Nginx/Apache 监听、NodePort/Port-Forward/Ingress |

---

## 虚拟机快照、救援与演进路线

| 启动参数 | 行为 | 耗时 |
| --- | --- | --- |
| 默认 `/` | 从 `public/v86/vm.state-v1.bin.zst` 恢复已登录的 Linux 状态 | 约 1–1.5 s（含实验环境初始化） |
| `/?fresh=1` | 跳过快照，从 `public/v86/linux.iso` 完整冷启动并自动以 `root` 登录（注意加在 `#` 之前） | 约 5–10 s |

当更换 `linux.iso`、修改 `memoryMB` 或升级 `v86` 版本时，重新生成快照并同步递增 [src/config/vmProfiles.ts](src/config/vmProfiles.ts) 中的版本号：

```bash
pnpm run gen:snapshot
```

若快照文件缺失或损坏，引擎会自动降级为冷启动，也可手动访问 `/?fresh=1` 进行救援。

### v2 现代镜像升级路线图
当前默认镜像为追求极致首屏速度与极小体积采用 **Buildroot + BusyBox 1.21.1**（32 MB 内存）。面向完整 GNU 工具链、`git`、`ss`/`strace`/`tcpdump` 与更多真机实操关卡的下一代方案已归档于 **[docs/VM_UPGRADE_PLAN.md](docs/VM_UPGRADE_PLAN.md)**（基于 Alpine 3.21 + 只读分片按需加载设计）。

---

## 部署指南

本项目编译产物 `dist/` 为 100% 纯静态文件，可零配置托管至任意静态平台：

- **GitHub Pages（已内置自动工作流）**：仓库自带 [.github/workflows/pages.yml](.github/workflows/pages.yml)，每次推送 `main` 会自动执行类型检查、单元测试、课程巡检并构建部署。Fork 本项目后只需在 `Settings → Pages → Build and deployment → Source` 选择 **GitHub Actions** 即可自动上线。
- **Cloudflare Pages / Vercel / Netlify**：构建命令填写 `pnpm run build`，输出目录填写 `dist`。
- **Nginx 自托管参考**：

```nginx
# 版本化快照、WASM 与镜像文件可长期强缓存（.zst 已压缩，避免重复 gzip）
location ~* /v86/.*\.(zst|wasm|bin|iso|img)$ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    gzip off;
}

location ~* \.(js|css|svg|json|md)$ {
    gzip on;
    gzip_types text/css application/javascript application/json text/markdown;
}
```

---

## 目录结构

```text
.github/workflows/
└── pages.yml                      # GitHub Pages 自动验收、构建与部署工作流

docs/
├── PLAN.md                        # v2.0 架构重构与历史迭代记录
├── VM_UPGRADE_PLAN.md             # v2 现代虚拟机镜像升级技术方案
└── screenshots/                   # README 界面实拍截图

src/
├── main.ts                        # 应用入口、路由编排与闲置挂起调度
├── config/
│   ├── vmProfiles.ts              # 可插拔 VM 镜像与快照配置
│   └── cheatSheet.ts              # 内置 Linux 命令与 BusyBox 差异速查库
├── core/
│   ├── router.ts                  # Hash 路由器 (#home / #course / #scenario / #sandbox)
│   ├── storage.ts                 # 学习进度与用户偏好强校验持久化
│   ├── vm/
│   │   ├── types.ts               # v86 类型定义
│   │   ├── vmEngine.ts            # v86 状态机（单次快照解码、挂起/恢复、串行队列、冷启动降级）
│   │   └── vmBridge.ts            # 串口静默探针（setup 初始化、stty 同步、verify 验收）
│   ├── terminal/
│   │   └── terminalController.ts  # xterm.js 封装（流式 UTF-8、背压裁剪、跨视图无缝挂载）
│   └── course/
│       ├── types.ts               # 课程与校验规则模型
│       ├── repository.ts          # 课程与步骤缓存仓储（含路径安全与 HTML 回退拦截）
│       ├── markdownRenderer.ts    # marked 安全渲染、围栏状态机、Callout 与 {{exec}} 命令卡
│       └── verifier.ts            # 步骤实操验收调度器
├── ui/
│   ├── navbar.ts                  # 全局顶栏
│   ├── components/                # 速查抽屉、Toast 提示
│   └── views/                     # 大厅、课程详情、实战工作台、自由沙盒
├── utils/html.ts                  # HTML 安全转义与 data 属性编解码
└── styles/app.css                 # 深色 IDE 视觉设计系统

public/
├── favicon.svg                    # 站点图标
├── courses/                       # 62 关课程索引、步骤 Markdown 与验收定义
└── v86/                           # libv86.js / v86.wasm / BIOS / linux.iso / vm.state-v1.bin.zst

scripts/
├── prepare-v86.mjs                # 准备 v86 运行时文件与 BIOS
├── gen-snapshot.mjs               # 生成 zstd 压缩内存快照
└── validate-courses.mjs           # 课程结构、排版与 BusyBox 兼容性自动校验

tests/                             # 8 个 Vitest 单元测试套件（45 条回归用例）
```

---

## 面向开发者与 AI 代理的协作规范

- 任何代码改动、课程新增或 AI 辅助开发，请先阅读并严格遵守根目录的 **[AGENTS.md](AGENTS.md)**。
- 提交代码前必须通过全部四道门禁：`pnpm run typecheck`、`pnpm run test`、`pnpm run validate:courses` 与 `pnpm run build`。

---

## 致谢与开源协议

- 感谢 [v86](https://github.com/copy/v86)、[xterm.js](https://xtermjs.org/)、[marked](https://marked.js.org/)、[fzstd](https://github.com/101arrowz/fzstd)、[Buildroot](https://buildroot.org/) / [BusyBox](https://busybox.net/) 与 [Vite](https://vite.dev/) / [Vitest](https://vitest.dev/) 等优秀开源项目为浏览器端纯离线 Linux 实战提供底座支持。
- 本项目基于 [MIT License](LICENSE) 开源。
