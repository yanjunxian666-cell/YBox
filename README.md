<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="YBox 图标" />
</p>

# YBox

YBox 是一款基于 Tauri 2、React 和 Rust 的桌面开发工作台。首页提供已保存的连接，开发模块集成数据库管理，另有服务器运维、API 测试、本机软件检测、实用工具和 AI 对话。当前版本为 **0.1.0**。

数据库、HTTP 和 AI 请求由桌面应用发往各自配置的目标。数据库密码和 AI 密钥由系统凭据管理器保存。

## 功能概览

| 模块 | 已实现能力 |
| --- | --- |
| 连接管理 | 两步类型选择向导、URI 导入、MySQL/PostgreSQL/SQLite、可选默认库、连接分组、测试连接、只读开关、系统凭据存储 |
| 数据库导航 | 连接后枚举数据库并自动选择可访问库，支持数据库树与模式切换、版本、对象数量、最近访问和 SQL 活动 |
| 结构浏览 | 字段、主键、索引、外键、DDL，可视化建表、新增字段、创建索引、删除对象 |
| 数据浏览 | 分页、全字段搜索、条件筛选、排序、隐藏列、列宽调整、单元格详情 |
| 数据编辑 | 新增记录、按主键编辑记录、批量删除、危险操作确认 |
| ER 关系图 | 自动布局、拖拽、缩放、搜索、字段显隐、关系高亮、布局保存、PNG/SVG 导出 |
| SQL 工作区 | 上下分栏 Monaco、数据库选择器、F5/Ctrl+Enter、EXPLAIN、可拖动分隔条、历史抽屉、补全、格式化、结果导出 |
| 数据导出 | 当前筛选结果的 CSV/JSON 导出，SQL 结果集 CSV/JSON 导出 |
| 本地工作区 | 浅色/深色/跟随系统主题、按标签页恢复连接/数据库/模式上下文、最近访问、SQL 历史和 ER 布局持久化 |
| 运维 | 系统 SSH 和 SFTP、Docker 容器及日志、SFTP 文件部署、网页监控、证书查询、SSH 本地转发 |
| API 测试 | 请求编辑、cURL 导入、响应查看、应用内请求记录、本地测试用例和断言 |
| 软件服务与工具箱 | 检测本机命令行工具、JSON、Base64、URL 编码、时间戳、SHA-256 和 UUID |
| AI 与桌面设置 | OpenAI 兼容对话、可选配色、顶部或侧边导航、系统托盘和 Windows 登录启动 |

> **验证范围：** 仓库附带 SQLite 示例库，可用于验证主要流程。MySQL 8.0.45 已在开发环境完成连接、数据库枚举、对象树、表结构和只读 SQL 冒烟测试；写入操作、不同 MySQL 版本与 SSL 组合仍需在目标环境验证。PostgreSQL 代码路径已经实现，但尚未连接真实服务器回归。

数据库连接向导将其他驱动和接入方式标为规划中。独立的 SSH、SFTP 和本地转发请打开「运维」。面板的本机工具要求见 [用户指南](docs/USER_GUIDE.md)。

## 项目结构

```text
YBox/
├── src-tauri/                 # Rust 后端、Tauri 配置和桌面图标
│   ├── src/
│   │   ├── commands.rs        # Tauri IPC 命令
│   │   ├── db/                # SQLx、SQL 执行、DDL 和导出
│   │   ├── storage.rs         # 本地 YBox 工作区数据库
│   │   └── security.rs        # 操作系统凭据存储
│   └── tauri.conf.json
├── ybox-ui/                   # React + TypeScript + Vite 前端
│   └── src/
│       ├── components/        # 数据浏览、ER、SQL、布局等组件
│       ├── pages/             # 页面级组件
│       ├── services/tauri.ts  # 前端 IPC 客户端
│       ├── stores/            # Zustand 工作区状态
│       └── types/domain.ts    # 共享领域类型
├── examples/sample.db         # 可打开的 SQLite 演示数据库
├── scripts/                   # 示例库与图标生成脚本
└── docs/
    ├── ARCHITECTURE.md
    └── USER_GUIDE.md
```

## Windows 环境要求

