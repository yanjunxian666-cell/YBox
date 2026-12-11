# YBox 架构说明

## 1. 技术选型

YBox 是一个本地优先的 Tauri 桌面应用，不依赖自建服务端。

| 层 | 技术 | 职责 |
| --- | --- | --- |
| 桌面壳 | Tauri 2 | 窗口、IPC、文件选择、打包、CSP |
| 后端 | Rust、Tokio | 命令编排、连接会话、数据库操作 |
| 数据库访问 | SQLx `AnyPool`、rusqlite | 统一多数据库访问和本地状态存储 |
| SQL 分析 | sqlparser | 语句分类、只读检查、大小与数量限制 |
| 凭据 | keyring 3 | 接入操作系统安全凭据存储 |
| 前端 | React 19、TypeScript、Vite 7 | 页面和交互 |
| 样式 | Tailwind CSS 4、CSS 变量 | 浅色/深色主题和响应式布局 |
| 服务端状态 | TanStack Query | 查询缓存、刷新、错误和加载状态 |
| 工作区状态 | Zustand | 标签页、活动连接、主题和界面偏好 |
| 编辑器 | Monaco Editor | SQL 编辑、补全和格式化入口 |
| ER 图 | React Flow、Dagre、html-to-image | 图交互、自动布局和图片导出 |

Rust 最低版本由 `src-tauri/Cargo.toml` 声明为 1.85；前端使用 Vite 7，因此需要较新的 Node.js LTS。

## 2. 总体数据流

```text
┌────────────────────────────────────────────┐
│ WebView UI                                  │
│ React 页面 → TanStack Query / Zustand        │
│             │                               │
│             ▼                               │
│      services/taauri.ts                      │
│      invoke<T>(command, args)                │
└─────────────┬──────────────────────────────┘
              │ Tauri IPC（CamelCase 参数）
┌─────────────▼──────────────────────────────┐
│ commands.rs                                 │
│ 参数校验 → 会话查找 → 只读检查 → 调用 db 层   │
└───────┬───────────────────────┬────────────┘
        │                       │
        ▼                       ▼
 SQLx AnyPool              Storage (rusqlite)
 MySQL / PostgreSQL /      本机 ybox.db
 SQLite 目标数据库          连接元数据、历史、布局、设置
```

浏览器预览环境没有 Tauri IPC。`isTauri()` 为 false 时，服务层会返回明确错误，而不是生成模拟数据库结果。

## 3. 后端模块

### 3.1 启动与状态

`src-tauri/src/lib.rs` 注册对话框插件和全部 IPC 命令，并在 setup 阶段：

1. 获取 Tauri 应用数据目录。
2. 打开或初始化 `ybox.db`。
3. 将 `Storage` 放入 Tauri 托管状态。
4. 创建由 Tokio Mutex 保护的 `SessionManager`。

数据库连接池只保存在进程内存中，不跨启动恢复。应用重启后会读取工作区快照，尝试用上次的活动连接 ID 重新建立连接，再恢复标签页及其各自的连接、数据库和模式。连接配置和本地工作区仍然保留；重连失败时界面会提示手动连接。

### 3.2 命令层

`commands.rs` 是前端唯一直接调用的后端入口，覆盖：

- 连接：保存、删除、测试、连接、断开、会话列表。
- 元数据：数据库、模式、表、字段、索引、外键、DDL、概览、ER 模型。
- 结构修改：创建数据表、新增字段、创建索引、删除对象。
- 数据：分页读取、新增、更新、删除、CSV/JSON 导出。
- SQL：执行、历史、收藏和删除历史。
- 工作区：最近访问、ER 布局、设置、标签页快照。

命令层负责把前端参数转换为内部请求，并执行连接存在性、只读模式和标识符等基础校验。

### 3.3 数据库层

`db/mod.rs` 通过 `DatabaseType` 和 SQLx `AnyPool` 屏蔽三种数据库的连接差异：

