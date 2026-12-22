<p align="center">
  <img src="src-tauri/icons/icon.png" width="120" height="120" alt="YBox 图标" />
</p>

<h1 align="center">YBox</h1>

<p align="center">一个本地优先、面向数据库与接口调试的桌面开发工作台</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.1-b45309?style=flat-square" alt="version 1.0.1" />
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-2563eb?style=flat-square" alt="platform Windows 10/11" />
  <img src="https://img.shields.io/badge/Tauri-2-f97316?style=flat-square" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/UI-React%2019%20%2B%20TS-16a34a?style=flat-square" alt="UI React 19 + TypeScript" />
  <img src="https://img.shields.io/badge/backend-Rust%201.94-7c3aed?style=flat-square" alt="backend Rust 1.94" />
  <img src="https://img.shields.io/badge/data-local%20only-0d9488?style=flat-square" alt="data local only" />
  <a href="https://github.com/yanjunxian666-cell/YBox/actions/workflows/ci.yml"><img src="https://github.com/yanjunxian666-cell/YBox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-9a3412?style=flat-square" alt="license MIT" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

## 目录

[简介](#简介) · [功能概览](#功能概览) · [项目结构](#项目结构) · [环境要求](#windows-环境要求) · [快速开始](#快速开始) · [常用开发命令](#常用开发命令) · [AI 对话与 Agent](#ai-对话与-agent) · [数据与安全](#数据与安全) · [当前限制](#当前限制) · [路线图](#路线图) · [贡献](#贡献) · [许可证](#许可证)

## 简介

YBox 是一款基于 Tauri 2、React 和 Rust 的桌面开发工作台。首页与「数据库」模块共用左侧连接栏：首页工作台展示连接与活动统计、全部连接卡片、快速新建引擎入口以及最近访问的表与 SQL，SQL 和 Redis 以标签页工作区打开；另有服务器运维、Docker 容器管理（WSL 虚拟 Docker 环境）、API 测试、本机软件检测、实用工具和 AI 对话。界面支持简体中文与 English 即时切换。当前版本为 **1.0.1**。

数据库、HTTP 和 AI 请求由桌面应用发往各自配置的目标。数据库密码、SSH 密码和 AI 密钥由系统凭据管理器保存。

## 功能概览

| 模块 | 已实现能力 |
| --- | --- |
| 连接管理 | 两步类型选择向导、URI 导入、MySQL/MariaDB/PostgreSQL/SQLite/SQL Server/Oracle/MongoDB/Redis、SSH 本地转发、连接分组、测试连接、只读开关、系统凭据存储；SSH、SSH 隧道、RDP、Telnet 和串口从向导进入运维编辑器 |
| 数据库导航 | 连接后枚举数据库并自动选择可访问库，支持数据库树与模式切换、版本、对象数量、最近访问和 SQL 活动；MySQL/MariaDB/PostgreSQL/SQL Server 支持新建数据库；MongoDB 以集合和文档浏览 |
| 结构浏览 | 字段、主键、索引、外键、DDL，可视化建表、新增字段、创建索引、删除对象 |
| 数据浏览 | 分页、全字段搜索、条件筛选、排序、隐藏列、列宽调整、单元格详情 |
| 数据编辑 | 单击行内编辑、批量提交/回滚、新增记录、整行编辑、按主键批量删除、危险操作确认 |
| ER 关系图 | 自动布局、拖拽、缩放、搜索、字段显隐、关系高亮、布局保存、PNG/SVG 导出 |
| SQL 工作区 | 上下分栏 Monaco、数据库选择器、F5/Ctrl+Enter、EXPLAIN、可拖动分隔条、历史抽屉、补全、格式化、结果导出 |
| 数据导出 | 当前筛选结果的 CSV/JSON 导出，SQL 结果集 CSV/JSON 导出 |
| 本地工作区 | 浅色/深色/跟随系统主题、可配置强调色、简体中文/English 界面语言、按标签页恢复连接/数据库/模式上下文、最近访问、SQL 历史和 ER 布局持久化 |
| 运维 | 内置终端与服务器编辑器、SSH 和 SFTP、Docker 容器及日志、SFTP 文件部署、网页监控、证书查询、SSH 本地转发 |
| API 测试 | 请求编辑、多种授权方式、cURL 导入、JSON 语法高亮响应、Set-Cookies 与性能视图、抓包调试、Cookie Jar、多环境变量、应用内请求记录、本地测试用例、断言、变量提取、数据驱动与压测 |
| Docker 容器管理 | 基于 WSL Ubuntu 的虚拟 Docker 环境（只需安装 WSL2 Ubuntu，无需 Docker Desktop）：默认自动检测 Ubuntu 发行版并在其中准备 Docker Engine（首次连接通过 apt 安装 docker.io，配置并启动 dockerd，仅监听 WSL 回环地址）；连接设置支持 WSL 虚拟环境（默认）/ 自动（WSL 或 Docker Desktop）/ 自定义端点，可查看环境状态并初始化/启动、重启、停止引擎（停止后不会自动重启）；页面头部实时连接状态、概览（引擎信息、容器/镜像/网络/卷统计，磁盘占用单独异步统计）、项目环境（按 Docker Compose 标签自动识别项目，聚合展示项目容器/镜像/数据卷/网络，支持项目级启动/停止/重启与项目日志，可在项目目录直接执行 Compose 启停与查看输出，未分组容器单独展示）、容器列表（最近 200 个，10 秒兜底刷新并监听 Docker Events 即时刷新，支持多选批量启停与从本机镜像新建容器并配置端口/环境变量/挂载/资源限制/重启策略）与详情（Compose 项目信息、端口映射、挂载、网络、脱敏环境变量，可查看并编辑 CPU/内存/内存交换/PID 资源限制）、启动/停止/暂停/恢复/重启/重命名/删除（删除前确认）、实时日志流（后端长轮询等待新日志，支持搜索、仅显示匹配、暂停/继续、自动滚动、复制、导出、重新读取）、资源统计（CPU、内存、网络、块 I/O、进程）、容器终端（WSL 内 docker exec，xterm 按需懒加载）、镜像（列表、可取消的拉取进度、WSL 内可取消且实时输出的构建、分层构建历史、标签管理、删除、清理悬空镜像）、网络（查看、新建驱动/子网/内部网络、删除）、数据卷（查看、详情、新建、删除）、实时事件流（按类型筛选与搜索），连接缓存按 TTL 自动复核；AI Agent 可通过受控工具查询与操作 Docker 资源 |
| 工具箱 | 二维码生成（PNG/SVG）、网络测速（Windows 支持 代理出口识别、持续 Ping、路由追踪、多 DNS 对比和网络质量分级；支持多地区下载优选、自定义 HTTPS 节点、IPv4/IPv6、三轮中位数、负载延迟和签约带宽对比；腾讯云 + LibreSpeed 或 Cloudflare，仪表盘、实时双曲线、阶段进度与失败阶段重试、当前出口识别与本地测速历史趋势/导出；支持从本机检测目标域名/IP/URL（保留路径与查询参数，仅接受 http/https）的 DNS 记录（A/AAAA/CNAME/MX/TXT、TTL、CNAME 链、自定义 DNS 服务器）、ICMP Ping（抖动与实际 IP）、TCP 80/443 与多自定义公网端口（最多 8 个，非 80/443 端口同时用于 HTTP/HTTPS 与 TLS 探测）、HTTP/HTTPS 详情（状态、HTTP 版本、页面标题、响应头、分阶段耗时、多次采样、重定向与 TLS 证书协议/加密套件/SAN 匹配/证书链）、双栈 IPv4/IPv6 对比，可配置超时/HTTP 方法/IP 协议、Host 头/SNI、采样次数与检测项开关并取消检测，检测中显示阶段进度，给出诊断建议与上次检测对比，检测历史与趋势可查看/重测/导出 JSON 或 Markdown，所有探测直连目标不经过系统代理）、清除端口占用（实时筛选监听端口与结束进程）、地址生成器（美国/中国/日本/英国/加拿大/澳大利亚/德国/法国/意大利/西班牙/韩国/新加坡/巴西格式，本机随机生成） |
| AI 与桌面设置 | OpenAI 兼容对话、实时语音输入（麦克风按停顿自动分段转写并实时写入输入框，支持 DeepSeek / OpenAI / 通义千问 / 自定义服务）、Agent 应用操控（页面导航、连接管理、工作区标签、偏好设置、SQL/Redis、HTTP、Docker、运维与工具箱）与本机诊断、AI SQL 二次确认、SQL 编辑器与格式化偏好、可选配色、顶部或侧边导航、系统托盘和 Windows 登录启动 |

> **验证范围：** 仓库附带 SQLite 示例库，可用于验证主要流程。MySQL 8.0.45 已在开发环境完成连接、数据库枚举、对象树、表结构和只读 SQL 冒烟测试；写入操作、不同 MySQL 版本与 SSL 组合仍需在目标环境验证。PostgreSQL 代码路径已经实现，但尚未连接真实服务器回归。MariaDB 复用 MySQL 协议；SQL Server、Oracle 和 MongoDB 已实现连接、对象浏览、数据浏览、基础写入和 SSH 本地转发，但尚未连接真实服务器做回归，其中 Oracle 需要服务名，MongoDB 以集合和文档方式浏览。Docker 容器管理已在 Windows + WSL2 Ubuntu 22.04 实机完成：YBox 自动在 Ubuntu 中安装并启动 Docker Engine 29.1.3（API 1.52），验证了环境停止/启动/重启、WSL 内镜像构建与拉取、容器日志、交互式终端输入、Docker Events 自动刷新以及 Compose 标签项目识别；Docker Desktop 命名管道作为自动/自定义模式回退保留，macOS/Linux Unix Socket 未在目标环境完成实机回归。

界面文字提供简体中文与 English 两种模式，可在 **设置 → 常规与托盘 → 界面语言** 中即时切换。数据库连接向导已开放全部类型；独立 SSH、SFTP 和本地转发也可在「运维」中管理。面板的本机工具要求见 [用户指南](docs/USER_GUIDE.md)。

## 项目结构

```text
YBox/
├── README.md                                # 中文说明
├── README.en.md                             # English README
├── package.json                             # Tauri CLI 与仓库级启动、构建、测试命令
├── package-lock.json                        # 根目录 npm 依赖锁定文件
├── LICENSE                                  # MIT 许可证
├── CONTRIBUTING.md                          # 贡献指南
├── SECURITY.md                              # 安全策略与漏洞报告方式
├── CHANGELOG.md                             # 版本变更记录
├── .github/                                 # CI 工作流、Issue/PR 模板与依赖更新配置
├── src-tauri/                               # Rust 后端与桌面应用配置
│   ├── Cargo.toml                           # Rust 依赖、编译配置与应用版本
│   ├── Cargo.lock                           # Rust 依赖锁定文件
│   ├── build.rs                             # Tauri 构建脚本入口
│   ├── tauri.conf.json                      # 窗口尺寸、前端入口与安装包配置
│   ├── capabilities/
│   │   └── default.json                     # 主窗口的 Tauri 权限
│   ├── icons/                               # 桌面和安装包使用的图标
│   └── src/
│       ├── main.rs                          # 桌面程序入口，调用 lib.rs 中的 run()
│       ├── lib.rs                           # 初始化本地存储、会话和插件，并注册 IPC 命令
│       ├── core/                            # 核心基础模块：error, models, security, storage, desktop
│       ├── db/                              # 数据库模块：mod, commands, mysql, mysql_rows, postgres, postgres_rows, sqlite, sqlserver, oracle, mongo, tunnel, query, ddl, export
│       ├── redis_store/                     # Redis 会话、凭据与命令（mod.rs, tests.rs）
│       ├── operations/                      # SSH、SFTP、站点状态、证书、嵌入式终端、代理与串口（scripts/serial.ps1）
│       ├── docker/                          # WSL 虚拟 Docker 环境管理、Engine API 客户端、容器/镜像/网络/卷/日志/统计与连接设置
│       ├── network/                         # 网络诊断与测速：check, live, speed_test, speed_route, ip_info, port_tools, scripts/*.ps1
│       ├── testing/                         # API 测试、目标压测与测试数据持久化：http_tools, local_benchmark, storage
│       └── assistant/                       # AI 服务配置、密钥存储、连接测试、对话与语音转写请求及 Agent 系统提示
├── ybox-ui/                                 # React、TypeScript 和 Vite 前端
│   ├── package.json                         # 前端依赖及开发、构建、测试命令
│   ├── package-lock.json                    # 前端 npm 依赖锁定文件
│   ├── index.html                           # Vite 页面入口
│   ├── vite.config.ts                       # 前端开发服务和构建配置
│   ├── vitest.config.ts                     # 前端测试配置
│   ├── tsconfig.json                        # TypeScript 项目配置入口
│   ├── tsconfig.app.json                    # 前端应用的 TypeScript 配置
│   ├── tsconfig.node.json                   # Vite 等 Node.js 工具的 TypeScript 配置
│   └── src/
│       ├── main.tsx                         # 挂载 React，初始化查询缓存、通知和全局样式
│       ├── App.tsx                          # 挂载 AppShell 工作区外壳
│       ├── assets/                          # 前端静态素材
│       ├── pages/
│       │   ├── HomePage.tsx                 # 数据库工作台首页：连接统计、连接卡片、快速新建与最近活动
│       │   ├── OverviewPage.tsx             # 数据库概览
│       │   ├── DataBrowserPage.tsx          # 表数据浏览页面
│       │   ├── SqlWorkspacePage.tsx         # SQL 工作区页面
│       │   ├── RedisPage.tsx                # Redis 标签页工作区（命令、键值与结果）
│       │   ├── OperationsPage.tsx           # 运维入口与操作区
│       │   ├── TestingPage.tsx              # API 请求、记录、用例和本地基准入口
│       │   ├── DockerPage.tsx               # Docker 容器管理：概览、项目、容器、镜像、网络、卷与日志
│       │   ├── ToolboxPage.tsx              # 工具箱：二维码、网络测速、清除端口与地址生成器标签页
│       │   └── SettingsPage.tsx             # 外观、查询偏好、AI 和桌面设置
│       ├── components/                      # 共享与外壳组件（通过 @/components/* 引用）
│       │   ├── layout/                      # 应用导航、侧栏、数据库树、标签页和属性面板
│       │   │   ├── AppShell.tsx             # 模块切换、工作区恢复与面板布局
│       │   │   ├── Sidebar.tsx              # 统一连接侧栏（SQL 数据库树与 Redis DB/键树）
│       │   │   ├── DatabaseTree.tsx         # 数据库独立连接、对象分组与右键菜单
│       │   │   └── WorkspaceResizeHandle.tsx # 拖动、键盘调宽与双击复位
│       │   ├── common/                      # 通用结果表和错误边界
│       │   └── ui/                          # 按钮、输入框、对话框等基础组件
│       ├── features/                        # 业务特性模块（通过 @/features/* 引用）
│       │   ├── connections/                 # 连接向导、连接图标、连接类型目录和 URI 解析
│       │   ├── redis/                       # Redis 会话封装、连接弹窗、DB/键树与 INFO 解析
│       │   ├── database/                    # 表结构查看、建表对话框与新建数据库对话框
│       │   ├── data-browser/                # 表格、分页、筛选、列管理和记录编辑
│       │   ├── sql-workspace/               # Monaco 编辑器、SQL 执行、历史和结果查看
│       │   ├── er-diagram/                  # 表关系图、图布局与导出
│       │   ├── assistant/                   # AI 对话、语音输入、Agent 执行循环、上下文裁剪和服务配置
│       │   ├── operations/                  # 运维操作面板与 IPC 封装
│       │   ├── testing/                     # API 测试：request/, assertions/, capture/, cases/, benchmark/
│       │   ├── toolbox/                     # 工具箱：speed-test/, network-check/, ports/, address/, qrcode/
│       │   └── docker/                      # Docker 概览、项目环境、容器详情/日志/监控/终端、镜像、网络、卷与连接设置
│       ├── i18n/                            # 简体中文 / English 词典与界面文本翻译
│       ├── services/tauri.ts                # 数据库与工作区 IPC 客户端，统一处理调用错误
│       ├── stores/workspace.ts              # Zustand 标签、活动库、主题与面板宽度状态
│       ├── stores/redis.ts                  # Redis 侧栏与工作区共享的选中键和匹配模式
│       ├── types/domain.ts                  # 与 Rust IPC 请求和结果对应的 TypeScript 类型
│       ├── hooks/useTheme.ts                # 系统主题与应用主题同步
│       ├── lib/utils.ts                     # 格式化、类名合并与 SQL 标识符引用等工具
│       ├── styles/globals.css               # 全局样式、主题色与设计变量
│       └── test/setup.ts                    # Vitest 公共测试环境，组件用例放在对应模块旁
├── examples/
│   └── sample.db                            # SQLite 演示数据库
├── scripts/
│   ├── generate_sample_db.py                # 重建演示数据库
│   └── generate_icons.py                    # 生成桌面图标资源
└── docs/
    ├── ARCHITECTURE.md                      # 架构、模块边界与扩展方式
    └── USER_GUIDE.md                        # 面向使用者的操作说明
```

### 从界面追踪代码

| 要改的功能 | 从哪里开始 |
| --- | --- |
| 调整 AI、资源栏或属性面板的布局 | `AppShell.tsx` 布置面板，`WorkspaceResizeHandle.tsx` 处理输入，`workspace.ts` 保存宽度。 |
| 修改单个库的连接和断开 | `DatabaseTree.tsx` 发起操作，`services/tauri.ts` 调用 IPC，`db/commands.rs` 通过 `db/mod.rs` 管理对应库的连接池。 |
| 排查数据表中的字段或记录 | `DataBrowser.tsx` 构造读取请求，`db/commands.rs` 找到目标库，`db/mod.rs` 执行分页查询。MySQL 的字段值由 `db/mysql_rows.rs` 解码。 |
| 调整 SQL 查询流程 | `SqlWorkspace.tsx` 提交查询并显示结果，`db/commands.rs` 记录执行历史，`db/query.rs` 负责分类、执行和取消。 |
| 修改 API 测试界面和请求 | `TestingPage.tsx` 组织面板，`features/testing/` 管理请求和用例，`testing/http_tools.rs` 在桌面端发出请求。 |
| 调整 AI 对话、语音输入或 Agent 执行 | `AssistantPanel.tsx` 管理对话状态，`VoiceInputButton.tsx` 实时采集麦克风并按停顿分段编码 WAV，`features/assistant/agent.ts` 执行工具循环，`agent-control.ts` 实现应用操控动作，`assistant/mod.rs` 组装系统提示、转发对话与语音转写请求。 |
| 调整设置页分类、搜索或偏好 | `SettingsPage.tsx` 管理分类导航与设置项，`AssistantSettings.tsx` 管理 AI 配置，`workspace.ts` 与 `core/desktop.rs` 保存偏好。 |
| 修改 Docker 容器管理 | `DockerPage.tsx` 组织概览、项目、容器、镜像、网络、卷与日志视图，`features/docker/` 管理交互（`DockerProjects.tsx` 按 Compose 标签自动聚合并展示项目环境），`src-tauri/src/docker/mod.rs` 管理 WSL 虚拟 Docker 环境、映射 Compose 标签并通过 Docker Engine API 执行操作，终端与镜像构建在 WSL 内执行（自动/自定义模式使用本机 Docker CLI）。 |

## Windows 环境要求

- Windows 10 或 Windows 11，64 位。
- [Node.js](https://nodejs.org/) **20.19+** 或 **22.12+**，以及 npm。
- [Rust stable](https://rustup.rs/) **1.94+**，通过 `rustup` 安装。
- Visual Studio Build Tools：勾选 **使用 C++ 的桌面开发**。
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。Windows 11 通常已安装。
- Python 3：仅在重新生成示例数据库或图标时需要；日常运行不需要。

安装并检查工具链：

```powershell
node --version
npm --version
rustc --version
cargo --version
```

## 快速开始

### 1. 安装依赖

在仓库根目录执行：

```powershell
npm install
npm --prefix ybox-ui install
```

根目录安装 Tauri CLI；`ybox-ui` 安装前端依赖。也可以执行 `npm run setup` 一次完成。

### 2. 启动桌面应用

```powershell
npm run tauri dev
```

首次编译 Rust 依赖可能需要数分钟。`tauri dev` 会先通过 `beforeDevCommand` 启动前端 Vite 服务，再编译并打开桌面窗口。

如果只想查看前端界面：

```powershell
npm run dev
```

浏览器预览模式可以查看空状态和布局，但**不能连接数据库**；连接、结构读取和 SQL 执行必须在 Tauri 桌面应用中完成。

### 3. 打开示例数据库

1. 在 YBox 左侧点击 **新建连接**。
2. 在“新建连接”窗口选择 **SQLite**，点击 **下一步**。
3. 连接名称填写 `YBox 示例库`，点击数据库文件旁的 **浏览**，选择仓库中的 `examples/sample.db`。
4. 初次体验建议保持 **只读连接** 关闭；若只需查看，可在“高级选项”中开启只读。
5. 点击 **测试连接**，确认成功后点击 **保存**。应用会保存配置并自动连接。

示例库包含 80 个用户、48 个商品、240 个订单和 600 个订单明细，足以测试分页、筛选、排序、ER 关系和 SQL 查询。金额使用“分”存储，避免浮点误差。

### 4. 连接向导与数据库切换

- 第一步的类型网格支持搜索，可选 MySQL、MariaDB、PostgreSQL、SQL Server、Oracle、SQLite、MongoDB、Redis，以及 SSH、SSH 隧道、RDP、Telnet、串口；选择服务器类型后会进入「运维」的对应编辑器。
- 点击 **通过 URI 导入连接** 可导入 `mysql://`、`mariadb://`、`postgres://`/`postgresql://`、`sqlserver://`/`mssql://`、`oracle://`、`mongodb://`/`mongo://`、`sqlite://`、`redis://` 或 `rediss://`。URI 只在当前表单中解析，不单独保存；其中可能包含密码，不要分享截图或原文。
- MySQL/MariaDB/PostgreSQL/SQL Server 的“默认库”可选；Oracle 填写服务名，MongoDB 填写默认/认证数据库。留空时先连接服务器，再从左侧数据库树选择可访问库；SQLite 使用文件的 `main` 库。数据库连接可在 SSH 页启用本地转发。
- 左侧数据库树和 SQL 工作区顶部均可切换当前活动数据库。切换会为当前连接重新建立连接池，新池连接成功后才替换旧池；失败时保留原选择。SQL 查询执行期间，SQL 工作区会禁止切换。
- 工作区标签记录各自的连接、数据库和模式上下文。当前活动数据库是连接级状态，执行未限定库名的 SQL 前应确认目标，避免共享连接上的跨库标签页产生歧义。

### 5. 构建与测试

```powershell
# 前端类型检查
npm run typecheck

# 前端单元测试（Vitest）
npm run test:ui

# Rust 单元测试
npm test

# 需要真实 MySQL/PostgreSQL/Redis/Docker 或外网的集成测试（默认不编译）
cargo test --manifest-path src-tauri/Cargo.toml --features live-tests

# 一键校验（类型检查 + 前端测试 + Rust 测试）
npm run check

# 构建 Windows NSIS 安装包
npm run build
```

构建产物位于 `src-tauri/target/release/bundle/nsis/`。当前 `tauri.conf.json` 的 Windows 打包目标是 NSIS；macOS 图标资源已提供，但未配置 macOS 签名与发布流程。

GitHub Actions 会在 push 和 Pull Request 时运行 `npm run check`（类型检查、Vitest 前端测试与 Cargo 测试）。需要 WSL Docker、MySQL、Redis 或外网的实机冒烟测试在 `.github/workflows/smoke.yml` 中通过手动触发，使用带 `live-tests` feature 的自托管 Windows runner 执行。

## 常用开发命令

```powershell
npm run setup              # 一键安装根目录与前端依赖
npm run tauri dev          # 桌面开发模式
npm run tauri build        # 仅执行 Tauri 构建流程
npm run dev                # 仅前端 Vite
npm run typecheck          # TypeScript 严格检查
npm run test:ui            # 前端 Vitest 单元测试
npm test                   # Cargo 单元测试
npm run check              # 依次执行 typecheck、test:ui、test
npm run sample:db          # 重新生成示例数据库
npm run icons              # 重新生成 Tauri 图标
```

修改示例库生成规则时，请同步调整 `scripts/generate_sample_db.py`。脚本会重建目标文件，执行前请确认输出路径不是需要保留的数据库。

## AI 对话与 Agent

工作区右侧的 AI 面板支持普通对话和 Agent 两种用法，共用同一套 OpenAI 兼容设置（服务商、Base URL、模型和 API Key，在设置页配置）。

- **普通对话**：只发送对话文本，以及为控制长度而节选的最近若干轮内容。模型无法读取工作区、数据库或本机状态。回复支持流式输出、推理模型的思考过程展示与 Markdown 渲染（标题、列表、引用、表格、代码块、链接复制等），可复制单条回复或重新生成最后一条回复；等待回复期间可点击「停止生成」取消请求，已输出的部分内容会保留并支持重新生成。
- **AI 输入区**：底部输入卡片显示当前连接与数据库上下文，提供 **对话 / Agent · 自动** 模式切换（选择会保存在本机，重新打开应用后继续生效）、**语音** 按钮（点击开始实时录入，说话停顿或每段约 5 秒时自动转写并写入输入框光标位置，停止时补齐最后一段，最长约 120 秒，可取消录音，录音会发送到当前 AI 服务转写）、模型选择器（自动获取服务商模型列表，支持搜索、方向键与 Enter 快速选择、手动输入模型 ID、推理强度选择）和发送按钮；支持 `Enter` 发送、`Shift+Enter` 换行，空状态推荐问题点击后直接发送；可编辑已发送的用户消息并重新生成后续回复，实时录音或转写完成前不会发送消息。
- **Agent 模式**：切换到「Agent · 自动」后提交，模型可以在本次任务内逐步调用工具，操控整个应用：查看当前页面/连接/标签/偏好、切换页面与子视图、列出/连接/断开/删除 SQL 与 Redis 连接、切换数据库或 Redis DB、新建数据库、切换 Schema、打开/激活/关闭工作区标签、打开键详情、更新外观/编辑器/格式化等本地偏好、设置二维码内容与样式、选择测速节点并启动或停止网络测速、发送 HTTP 请求、运行已保存的接口测试用例、查看 SSH 服务器列表/Docker 容器与日志/网页与证书状态/SSH 隧道、打开 SSH 终端或 SFTP 会话、启动或停止本地转发、查看公网 IP、执行 Redis 命令，以及列出当前库表名、查看字段、执行单条 SQL、读取本机只读诊断信息，最后返回总结。
- Agent 最多执行 12 步，SQL 结果每次最多回传 20 行；忽略空白差异后重复的 SQL 会被拦截，连续重复的只读操作也会去重，模型需要改写语句才能继续。连接或切换目标后，后续步骤会自动使用当前活动目标。
- Agent 会携带最近若干轮对话文本用于追问（仅角色与文本，不含思考过程和执行记录）；模型支持推理字段时，当前轮思考过程会实时流式显示在执行记录上方。模型优先通过函数调用返回指令，不支持函数调用的服务会自动退回 JSON 文本；无效指令会作为一步记录回传，由模型在剩余步数内修正。成功的工具结果以结构化数据回传，同一次任务里的只读查询在写入或导航之前不会重复执行。
- 工具报错会作为一步结果回传给模型，由模型自行修正；数据库会话断开或重连、用户拒绝确认时会直接终止任务。
- Agent 执行的 SQL 仍走正常执行链路：只读连接保持只读保护，写入和删除会真实执行，且没有自动回滚。「设置 → 数据库 → AI SQL 二次确认」可分别控制查询、新增、修改、删除在执行前是否弹出确认框（默认写操作开启、查询关闭）；结构变更、含写入的多语句和无法识别的操作始终需要确认。
- 新建数据库、删除连接、非安全方法的 HTTP 请求/测试用例、Redis 写命令、打开 SSH 会话和启动 SSH 隧道会弹出独立的确认框；用户拒绝会停止任务。Agent 不能修改 AI SQL 确认开关、新连接默认只读或任何凭据配置；API HTTP 请求默认允许访问本机和内网（可在请求设置中取消勾选），网页/证书检查默认禁止访问内网地址。
- 「停止后续操作」会取消在途的模型请求和正在执行的 SQL，不再发送后续步骤或回传结果，已完成的修改不会回滚。
- 每轮执行的记录保存在对应回复旁，继续追问或回看历史消息时仍可展开，不再作为对话末尾的临时块。
- AI 服务返回 HTTP 错误时，会附带服务商返回的错误原因（如余额不足、模型不存在或上下文超长，最长 200 字符），便于定位配置或额度问题。

## 数据与安全

- 连接元数据、SQL 历史、最近访问、ER 布局、工作区快照和设置保存在本机应用数据目录的 `ybox.db` 中；Windows 通常位于 `%APPDATA%\com.ybox.desktop\ybox.db`。
- 工作区快照记录每个标签页的连接、数据库和模式。启动时只恢复标签页，不会自动建立连接；双击左侧连接、点击工作台卡片上的连接按钮或标签页上的“连接此数据库”按钮，才会真正建连。断开连接或数据库时对应连接池立即关闭。
- 数据库密码和 SSH 密码通过 `com.ybox.desktop` 服务下的 Windows Credential Manager / macOS Keychain / Linux Secret Service 保存，不写入普通连接表，也不通过连接列表接口返回前端。
- URI 导入不会把原始 URI 写入连接配置；解析出的密码在保存后进入系统凭据管理器。启用 SSH 隧道后，SSH 密码同样保存在系统凭据管理器中。
- **只读连接是后端保护，不只是界面开关。** SQLite 会以只读方式打开；MySQL/PostgreSQL 仍建议使用数据库账号的最小权限作为第二道防线。
- 修改性 SQL 和删除操作默认需要确认（可在「设置 → 数据库 → AI SQL 二次确认」按类型调整；结构变更、含写入的多语句和无法识别的操作始终确认），但 YBox 不是沙箱。确认之后语句会真实执行，删除通常无法撤销。
- AI API Key 通过 `com.ybox.assistant` 服务保存在系统凭据管理器，不写入 `ybox.db`，也不会随对话记录下发。
- AI 文本请求只在你主动发送时发生：普通对话发送对话文本和节选的最近上下文；Agent 模式还会发送最近对话文本与工具返回结果，包括当前页面/连接/标签/偏好摘要（不含密码与 API Key）、表名、字段、SQL 语句、SQL 结果（每次最多 20 行）、HTTP/运维/工具箱查询结果和本机只读诊断结果。开始语音输入后，录制的分段 WAV 音频会发送给当前 AI 服务商实时转写为文字。所选服务商会看到这些内容。
- SQL 历史、浏览器 `localStorage` 中的 SQL 草稿和导出文件可能包含业务数据。不要在共享电脑上留下敏感数据，也不要把密码或令牌写入 SQL 注释。
- 本地 `ybox.db` 和 WebView 存储没有额外的应用层静态加密，依赖操作系统账户、磁盘加密和文件权限保护。

更多操作细节见 [用户指南](docs/USER_GUIDE.md)，模块边界与扩展方式见 [架构说明](docs/ARCHITECTURE.md)。

## 当前限制

- Redis 支持单机连接、侧栏 DB/键浏览、六类数据浏览与编辑、过期时间管理和受限命令行（INFO 用于版本与键数统计，RENAME/FLUSHDB 仅可写连接可用且需确认）。暂不支持 Cluster、Sentinel 或二进制值。
- MariaDB 使用 MySQL 协议。SQL Server、Oracle 和 MongoDB 已实现连接、对象浏览、数据查看和基础写入；这些驱动尚未连接真实服务器做回归。Oracle 不支持通过 SQL 新建数据库，MongoDB 以集合和文档方式浏览。
- 数据库连接可以保存 SSH 本地转发。独立 SSH、SSH 隧道、RDP、Telnet 和串口从连接向导进入「运维」。
- MySQL 仅完成只读冒烟测试，写操作和更广泛的版本/SSL 组合仍需回归；PostgreSQL 尚需连接真实服务器验证。
- SQL 普通多语句按顺序逐条执行，**没有自动事务包裹**；中途失败时前面的语句可能已经提交。显式事务需在同一次执行中包含完整的 `BEGIN`/`COMMIT`/`ROLLBACK`，未闭合、嵌套或未匹配的事务控制语句会被后端拒绝。“停止”和超时都会停止客户端等待、取消后续语句的发送，但不能保证服务器端当前语句已经停止或没有副作用。
- SQL 工作区一次编辑一条 SQL 草稿；“新建查询”打开新的工作区标签。AI 面板不读取编辑器内容或选区，需要手动把 SQL 粘贴进对话。
- Agent 可切换连接与数据库并操控应用模块，但每次 SQL 仍针对当前活动目标执行；不能读写凭据、执行任意系统命令或修改安全确认开关，本机诊断只提供固定只读项且仅 Windows 可用。AI 对话与执行记录只保留在当前会话内存中，关闭应用或新建对话后清空。
- EXPLAIN 以原始结果表展示，不是图形化执行计划；只接受单条只读语句。
- SQL 结果页当前最多展示 1,000 行；数据表导出最多 100,000 行，超出时应先筛选。
- 数据表的更新和批量删除依赖完整主键；没有主键的表不能通过行编辑器安全更新或删除。
- 数据浏览的初始每页记录数和 SQL 执行超时已接入设置偏好；当前已打开页面中的手动每页条数选择仍优先生效，SQL 结果表仍按每页 100 行展示。
- ER 图主要依据真实外键生成；没有外键的业务关联不会自动推断。
- 建表对话框暂不支持外键、联合索引和复合主键的可视化定义；这些结构可通过 SQL 或后续增强能力处理。
- Docker 模块默认在 Windows 的 WSL2 Ubuntu 发行版（自动选择名称以 Ubuntu 开头或连接设置中指定，推荐启用 systemd）中运行真实 Docker Engine：首次连接会通过 apt 安装 docker.io（需要网络），配置 dockerd 监听 Unix Socket 与 WSL 回环 `127.0.0.1:23750`；未启用 systemd 时回退为后台直接启动 dockerd。停止引擎会停止其中所有容器，手动停止后不会自动重启，需在连接设置中重新初始化/启动。支持自动识别 Docker Compose 项目环境并按项目展示与管理其容器（依赖 Compose 写入的容器/数据卷/网络标签），并可在项目工作目录执行 `docker compose up/down/logs`；暂不支持在应用内创建或编辑 Compose 文件，暂不支持 Swarm、Kubernetes、镜像推送、私有仓库登录界面或多发行版并行管理；自动/自定义模式可回退到本机 Docker Desktop 命名管道或 Unix Socket，TCP 远程引擎当前直接拒绝。
- 尚未包含迁移管理、备份调度、扩展插件体系或云端同步。

## 路线图

1. 使用真实 MySQL 8+ 和 PostgreSQL 15+ 建立自动化兼容性测试矩阵。
2. 完善 SQL 执行事务边界、服务端取消能力和结果流式加载。
3. 增强建表设计器的外键、联合索引和复合主键支持。
4. 在真实 SQL Server、Oracle 和 MongoDB 实例上完成回归，并增加结构对比、数据库迁移、备份恢复和导入向导。
5. 扩展 ER 图布局算法与大规模对象渲染性能。
6. 完善 macOS/Linux 打包、自动更新和崩溃诊断。

## 贡献

欢迎提交 Issue 和 Pull Request。开始前请阅读 [贡献指南](CONTRIBUTING.md)，了解分支、提交信息、测试命令与 Pull Request 约定；安全问题请按 [安全策略](SECURITY.md) 私密报告，不要公开披露漏洞细节。完整的版本变更见 [更新日志](CHANGELOG.md)。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