- Windows 10 或 Windows 11，64 位。
- [Node.js](https://nodejs.org/) **20.19+** 或 **22.12+**，以及 npm。
- [Rust stable](https://rustup.rs/) **1.85+**，通过 `rustup` 安装。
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

- 第一步的类型网格支持搜索。MySQL、PostgreSQL 和 SQLite 可用，其余类型带锁并显示“规划中”。
- 点击 **通过 URI 新建连接...** 可导入 `mysql://`、`postgres://`/`postgresql://` 或 `sqlite://`。URI 只在当前表单中解析，不单独保存；其中可能包含密码，不要分享截图或原文。
- MySQL/PostgreSQL 的“默认库”可选。留空时先连接服务器，再从左侧数据库树选择可访问库；填写时优先使用该库。SQLite 使用文件的 `main` 库。
- 左侧数据库树和 SQL 工作区顶部均可切换当前活动数据库。切换会为当前连接重新建立连接池，新池连接成功后才替换旧池；失败时保留原选择。SQL 查询执行期间，SQL 工作区会禁止切换。
- 工作区标签记录各自的连接、数据库和模式上下文。当前活动数据库是连接级状态，执行未限定库名的 SQL 前应确认目标，避免共享连接上的跨库标签页产生歧义。

### 5. 构建与测试

```powershell
# 前端类型检查
npm run typecheck

# Rust 单元测试
npm test

# 构建 Windows NSIS 安装包
npm run build
```

构建产物位于 `src-tauri/target/release/bundle/nsis/`。当前 `tauri.conf.json` 的 Windows 打包目标是 NSIS；macOS 图标资源已提供，但未配置 macOS 签名与发布流程。

## 常用开发命令

```powershell
npm run tauri dev          # 桌面开发模式
npm run tauri build        # 仅执行 Tauri 构建流程
npm run dev                # 仅前端 Vite
npm run typecheck          # TypeScript 严格检查
npm test                   # Cargo 测试
npm run sample:db          # 重新生成示例数据库
npm run icons              # 重新生成 Tauri 图标
```

修改示例库生成规则时，请同步调整 `scripts/generate_sample_db.py`。脚本会重建目标文件，执行前请确认输出路径不是需要保留的数据库。

## 数据与安全

- 连接元数据、SQL 历史、最近访问、ER 布局、工作区快照和设置保存在本机应用数据目录的 `ybox.db` 中；Windows 通常位于 `%APPDATA%\com.ybox.desktop\ybox.db`。
- 工作区快照记录每个标签页的连接、数据库和模式；启动时会尝试重新连接上次的活动连接，再恢复标签页。连接失败时仍保留工作区，但需要手动重新连接。
- MySQL/PostgreSQL 密码通过 `com.ybox.desktop` 服务下的 Windows Credential Manager / macOS Keychain / Linux Secret Service 保存，不写入普通连接表，也不通过连接列表接口返回前端。
- URI 导入不会把原始 URI 写入连接配置；解析出的密码在保存后进入系统凭据管理器。SSH 表单当前不保存任何内容。
- **只读连接是后端保护，不只是界面开关。** SQLite 会以只读方式打开；MySQL/PostgreSQL 仍建议使用数据库账号的最小权限作为第二道防线。
- 修改性 SQL 和删除操作需要确认，但 YBox 不是沙箱。确认之后语句会真实执行，删除通常无法撤销。
- SQL 历史、浏览器 `localStorage` 中的 SQL 草稿和导出文件可能包含业务数据。不要在共享电脑上留下敏感数据，也不要把密码或令牌写入 SQL 注释。
- 本地 `ybox.db` 和 WebView 存储没有额外的应用层静态加密，依赖操作系统账户、磁盘加密和文件权限保护。

更多操作细节见 [用户指南](docs/USER_GUIDE.md)，模块边界与扩展方式见 [架构说明](docs/ARCHITECTURE.md)。

## 当前限制

- SQL Server、Oracle、MariaDB、MongoDB、Redis 和服务器工具尚未实现；SSH 隧道表单只是预览，启用时不能保存或测试连接。
- MySQL 仅完成只读冒烟测试，写操作和更广泛的版本/SSL 组合仍需回归；PostgreSQL 尚需连接真实服务器验证。
- SQL 多语句按顺序逐条执行，**没有自动事务包裹**。中途失败时，前面的语句可能已经提交。“停止”和超时都会停止客户端等待、取消后续语句的发送，但不能保证服务器端当前语句已经停止或没有副作用。
- SQL 工作区一次编辑一条 SQL 草稿；“新建查询”打开新的工作区标签。编辑器中的“自然语言”只是占位说明，尚未接入 AI。
- EXPLAIN 以原始结果表展示，不是图形化执行计划；只接受单条只读语句。
- SQL 结果页当前最多展示 1,000 行；数据表导出最多 100,000 行，超出时应先筛选。
- 数据表的更新和批量删除依赖完整主键；没有主键的表不能通过行编辑器安全更新或删除。
- 数据浏览的初始每页记录数和 SQL 执行超时已接入设置偏好；当前已打开页面中的手动每页条数选择仍优先生效，SQL 结果表仍按每页 100 行展示。
- ER 图主要依据真实外键生成；没有外键的业务关联不会自动推断。
- 建表对话框暂不支持外键、联合索引和复合主键的可视化定义；这些结构可通过 SQL 或后续增强能力处理。
- 尚未包含迁移管理、备份调度、扩展插件体系或云端同步。

## 路线图

1. 使用真实 MySQL 8+ 和 PostgreSQL 15+ 建立自动化兼容性测试矩阵。
2. 完善 SQL 执行事务边界、服务端取消能力和结果流式加载。
3. 增强建表设计器的外键、联合索引和复合主键支持。
4. 实现 SSH 隧道和规划中的数据库类型，增加结构对比、数据库迁移、备份恢复和导入向导。
5. 扩展 ER 图布局算法与大规模对象渲染性能。
6. 完善 macOS/Linux 打包、自动更新和崩溃诊断。
