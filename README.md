# LinuxLab · 本地极速 Linux 命令行实战工作台

基于 **TypeScript + Vite 8 + xterm.js 6 + v86 (WebAssembly x86 VM) + marked + fzstd** 的纯前端交互式 Linux 学习与实战工具：零后端、纯离线、打开浏览器即可在不到 1 秒内恢复一台真实 Linux 虚拟机，边读深入教程、边敲命令、边一键自动验收。

## 快速开始

```bash
pnpm install
pnpm run dev
```

打开 `http://localhost:5173/` 即可开始学习。Windows 用户可直接双击根目录的 [启动学习平台.bat](启动学习平台.bat) 一键检查环境、安装依赖并打开浏览器。

> **注意**：请始终通过 `pnpm run dev` / `pnpm run preview` 或静态 HTTP 服务器访问，不要使用 `file://` 直接打开 `index.html`。项目已配置 `base: './'` 与 `import.meta.env.BASE_URL`，支持部署在根路径或任意子路径下。

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm run dev` | 启动本地开发服务器 |
| `pnpm run build` | 执行严格 TypeScript 类型检查并构建生产包到 `dist/` |
| `pnpm run preview` | 预览生产构建产物 |
| `pnpm run typecheck` | 仅运行 `tsc --noEmit` 类型检查 |
| `pnpm run test` | 运行 Vitest 单元测试 |
| `pnpm run validate:courses` | 运行全量 62 关课程索引、文件完整性与 BusyBox 兼容性巡检 |
| `pnpm run prepare:v86` | 从本地 `v86` 包复制运行时文件并准备 BIOS |
| `pnpm run gen:snapshot` | 通过 Puppeteer 重新生成 zstd 压缩的虚拟机内存快照 |

---

## 核心特性

1. **极速真机虚拟化与稳定终端**
   - **单次加载解压快照**：使用 `fetch` 流式进度读取 `vm.state-v1.bin.zst` 并仅解压一次，同时供给首次 `initial_state` 恢复（含初始化约 1.5 秒）与切关 `restore_state` 环境重置（约 0.5–1.2 秒）。
   - **完整 UTF-8 与 TTY 尺寸同步**：输入采用 `TextEncoder` + `serial_send_bytes`，输出采用流式 `TextDecoder` 批量刷入 xterm；初始化与重置时合并同步 `stty rows/cols`（并对长 `setup` 脚本采用 48B 串口分片步调防止 UART 丢字节），解决中文乱码与 `vi`/`top`/`less` 错行。
   - **可插拔镜像配置**：[src/config/vmProfiles.ts](src/config/vmProfiles.ts) 抽象了 VM 配置，支持 `?fresh=1` 冷启动兜底与未来平滑切换完整 GNU/Git 镜像。

2. **「学-练-验-查」完整学习闭环**
   - **6 大模块 62 关 / 116 步全量系统深入教程**：涵盖 Linux 核心基础（18 关）、文件文本与用户综合专题（4 关）、进阶与系统治理（17 关）、故障排查与诊断（10 关）、Git 版本控制（8 关）及 Kubernetes/容器网络拓展阅读（5 关）。其中 34 关支持浏览器真机实操（66 步接入自动验收），28 关采用专注阅读与命令对照模式。
   - **静默初始化 + 自动验收**：通过串口探针 [vmBridge.ts](src/core/vm/vmBridge.ts) 自动初始化关卡实验文件，点击「验证本步」即可实时校验真实 VM 文件系统、权限、链接与命令历史。
   - **双模式工作台**：实操课提供可拖拽分栏、终端字号缩放、一键重置与「手敲练习 / 允许一键执行」开关；阅读课默认进入居中专注阅读布局（不空耗启动终端，随时可一键呼出终端）。
   - **自由沙盒 & `Ctrl+K` 速查手册**：顶栏直达独立 Linux 沙盒（内置日志/权限/数据集一键生成），内置可搜索的 Linux 命令与 BusyBox/GNU 差异速查抽屉。
   - **进度持久化**：自动记录每一步与每一关完成状态、模块进度条与上次续学位置。

---

## 课程模块总览

| 模块 | 难度 | 关卡数 | 实操 / 适配 / 阅读 | 覆盖重点 |
| --- | --- | ---: | --- | --- |
| Linux 核心基础实战 | 入门 | 18 | 11 / 5 / 2 | 目录导航、文件操作、权限、find/grep、软硬链接、tar/gzip、su/sudo、vi、文本处理、Shell 配置 |
| Linux 文件、文本与用户综合专题 | 入门 | 4 | 3 / 1 / 0 | 大日志查看与 sed/grep、项目目录治理、重定向速通、多用户体系与 `/etc/passwd` 解剖 |
| Linux 进阶：进程、文本引擎与系统治理 | 进阶 | 17 | 5 / 3 / 9 | 进程与信号、AWK 聚合、网络接口与端口、systemd/journalctl、防火墙、cron、SSH/rsync/tmux、xargs/chattr |
| Linux 故障排查与运维诊断实战 | 实战 | 10 | 1 / 5 / 4 | CPU/内存 OOM、磁盘/Inode、lsof 幽灵句柄、dmesg、strace、ping/tcpdump/nc、登录审计、`/proc` 硬件拓扑 |
| Git 版本控制深度指南 | 入门 | 8 | 0 / 0 / 8 | 三棵树、对象哈希链、轻量分支、合并与 rebase、远程协作、log/bisect、reset/revert/reflog 抢救 |
| Kubernetes 与容器网络拓展阅读 | 进阶 | 5 | 0 / 0 / 5 | 单节点集群架构、Dashboard 与 RBAC、PV/PVC/StorageClass、Nginx/Apache 监听、NodePort/Port-Forward/Ingress |

---

## 面向开发者与 AI 代理的协作规范

- 任何代码改动、课程新增或 AI 辅助开发，请先阅读并严格遵守根目录的 [AGENTS.md](AGENTS.md)。
- 历史迭代调研记录保留在 [docs/PLAN.md](docs/PLAN.md) 中供追溯参考（其中阶段 1–3 与 5 已在本 v2.0 架构中全面落地升级）。

---

## 目录结构

```text
src/
├── main.ts                        # 应用入口与路由编排
├── config/
│   ├── vmProfiles.ts              # 可插拔 VM 镜像与快照配置
│   └── cheatSheet.ts              # 内置 Linux 命令与 BusyBox 差异速查库
├── core/
│   ├── router.ts                  # Hash 路由器 (#home / #course / #scenario / #sandbox)
│   ├── storage.ts                 # 学习进度与用户偏好持久化
│   ├── vm/
│   │   ├── types.ts               # v86 类型定义
│   │   ├── vmEngine.ts            # v86 状态机（单次快照解码、串行队列、冷启动降级）
│   │   └── vmBridge.ts            # 串口静默探针（setup 初始化、stty 同步、verify 验收）
│   ├── terminal/
│   │   └── terminalController.ts  # xterm.js 封装（流式 UTF-8、跨视图无缝挂载）
│   └── course/
│       ├── types.ts               # 课程与校验规则模型
│       ├── repository.ts          # 课程与步骤缓存仓储
│       ├── markdownRenderer.ts    # marked 安全渲染、Callout 与 {{exec}} 交互命令卡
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
├── prepare-v86.mjs                # 准备 v86 运行时文件
├── gen-snapshot.mjs               # 生成内存快照
└── validate-courses.mjs           # 课程结构与 BusyBox 兼容性自动校验

tests/                             # Vitest 单元测试
```

---

## 虚拟机快照与救援说明

| 启动参数 | 行为 | 耗时 |
| --- | --- | --- |
| 默认 `/` | 从 `public/v86/vm.state-v1.bin.zst` 恢复已登录的 Linux 状态 | 约 1–1.5 s（含实验环境初始化） |
| `/?fresh=1` | 跳过快照，从 `public/v86/linux.iso` 完整冷启动并自动以 `root` 登录（注意加在 `#` 之前） | 约 5–10 s |

当更换 `linux.iso`、修改 `memoryMB` 或升级 `v86` 版本时，需重新生成快照并递增版本号：

```bash
pnpm run gen:snapshot
```

若快照文件缺失或损坏，引擎会自动降级为冷启动，也可手动访问 `/?fresh=1` 进行救援。

## 静态部署建议

```nginx
# 版本化快照与 WASM 可长期强缓存（.zst 已压缩，避免重复 gzip）
location ~* /v86/.*\.(zst|wasm|bin|iso)$ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    gzip off;
}

location ~* \.(js|css|svg|json|md)$ {
    gzip on;
    gzip_types text/css application/javascript application/json text/markdown;
}
```