- SQLite 使用绝对文件路径，可启用只读模式和 busy timeout。
- MySQL 使用 SQLx MySQL 连接选项。
- PostgreSQL 使用 SQLx PostgreSQL 连接选项，并按配置选择 SSL 模式。

`mysql.rs` 和 `postgres.rs` 提供各驱动的表列表和元数据读取。数据查询、写入、DDL 和导出的大部分逻辑位于 `db/mod.rs`、`db/ddl.rs` 和 `db/export.rs`。

### 3.4 SQL 执行

`db/query.rs` 使用 sqlparser 对 SQL 进行分类：

| 分类 | 示例 | 只读连接 |
| --- | --- | --- |
| Read | SELECT、SHOW、EXPLAIN、DESCRIBE | 允许 |
| Write | INSERT、UPDATE、DELETE、CREATE INDEX | 拒绝 |
| Dangerous | DROP、TRUNCATE、CREATE DATABASE | 拒绝且需风险确认 |
| Unknown | 解析器无法识别的语句 | 只读连接拒绝 |

限制包括 SQL 最大 2 MB、单次最多 200 条语句、超时 1–3,600 秒。界面会先按自己的规则拆分多语句，再逐条调用后端，因此**多语句执行不是一个原子事务**。超时只限制客户端等待，不能取消或保证终止服务器端正在执行的语句；调用返回后仍可能发生副作用。

### 3.5 本地状态库

`storage.rs` 使用独立的 rusqlite 数据库，不与用户业务数据库混用。主要表：

| 表 | 内容 |
| --- | --- |
| `connections` | 名称、类型、主机、端口、数据库、用户名、只读配置；不含密码 |
| `sql_history` | SQL 原文、状态、耗时、错误、收藏状态 |
| `recent_tables` | 最近访问的表 |
| `er_layouts` | 节点坐标、视口和字段显示状态 |
| `settings` | 键值形式的本地偏好 |
| `workspace` | 工作区快照，以单条 JSON 记录保存 |

SQL 历史和 ER 布局可能包含业务信息，其生命周期由用户在本机管理。

### 3.6 凭据安全

`security.rs` 使用 keyring 服务名 `com.ybox.desktop`，以连接 ID 作为账号标识。密码不会出现在 `connections` 表中，也不会出现在 `SavedConnection` 返回值中。Linux 使用 Secret Service；无可用桌面密钥环时，相关操作会返回错误。

## 4. 前端模块

### 4.1 应用壳

`components/layout/AppShell.tsx` 负责：

- 活动连接、数据库和模式的全局状态。
- 打开概览、结构、数据、ER、SQL 和设置标签页。
- 标签页恢复与持久化。
- 侧栏、顶栏、检查器和状态栏组合。

`stores/workspace.ts` 使用 Zustand persist。`ybox-workspace` 键保存主题、分页/超时偏好和默认只读选项；完整标签页快照另外写入 Rust `workspace` 存储。快照中的每个标签页都带有 `connection_id`、`database` 和可选的 `schema`，恢复时沿用各标签页自己的目标上下文，旧快照缺少这些字段时才回退到全局值。

数据库偏好通过 Zustand 接入数据浏览和 SQL 工作区：数据浏览器以偏好值初始化每页条数，SQL 执行以偏好值设置超时。设置页还可将偏好写入本地 `ybox.db`。

### 4.2 数据契约

`types/domain.ts` 定义前端请求和响应类型。Tauri 默认将 Rust snake_case 字段序列化为前端的 camelCase，例如 `connection_id` 对应 `connectionId`。修改命令参数时，需要同时检查：

1. Rust `models.rs` 和命令签名。
2. 前端 `domain.ts`。
3. `services/tauri.ts` 的参数映射。

### 4.3 查询与缓存

TanStack Query 负责元数据、表数据、连接和历史的异步状态。查询键通常包含 `connectionId`、`database`、`schema`、`table` 和分页/筛选参数，避免切换数据库后误用旧缓存。写操作完成后通过失效相关查询键刷新数据。

### 4.4 ER 图

ER 模块位于 `components/er-diagram/`：

- `model.ts`：表节点、关系边、schema 限定 ID、Dagre 布局、布局序列化。
- `ErTableNode.tsx`：字段、主键/外键图标、数据类型和表头信息。
- `ErDiagram.tsx`：React Flow、侧栏、搜索、筛选、关系检查器、保存与导出。
- `er-diagram.css`：基于全局 CSS 变量的浅色/深色样式。

关系来自 `TableMetadata.foreign_keys`。节点 ID 优先使用 `schema.table`，避免同名表冲突。保存的布局记录坐标和视口，不保存业务数据。

### 4.5 创建数据表

`components/database/CreateTableDialog.tsx` 提供基础建表流程：定义表名和字段、选择类型、长度、可空性、主键、自增、默认值和注释，然后生成 SQL 预览并调用 `create_table`。后端按数据库类型生成真实 `CREATE TABLE`，并再次检查只读权限和标识符。

当前对话框只处理基础列定义，不提供外键、索引或复合主键编辑。前端预览用于人工核对，最终执行以 Rust 后端生成的语句为准。

### 4.6 SQL 工作区

SQL 标签文本按 `connectionId.database.schema` 保存在 WebView `localStorage` 的 `ybox.sql-tabs.*` 键下。执行历史保存在 Rust 本地库。Monaco 补全使用当前表元数据；格式化使用前端轻量规则，不保证覆盖所有数据库方言。

## 5. 数据与安全边界

- CSP 在 `tauri.conf.json` 中配置，前端不依赖远程脚本。
- CSP 显式允许 `worker-src 'self' blob:`，以满足 Monaco 编辑器等 WebView 内部 Worker 的需求。
- 数据库凭据只从 Rust 层读取，不返回浏览器。
- 前端确认提示用于降低误操作风险，真正的只读限制仍在后端执行。
- 表名、字段名等标识符通过数据库对应引用方式处理；行值写入使用 SQLx 绑定参数。
- 数据导出在 Rust 内累积结果，设有 100,000 行上限，不是面向超大数据集的流式架构。
- 当前没有遥测、自动更新或云同步代码。

## 6. 目录与扩展点

新增数据库能力时，通常按以下顺序修改：

1. `src-tauri/src/models.rs`：新增领域结构。
2. `src-tauri/src/commands.rs`：暴露 IPC 命令。
3. `src-tauri/src/db/`：实现驱动差异和权限检查。
4. `src-tauri/src/lib.rs`：注册新命令。
5. `ybox-ui/src/types/domain.ts`：同步类型。
6. `ybox-ui/src/services/tauri.ts`：添加客户端方法。
7. 对应页面或组件：接入状态、加载、错误和确认流程。

## 7. 构建与质量检查

```powershell
# 前端严格类型检查
npm run typecheck

# Rust 测试
cargo test --manifest-path src-tauri/Cargo.toml

# Rust 格式检查
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check

# Rust lint
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Windows 安装包
npm run build
```

当前后端已有 SQL 解析、只读分类和凭据键等单元测试；前端尚无独立测试运行器。MySQL/PostgreSQL 的真实服务器集成测试是下一阶段最重要的质量工作。

## 8. 已知架构限制

- `AnyPool` 屏蔽了连接差异，但各数据库的元数据、类型解码和 SQL 方言仍存在分支，不能假设完全同质。
- 多语句执行缺少整体事务，超时后也不能保证服务器端语句已经停止或没有产生副作用。
- 大型表导出和 SQL 结果均在内存中处理，需通过上限和筛选控制规模。
- SQLite 元数据不提供列注释，DDL 中的 SQL 注释可能显示在 DDL 文本中，但不会解析成列注释。
- 浏览器预览无法访问 Tauri 命令，不能作为数据库功能测试环境。
- MySQL/PostgreSQL 尚未完成真实服务器兼容性回归，生产使用前应单独验证版本、SSL、权限和写入行为。
