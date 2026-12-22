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

Rust 最低版本由 `src-tauri/Cargo.toml` 声明为 1.94。前端使用 Vite 7，需要较新的 Node.js LTS。

## 2. 总体数据流

```text
┌────────────────────────────────────────────┐
│ WebView UI                                  │
│ React 页面 → TanStack Query / Zustand        │
│             │                               │
│             ▼                               │
│      services/tauri.ts                       │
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

连接向导的已支持类型、计划类型和服务器入口由前端目录集中声明。MySQL、PostgreSQL 和 SQLite 使用 SQL 连接表单，数据库与模式由 Rust 枚举并验证。

Redis 使用独立的 RedisDialog 和 RedisPage。redis-api.ts 解析 redis:// 和 rediss:// 并按类型分页读取，同时解析 INFO 获取版本、内存、客户端数与各 DB 键数。redis_store.rs 管理独立凭据、配置和活动会话，切库或重连会更换令牌。后端按命令和连接只读属性校验请求：INFO 为只读命令（仅允许固定 section），RENAME/FLUSHDB 仅可写连接可用；Agent 使用独立入口校验开关、只读命令和结果大小。Redis 连接作为 `redis` 类型的标签页与 SQL 标签共存，左侧统一连接侧栏显示其 DB 树与键列表。

## 3. 后端模块

### 3.1 启动与状态

`src-tauri/src/lib.rs` 注册对话框插件和全部 IPC 命令，并在 setup 阶段：

1. 获取 Tauri 应用数据目录。
2. 打开或初始化 `ybox.db`。
3. 将 `Storage` 放入 Tauri 托管状态。
4. 创建由 Tokio Mutex 保护的 `SessionManager`、`DesktopState`、`TunnelManager` 和 `assistant::ChatRequests`。

数据库连接池只保存在进程内存中，不跨启动恢复。应用启动时只读取工作区快照并恢复标签页（连接、数据库、模式），**不会自动建立任何数据库连接**；用户点击左侧连接或标签页上的「连接此数据库」后才真正调用 `connect_connection` 建连。断开连接或数据库时对应连接池立即关闭。

### 3.2 命令层

`commands.rs` 是前端唯一直接调用的后端入口，覆盖：

- 连接：保存、删除、测试、连接、断开、会话列表、活动数据库切换、查询取消。
- 元数据：数据库、模式、表、字段、索引、外键、DDL、概览、对象计数、ER 模型。
- 结构修改：创建数据库（MySQL/PostgreSQL）、创建数据表、新增字段、创建索引、删除对象。
- 数据：分页读取、新增、更新、删除、CSV/JSON 导出。
- SQL：执行、历史、收藏和删除历史。
- 工作区：最近访问、ER 布局、设置、标签页快照。

命令层负责把前端参数转换为内部请求，并执行连接存在性、只读模式和标识符等基础校验。SQLite 要求文件路径；MySQL/PostgreSQL 要求主机和用户名，但默认库可留空，以便连接服务器后枚举数据库。

### 3.3 数据库层

`db/mod.rs` 通过 `DatabaseType` 和 SQLx `AnyPool` 屏蔽三种数据库的连接差异：

- SQLite 使用百分号编码后的绝对文件路径，避免 Windows 盘符导致 SQLx URL 往返 panic；可启用只读模式和 busy timeout。
- MySQL 可指定或不指定默认库，使用 SQLx MySQL 连接选项。
- PostgreSQL 可指定或不指定默认库，使用 SQLx PostgreSQL 连接选项，并按配置选择 SSL 模式。

`SessionManager` 按连接 ID 维护 `ActiveSession`，其中分别保存原始连接配置和当前 `active_database`。`select_database` 用新的目标库建立连接池，成功后原子替换旧池；失败时不改变活动数据库。因此切换数据库不是执行 `USE` 或 `SET search_path`，而是重建连接池。默认库和当前活动库的差异只在会话中保留，不覆盖用户保存的连接配置。

`mysql.rs` 和 `postgres.rs` 提供各驱动的表列表和元数据读取。数据查询、写入、DDL 和导出的大部分逻辑位于 `db/mod.rs`、`db/ddl.rs` 和 `db/export.rs`。

### 3.4 SQL 执行

`db/query.rs` 使用 sqlparser 对 SQL 进行分类：

| 分类 | 示例 | 只读连接 |
| --- | --- | --- |
| Read | SELECT、SHOW、EXPLAIN、DESCRIBE | 允许 |
| Write | INSERT、UPDATE、DELETE、CREATE INDEX | 拒绝 |
| Dangerous | DROP、TRUNCATE、CREATE DATABASE | 拒绝且需风险确认 |
| Unknown | 解析器无法识别的语句 | 只读连接拒绝 |

限制包括 SQL 最大 2 MB、单次最多 200 条语句、超时 1–3,600 秒。一次 `execute_sql_cancellable` 调用内的所有语句复用同一连接顺序执行，执行结束后关闭连接（`close_on_drop`），避免未提交事务或 `USE`/`SET` 等会话状态污染连接池；多语句结果会返回第一条结果集并在 `messages` 中记录每条语句的受影响行数（事务控制语句不计受影响行数）。界面普通多语句仍按语句拆分展示，因此**普通多语句执行不是一个原子事务**；检测到 `BEGIN/COMMIT/ROLLBACK/SAVEPOINT` 等显式事务语句时，界面把整段 SQL 作为一次请求提交，使事务在同一连接内执行；单独提交事务控制语句、嵌套事务、未匹配的 `COMMIT/ROLLBACK` 以及缺少 `COMMIT/ROLLBACK` 的未闭合事务批次都会被后端拒绝，避免连接关闭时静默回滚。MySQL 的 DDL 字面量同时转义反斜杠与单引号；二进制列（MySQL `BINARY/BLOB/GEOMETRY`、SQLite `BLOB` 等）在读取时编码为 Base64，在插入、更新和主键条件中按列类型解码为二进制字面量（PostgreSQL 使用 `decode(..., 'base64')`），避免把 Base64 文本写入二进制列。PostgreSQL 连接 URL 由 `postgres_connection_url` 手工编码用户名、密码、数据库和 IPv6 方括号主机后交给 `AnyConnectOptions` 解析，避免 sqlx `PgConnectOptions::to_url_lossy()` 在 IPv6 或特殊字符用户名下 panic。

只读保护按数据库类型落到服务端：SQLite 使用 `mode=ro`，PostgreSQL 在只读事务中执行查询，MySQL 在查询前执行 `START TRANSACTION READ ONLY` 并在成功后提交，阻止存储函数写入与加锁语句。`classify_statement` 将 sqlparser 的 `SHOW CREATE/DATABASES/SCHEMAS/STATUS/VIEWS/COLLATION/CHARSET/FUNCTIONS/OBJECTS` 等只读变体统一归为 Read。PostgreSQL 连接同时持有 `AnyPool`（元数据与网格查询）和原生 `PgPool`（SQL 标签页执行），`postgres_rows.rs` 按列类型解码 bool/int/float/numeric（手写二进制解析）/text/uuid/date/time/timestamp/json/jsonb/bytea/interval 及常见数组，避免 sqlx Any 对 timestamp/numeric/uuid/jsonb 等类型整体报错。SQLite 建表在单列 `INTEGER PRIMARY KEY` 且 `auto_increment=true` 时生成 `AUTOINCREMENT`，非 INTEGER 或复合主键明确拒绝。表导出改为单条查询（`LIMIT 100001`）一次读取，不再按 OFFSET 分页或重复 `COUNT(*)`，避免无主键表重复/漏行并保证单语句快照一致性。

每次执行请求带有 `query_id`。后端在 `SessionManager` 中注册对应的 `CancellationToken`，`cancel_query` 触发 token；数据库调用通过 `tokio::select!` 等待取消信号或超时。触发后停止客户端等待，界面也不再发送后续语句。这个机制**不能终止或回滚数据库端已开始的语句**，调用返回后仍可能发生副作用。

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

### 3.7 Docker 模块

`src-tauri/src/docker/mod.rs` 通过 Docker Engine API（HTTP/1.1，使用 `hyper` 与 `hyper-util` 的 `TokioIo`）管理本机 Docker，不通过解析大量 CLI 文本构建功能：

- **连接与环境管理**（`docker_connection` / `resolve_wsl_distro` / `ensure_wsl_docker_engine` / `control_wsl_docker`）：`docker_preferences` 保存 `mode`（`wsl` 默认 / `auto` / `custom`）、`wslDistro` 与兼容旧配置的 `endpoint`（存在 endpoint 且未指定 mode 时按 custom 处理）。Windows 默认使用 WSL 虚拟环境：`list_wsl_distros_all` 解析 `wsl.exe -l -q` 的 UTF-16LE/UTF-8 输出并排除 docker-desktop 发行版，自动选择名称以 Ubuntu 开头的发行版或使用配置的发行版；`DockerTransport::Wsl { distro, port }` 通过 TCP 访问 `127.0.0.1:23750`（WSL2 localhost 转发）。首次连接若端口不可达，`ensure_wsl_docker_engine` 通过 `wsl.exe -d <发行版> -u root -- sh -s` 以 stdin 传入准备脚本（避免 wsl.exe 重新拼接参数导致引号/变量丢失）：缺少 `/usr/bin/dockerd` 时执行 `apt-get update && apt-get install -y docker.io`，写入 `/etc/systemd/system/docker.service.d/ybox.conf` 让 dockerd 监听 `/var/run/docker.sock` 与 `tcp://127.0.0.1:23750`，等待 systemd 就绪后启动/重启 `docker.service`；无 systemd 时回退为后台启动 containerd/dockerd。随后最多轮询 30 秒等待 `/_ping` 成功。所有 WSL 命令设置 `WSL_UTF8=1` 并过滤 WSL 的 localhost 代理警告。`get_wsl_docker_status` / `list_wsl_distros` 供设置页展示与选择环境，`control_wsl_docker` 执行 prepare/start/restart/stop，`DockerState.wsl_stopped` 记录手动停止状态，避免后台轮询或事件任务自动重启；保存设置时仅在 WSL 环境选择变化后清除该标记。`auto` 模式在 WSL 失败后回退到 `DOCKER_HOST`、Docker 上下文（`config.json` 的 `currentContext` 与 `contexts/meta/*/meta.json`）及平台默认命名管道/Unix Socket；`custom` 仅使用自定义端点（`parse_transport` 拒绝 `tcp://`、`http://`、`https://`）。所有传输调用 `/_ping` 并读取 `Api-Version`（缺失时回退 `GET /version`），后续请求带 `/v{api_version}` 前缀；解析结果缓存于 `DockerState`（10 秒 TTL，过期后重新协商，失败重新探测）。
- **容器**（`list_docker_containers`、`inspect_docker_container`、`docker_container_action`、`docker_container_stats`）：`GET /containers/json` 映射为原有 `DockerContainer` 结构（合并端口、网络、挂载摘要并计算相对创建时间），同时保留 `ImageID` 与 `com.docker.compose.*` 标签映射出的 `composeProject`、`composeService`、`composeWorkingDir`、`composeConfigFiles`（项目视为 `None`/空串归一化）；`GET /containers/{id}/json` 汇总基础信息、端口、挂载、网络、健康状态、Compose 标签（`composeProject` / `composeService` / `composeWorkingDir` / `composeConfigFiles`）、资源限制（`cpuShares`、`cpuQuota`、`cpuPeriod`、`memoryLimit`、`memorySwap`、`pidsLimit`、`restartMaxRetries`）与脱敏后的环境变量（键名命中 `PASSWORD/PASSWD/SECRET/TOKEN/API_KEY/ACCESS_KEY/PRIVATE/CREDENTIAL/AUTH/COOKIE/SESSION/SIGNATURE`、`KEY` 或 `_KEY` 后缀时值替换为 `••••••••`）；启动/停止/重启使用 `POST /containers/{id}/start|stop|restart`（停止与重启 `t=10`，304 视为成功），暂停与恢复使用 `POST /containers/{id}/pause|unpause`（动作白名单 `SUPPORTED_CONTAINER_ACTIONS`），删除使用 `DELETE /containers/{id}`（运行中容器由引擎返回 409 错误）；`rename_docker_container` 通过 `POST /containers/{id}/rename` 重命名，名称经 `validate_container_name` 校验（1-128 位字母、数字、点、下划线或连字符且以字母或数字开头）；`get_docker_image_history` 通过 `GET /images/{name}/history` 返回分层构建历史（层 ID、大小、创建时间与构建说明）；`tag_docker_image` 通过 `POST /images/{name}/tag` 打标签，`repo` 与 `tag` 必须作为查询参数传递（放在请求体会被引擎忽略并静默打上 `:latest`），标签名经校验只允许字母、数字、点、下划线与连字符；`untag_docker_image` 通过 `DELETE /images/{tag}` 移除单个标签而不删除镜像；`create_docker_container` 通过 `POST /containers/create` 创建容器，镜像引用复用 `validate_image_reference`，端口映射、挂载、环境变量、启动命令与重启策略分别经 `validate_port_mapping`、`validate_volume_mount`、`validate_environment_entry`、`validate_command_argument` 校验（端口需为 1-65535 且协议仅 tcp/udp/sctp，挂载权限仅 ro/rw，变量名仅字母数字下划线），Compose 项目与服务写入 `com.docker.compose.*` 标签以便项目视图识别；`prune_docker_resources` 调用 `POST /containers/prune` 与 `POST /images/prune` 并汇总清理结果；`GET /containers/{id}/stats?stream=false` 按 Docker CLI 公式计算 CPU 百分比、扣除缓存后的内存用量与百分比、网络收发、块设备读写与进程数。
- **日志流**：`read_docker_logs` 用于简单读取；`start_docker_logs_stream` / `read_docker_logs_stream` / `stop_docker_logs_stream` 维护最多 12 个日志会话，后台任务使用 `DockerLogDecoder` 解码 Docker 多路复用帧（非 TTY）或增量 UTF-8（TTY），缓冲上限 512 KiB 并标记截断。`LogSession` 使用 `tokio::sync::Notify` 实现长轮询：`read_docker_logs_stream` 在有新文本、流结束或取消时立即返回，否则最多等待 1 秒后返回心跳空块，前端按返回节奏继续读取（暂停时前端停止调用、后端继续缓冲）。`DockerState.logs` 以互斥表保存会话，停止或慢读清理空闲会话。
- **事件流**：`start_docker_events` 返回会话 ID、取消并替换旧任务，`stop_docker_events` 仅在会话 ID 匹配（或未指定）时取消对应 `CancellationToken`，避免快速切换/连接设置变更时旧 stop 误停新会话；`DockerState.events` 只保留当前会话，订阅 `GET /events?filters={"type":["container","image","network","volume"]}`，按行解析事件并经 `summarize_docker_event` 过滤终端 exec/attach/resize 等噪声后通过 `docker-event` 事件推送 `{type, action, id, name}`；连接失败或流中断时指数退避重连（2 秒至 30 秒）并通过 `docker-events-status` 上报状态。
- **镜像、网络与卷**：镜像列表/删除/拉取通过 `/images/json`、`DELETE /images/{name}`、`POST /images/create`（流式 JSON 进度通过 `docker-pull-progress` 事件上报，600 秒超时，未写标签时默认 `latest`）；拉取与构建分别由 `DockerState.pull` / `DockerState.build` 的 `CancellationToken` 保证同一时间只运行一个任务，`cancel_docker_pull_image` 与 `cancel_docker_build_image` 通过 `tokio::select!` 中止对应任务。`build_docker_image` 先通过 `active_docker_cli` 判断当前活动传输：WSL 模式下在 Ubuntu 内执行 `/usr/bin/docker build`，将 Windows 构建上下文与 Dockerfile 路径转换为 `/mnt/<盘符>/...`，对参数做 POSIX 单引号转义并以脚本形式经 `sh -s` stdin 传入；本机模式调用解析到的 `docker.exe`。`run_build_command` 并发读取 stdout/stderr 到有界缓冲（256 KiB），按行过滤 WSL localhost 代理警告，按约 120 ms 节流通过 `docker-build-progress` 事件推送实时输出，支持取消与 600 秒超时杀进程。网络列表/创建/删除对应 `/networks`、`/networks/create`（校验名称、驱动白名单、CIDR 子网）与 `DELETE /networks/{id}`；卷列表/创建/删除对应 `/volumes`、`/volumes/create` 与 `DELETE /volumes/{name}`；`inspect_docker_volume` 通过 `GET /volumes/{name}` 返回卷的驱动、范围、挂载点、标签、驱动选项与用量统计；网络与卷映射同样解析 `com.docker.compose.project` 标签为 `composeProject`，供项目视图关联资源。`get_docker_overview` 并行请求 `/info`、`/networks`、`/volumes` 生成快速概览；`get_docker_disk_usage` 单独请求 `/system/df`（30 秒超时）统计磁盘占用，互不阻塞。
- **容器终端**：`docker_terminal_open` 校验容器 ID 与 Shell 命令后，根据当前活动传输选择 CLI：WSL 模式通过 `wsl.exe -d <发行版> -u root -- /usr/bin/docker exec -i -t <容器> <Shell>`，本机模式使用 `docker_cli()`；再经 `operations/terminal.rs` 的 `open_command` 在现有 `Terminals` 状态中用 portable-pty 启动，前端复用 `terminal_read/input/resize/close` 与 xterm 渲染。发行版名称限定为字母、数字、点、下划线与连字符以保证 WSL 参数安全。
- 所有 ID、名称、镜像引用、发行版名与 Shell 参数均在进入 API 路径或命令行前校验，拒绝控制字符、`..`、前导 `-` 与不允许的字符；单测覆盖端点解析、WSL 发行版列表解码、路径转换与构建脚本转义、代理警告过滤、偏好模式、名称/参数校验、容器映射与 Compose 标签映射、inspect 脱敏、统计计算、日志解码与网络/卷/磁盘汇总；标记 `#[ignore]` 的冒烟测试可验证 Docker Desktop 命名管道或 WSL Ubuntu Docker 引擎（`smoke_wsl_engine_ping`）的连接、日志流分帧、统计、临时卷/网络创建删除与镜像构建。

## 4. 前端模块

### 4.1 应用壳

`components/layout/AppShell.tsx` 负责：

- 活动连接、数据库和模式的全局状态。
- 打开概览、结构、数据、ER、SQL、Redis 和设置标签页。
- 标签页恢复与持久化（Redis 标签恢复后若会话已断开，会显示重新连接入口）。
- 活动栏、统一连接侧栏、数据库工作台/标签工作区、按需检查器和状态栏组合。

首页与「数据库」模块共用 `components/layout/Sidebar.tsx` 统一连接侧栏：顶部提供搜索、刷新与新建，展示「数据库连接 · N / 已连接 M」计数；列表同时包含 SQL 连接与 Redis 配置，带类型图标、地址和连接状态点。展开已连接的 SQL 连接时渲染 `DatabaseTree`；展开已连接的 Redis 连接时渲染 `features/redis/RedisDbTree.tsx`，按 INFO keyspace 显示 DB0 起的键数量，选中 DB 后通过 `redis_select` 切换并按当前匹配模式扫描键，点击/双击键会在 Redis 标签页打开键详情。`pages/HomePage.tsx` 是「数据库工作台」：`AppShell.tsx` 汇总 SQL 与 Redis 连接、活动会话、最近访问表（`recentTables`）与最近 SQL（`sqlHistory` 前缀，取 6 条）并传入，页面展示四项统计、全部连接卡片（选中高亮、连接中状态、连接/打开、编辑）、快速新建引擎入口与最近活动；点击最近表或最近 SQL 时由 `AppShell` 的 `openRecentTable` / `openRecentSql` 通过 `openDatabaseSession` 连接并切换到对应库后打开数据页或带初始 SQL 的工作区标签。没有保存的连接时展示引导空状态与引擎快捷入口；仅传入 `target` 时回退为单连接卡片。`stores/redis.ts` 保存跨侧栏与工作区共享的选中键和键名匹配模式。

`stores/workspace.ts` 使用 Zustand persist。`ybox-workspace` 键保存主题、导航、分页/超时、默认只读，以及表注释/字段类型显示、AI SQL 二次确认、SQL 编辑器（字号、行号、当前行高亮、换行、补全）和 SQL 格式化（关键字大小写、缩进宽度）偏好；完整标签页快照另外写入 Rust `workspace` 存储。快照中的每个标签页都带有 `connection_id`、`database` 和可选的 `schema`，恢复时沿用各标签页自己的目标上下文，旧快照缺少这些字段时才回退到全局值。

数据库偏好通过 Zustand 接入数据浏览和 SQL 工作区：数据浏览器以偏好值初始化每页条数，SQL 执行以偏好值设置超时。设置页还可将偏好写入本地 `ybox.db`。

左侧 `DatabaseTree` 在未选择活动数据库时枚举可访问库，优先使用保存的默认库，其次选择非系统库，再回退到首个可访问库。数据库切换调用 `select_database`，成功后更新全局数据库并失效对象树、概览、ER 和 SQL 补全缓存。标签页保留各自的目标上下文；活动数据库则是连接级状态，未限定库名的 SQL 使用连接池当前活动库。展开数据库时调用 `get_object_counts` 获取表、视图、存储过程、函数、触发器和事件计数；各驱动用 `Option` 表示不支持或读取失败，前端显示 `—`。查询计数来自本地 SQL 历史中该连接和数据库的记录数。

### 4.2 连接向导

`features/connections/` 将连接创建拆成独立模块：

- `connection-catalog.ts`：连接类型目录、默认端口和用户名。MySQL、MariaDB、PostgreSQL、SQLite、SQL Server、Oracle、MongoDB、Redis 以及 SSH、RDP、Telnet、串口均可从向导进入。
- `ConnectionTypePicker.tsx`：可搜索类型网格和编辑时的受支持类型切换。
- `connection-uri.ts`：解析 MySQL、PostgreSQL/PostgreSQL SQL 和 SQLite URI；不支持的协议或错误地址返回明确错误。
- `ConnectionDialog.tsx`：两步表单、常规/SSH 标签、密码显隐、高级选项、测试与保存。

SSH 标签只保存本地 React 状态。启用隧道后，测试和保存按钮被禁用，也没有对应后端命令或持久化字段。该页面是未实现能力的明确预览，不参与数据库连接路径。

连接保存后，后端关闭该连接的活动会话，前端随即调用 `connect_connection` 并刷新连接、会话和数据库列表，确保只读、主机、账号等修改立即生效。密码由现有凭据管理器处理，URI 原文不单独保存。`test_connection` 仅在输入的类型、主机、端口、用户名与数据库和已保存连接完全一致时才复用 keyring 中的密码，目标变化时必须重新输入密码；PostgreSQL 的 `ssl_mode` 别名（`verify_ca`、`verify_identity` 等）统一规范化，未知值直接拒绝而不降级。

### 4.3 数据契约

`types/domain.ts` 定义前端请求和响应类型。Tauri 默认将 Rust snake_case 字段序列化为前端的 camelCase，例如 `connection_id` 对应 `connectionId`。修改命令参数时，需要同时检查：

1. Rust `models.rs` 和命令签名。
2. 前端 `domain.ts`。
3. `services/tauri.ts` 的参数映射。

### 4.4 查询与缓存

TanStack Query 负责元数据、表数据、连接和历史的异步状态。查询键通常包含 `connectionId`、`database`、`schema`、`table` 和分页/筛选参数，避免切换数据库后误用旧缓存。写操作完成后通过失效相关查询键刷新数据。

### 4.5 ER 图

ER 模块位于 `features/er-diagram/`：

- `model.ts`：表节点、关系边、schema 限定 ID、Dagre 布局、布局序列化。
- `ErTableNode.tsx`：字段、主键/外键图标、数据类型和表头信息。
- `ErDiagram.tsx`：React Flow、侧栏、搜索、筛选、关系检查器、保存与导出。
- `er-diagram.css`：基于全局 CSS 变量的浅色/深色样式。

关系来自 `TableMetadata.foreign_keys`。节点 ID 优先使用 `schema.table`，避免同名表冲突。保存的布局记录坐标和视口，不保存业务数据。数据库树刷新、表结构变更和数据写入会通过 `ybox:schema-refreshed` 事件通知已打开的 ER 图重新读取结构；ER 图加载失败时会清空旧模型并展示错误页，不再静默保留过期结构。

### 4.6 创建数据表与数据库

`features/database/CreateTableDialog.tsx` 提供基础建表流程：定义表名和字段、选择类型、长度、可空性、主键、自增、默认值和注释，然后生成 SQL 预览并调用 `create_table`。后端按数据库类型生成真实 `CREATE TABLE`，并再次检查只读权限和标识符。SQLite 仅允许单列 `INTEGER PRIMARY KEY` 使用 `AUTOINCREMENT`，其他类型或复合主键会返回校验错误。数据行编辑器中，手动整数主键可正常填写；布尔列选择 NULL 会提交 `NULL` 而不是空字符串；新增行不会把 `CURRENT_TIMESTAMP` 等默认表达式预填为字符串提交，留空时由数据库应用默认值。

`features/database/CreateDatabaseDialog.tsx` 提供「新建数据库」弹窗，入口位于已连接的 MySQL/PostgreSQL 连接操作菜单与数据库树顶部。弹窗包含「基本设置 / SQL 预览」两个标签：数据库名为空或非法时禁用「创建数据库」按钮，SQL 预览显示真实 `CREATE DATABASE` 语句或普通提示文本，不会把校验错误写成 `-- Error` 注释。MySQL 可选字符集与排序规则，PostgreSQL 使用服务器默认模板与编码。后端 `create_database` 在连接存在已连接数据库池时复用该池，否则临时建立无默认库连接；SQLite 和只读连接直接拒绝，数据库名经标识符校验、长度校验与安全引用后再执行。

当前对话框只处理基础列定义，不提供外键、索引或复合主键编辑。前端预览用于人工核对，最终执行以 Rust 后端生成的语句为准。

### 4.7 SQL 与 Redis 工作区

`features/sql-workspace/` 采用上下分栏布局：上方 Monaco 编辑器，下方结果区，中间分隔条支持拖动调整高度。顶部工具栏包含数据库选择器、执行、停止、新建查询、执行计划、格式化、查询记录、刷新和清空。SQL 工作区不再内嵌连接侧栏，连接与数据库树统一由应用壳的 `Sidebar` 提供；SQL 标签与 `redis` 标签共用顶部 `TabBar`，关闭 Redis 标签会断开对应 Redis 会话。

`pages/RedisPage.tsx` 作为 Redis 标签页工作区：顶部工具栏提供执行、添加 Key、重命名、TTL、删除、刷新、键名匹配输入、清空库和清空命令，并提示 F5 执行；命令区显示当前 `DB` 编号，支持 Enter/Ctrl+Enter/F5 执行单条受支持命令；结果区展示服务端 INFO 徽标（版本、内存、客户端数）、命令输出或选中键的详情与编辑表单。清空库（FLUSHDB）与删除键均需确认，只读连接禁用所有写入入口。

快捷键为 `F5` 或 `Ctrl/Cmd+Enter`；编辑器有选区时优先执行选中内容。执行计划每次只接受一条只读语句，通过添加 `EXPLAIN` 生成原始结果，不做图形化计划渲染。停止通过 `cancel_query` 发送客户端取消信号，语义见 3.4。`sql-utils.ts` 的语句拆分按方言处理 MySQL `#` 行注释、`DELIMITER` 指令与 `CREATE PROCEDURE/FUNCTION/TRIGGER/EVENT ... BEGIN ... END` 复合语句，注释剥离同时用于只读判断与确认分类；数据浏览的 WHERE 输入按引号/括号感知拆分 AND，拒绝 OR 与 LIKE/IN/BETWEEN 等不支持运算符并给出提示。表数据与表结构写操作会失效同表全部 `table-data`、元数据、概览、表列表与 SQL 模型缓存；同连接切换数据库时应用壳自动激活或创建目标数据库标签，并保留同连接其他数据库标签的挂载状态；概览页最近表与查询历史按当前连接和数据库过滤，点击历史项会把 SQL 带入新查询标签。

每个工作区标签保存一条 SQL 草稿，按 `connectionId.database` 与标签 ID 隔离在 WebView `localStorage` 的 `ybox.sql-draft.*` 键下（不包含 schema，切换 schema 时保留当前 SQL 与结果；旧版包含 schema 的键作为回退读取并迁移到新键）；新建查询由应用外壳打开新标签。左侧数据库树切换 PostgreSQL schema 时，除更新全局 schema 外还会同步同一连接与数据库下各标签页的 `tab.schema`，确保界面与 SQL/DDL 执行上下文一致。执行历史保存在 Rust 本地库，右侧抽屉提供搜索、收藏筛选、恢复和删除。Monaco 补全使用当前表元数据，编辑器字号、行号、当前行高亮、换行和补全开关读取工作区偏好；格式化由 `sql-utils.ts` 的 `formatSql` 完成，支持关键字大小写与缩进宽度（同时用于设置页预览），属于前端轻量规则，不保证覆盖所有数据库方言。

执行 SQL 前按语句类别应用确认偏好：`SELECT/SHOW/DESC/WITH/EXPLAIN` 只读语句归为 read，`INSERT/REPLACE`、`UPDATE`、`DELETE` 分别归为 insert/update/delete，DDL 与无法识别的语句归为 structural。手动执行受写入开关控制，结构变更、含写入的多语句始终确认；Agent 执行则读取查询/新增/修改/删除四个开关，structure 始终确认。

### 4.8 AI 对话与 Agent

AI 面板位于 `features/assistant/`，通过 `assistant.rs` 的 `send_ai_chat` 访问 OpenAI 兼容的 Chat Completions 接口：

- `prepare_chat` 在后端注入系统提示并校验消息数量（32 条以内，含系统消息）、角色交替与 120 KB 体积上限；普通对话不带任何本地数据，Agent 模式使用独立的工具提示。
- `list_ai_models` 使用已保存密钥或输入的 API Key 请求 OpenAI 兼容的 `GET {base_url}/models`（兼容 Base URL 已带 `/v1` 或 `/chat/completions` 的情况），校验 HTTPS/本机 HTTP、响应大小（沿用 HTTP 响应上限）并过滤非法条目、去重排序后最多返回 500 个模型。AI 面板输入区使用双栏模型选择器：左侧支持搜索、刷新、选择获取到的模型和手动输入模型 ID，右侧展示当前模型信息、Base URL 以及「思考强度」分段选择（默认 / low / medium / high）；选择模型或强度时菜单保持打开并即时更新勾选状态，结果通过 `save_ai_config` 保存到现有配置并保留已保存密钥。`reasoning_effort` 仅在非默认时随 Chat Completions 请求发送，切换模型不会清空当前对话。
- Agent 工具循环在 `agent.ts` 中执行：模型每轮返回一个指令，支持 `app`（应用操控）、`tables`、`columns`、`sql`、`redis`（只读命令）、`system`（Windows 固定只读诊断，由 `operations::agent_diagnostic` 执行）和 `finish`。后端对 Agent 请求附带 OpenAI 兼容的 `tools` 与 `tool_choice: auto`，并把流式 `tool_calls` 参数增量还原成与文本 JSON 相同的指令；服务商返回 HTTP 400 且明确不支持工具时，自动改用原来的文本 JSON 协议并补上工具目录。解析仍支持 Markdown 代码块、前后说明文字、括号平衡的 JSON 提取和工具名大小写归一化；模型返回无效指令时不会立即终止，而是记录「解析模型指令」错误步骤回传给模型，在剩余步数内修正。最多执行 12 步，每轮向模型提供 `task`、`history`（最近若干轮对话文本，由 `recentAgentHistory` 按字符预算截取，仅含角色和文本，不含思考过程与执行记录）、`context`（当前页面、子视图和活动目标摘要）与 `remaining_steps`；成功的工具结果以结构化 JSON 放入 `steps.result`，避免二次转义。SQL 结果每次最多回传 20 行，空白等价重复 SQL 会被拦截；同一次任务里成功的只读操作（应用只读 action、系统诊断、表/列查询，参数按排序后的稳定序列化）会一直记住，直到一次成功的写入或导航清掉缓存。工具结果超过 3000 字符时以合法 JSON 包装截断（`truncated/total_chars/preview`），步骤 JSON 超过 32 KB（按 UTF-8 字节）时优先压缩较早结果，动作摘要和面板执行记录也分别限制为 300/600 字符，避免上下文和界面过长；非 SQL 工具执行通过 AbortSignal 竞速，点击停止可立即结束等待；工具错误作为步骤结果回传模型修正，数据库会话断开或重连、用户拒绝确认时直接终止。
- Agent 每轮模型调用同样生成请求 ID 并走 `complete_stream` 流式请求，按块空闲超时而非整段总时长限制；后端只转发 `ai-chat-reasoning` 推理增量（不把原始 JSON 内容增量发送到前端），面板在执行记录上方按 40 ms 节流实时展示当前轮思考过程，并在进入下一工具步骤或结束时清除，不写入持久化执行记录。
- `app` 工具由 `features/assistant/agent-control.ts` 实现，支持 `state`、`navigate`（切换主页面与运维/测试/工具箱/设置的子视图）、`connections.*`（列出/连接/断开/删除 SQL 与 Redis、切换数据库或 Redis DB、新建数据库）、`workspace.*`（列出/打开/激活/关闭标签、打开键详情、切换当前 Schema）、`settings.get/update`（仅允许外观、编辑器、格式化、分页/超时等 UI 偏好，禁止修改 AI SQL 确认开关、新连接默认只读与凭据）、`http.send`（后端 SSRF 校验、默认禁止内网）、`toolbox.qr` / `toolbox.speed`（受控二维码配置与测速启动/停止/节点选择）、`testing.cases.list/run`（读取并运行已保存用例）、`ops.*`（服务器列表、Docker 容器/详情/统计/日志/概览/镜像/网络/卷查询与容器启停/删除、镜像拉取/删除/构建（写操作需确认）、网页与证书检查、SSH 隧道列表/启动/停止、打开 SSH 终端或 SFTP 会话）、`ip.lookup` 和 `redis.command`（写命令需确认，只读连接仍由后端拒绝）。`getTarget` 在每步解析当前活动标签与缓存会话，连接或切换目标后 SQL/Redis 工具自动跟随；`getContext` 提供当前页面、子视图和目标摘要。连接、切换数据库、打开标签等动作会返回新的目标或标签信息，减少额外状态查询步骤；删除 SQL 连接时会关闭该连接遗留的标签页。
- **语音输入**：`VoiceInputButton.tsx` 在点击后通过 `navigator.mediaDevices.getUserMedia` 与 Web Audio（`AudioContext` / `ScriptProcessorNode`）采集单声道音频，最长 60 秒；停止时在浏览器端合并、平均降采样到 16 kHz 并编码为 16 位 PCM WAV，转为 Base64 调用 `transcribe_ai_audio`（`assistant.rs`）。后端校验配置与已保存配置一致、API Key、Base64 大小（原始音频 ≤ 8 MiB）、RIFF/WAVE 头、PCM 16 位、采样率白名单（8k–48k）、声道与 150 ms–120 秒时长，并将语言参数归一化为 2–3 位主语言码；按服务商路由：DeepSeek 使用 `POST {base}/v1/tools/asr` multipart `file`（不发送语言与模型字段）；OpenAI/自定义使用 `POST {base}/audio/transcriptions` multipart `file` + `model`（默认 `whisper-1`，可由 `transcriptionModel` 覆盖）+ 可选 `language`；通义千问使用兼容模式 `/chat/completions` 的 `input_audio` Data URI（默认模型 `qwen3-asr-flash`，`asr_options.enable_itn=true` 与可选 `language`）。`lib.rs` 的 `on_permission_request` 仅对 `Microphone` 返回 `Allow`，其他权限保持浏览器默认。
- `runAgent` 调用 `execute_sql` 时携带 `agent_session`（连接时间），后端要求会话未变化、单条 SQL 且拒绝 Dangerous/Unknown；只读连接仍由后端拒绝写入。
- Agent 执行 SQL 前通过 `AgentRun.confirmSql` 回调按「AI SQL 二次确认」偏好请求确认；面板弹出确认框，用户拒绝会以 `SqlRejected` 终止当前任务，结构变更始终确认。新建/删除连接、非安全 HTTP 方法与测试用例、Redis 写命令、打开 SSH 会话和启动 SSH 隧道通过 `AgentRun.confirmAction` 请求通用确认，拒绝会以 `ActionRejected` 终止任务。
- `ChatRequests` 以请求 ID 保存 `CancellationToken`。前端每轮模型调用生成请求 ID，点击「停止后续操作」时调用 `cancel_ai_chat` 触发取消，`send_ai_chat` 通过 `tokio::select!` 中断在途请求；前端同时取消当前 SQL 查询。
- 执行记录保存在消息对象的 `trace` 字段中，仅在本地内存中保留；消息发送给 AI 前会裁剪为 `{role, content}`，不包含执行记录、思考过程或 `trace` 字段。Agent 追问使用 `recentAgentHistory` 把最近已完成的对话裁剪为 `{role, content}` 列表随每轮请求发送，当前任务仍作为独立 `task` 字段。

### 4.9 工具箱

`pages/ToolboxPage.tsx` 仅包含两个工具，组件与 IPC 封装位于 `features/toolbox/`：

- **二维码**（`QrCodeTool.tsx`）：使用本地 npm 包 `qrcode` 在 WebView 内生成 PNG/SVG，不发起网络请求、不上传内容；支持尺寸、纠错级别、格式与边框调整，并对超长内容给出本地化错误提示。
- **网络测速**（`SpeedTestTool.tsx`、`useSpeedTest.ts` 和 Rust `speed_test.rs`）沿用 Tauri 命令与事件。默认由腾讯云镜像测 HTTP 延迟及下载，LibreSpeed 洛杉矶节点接收上传。Cloudflare 线路提供全程测速。三个阶段共享 runId，按阶段和任务过滤事件。前端按采样时间绘制双曲线，上传只统计成功响应的批次。取消时通过 `wifi_speed_cancel` 通知 Rust 丢弃请求，并拦截已取消任务的后续阶段。
- `SpeedGauge.tsx` 绘制 270° 动态仪表，`SpeedChart.tsx` 按实际耗时绘制下载和上传曲线。后端通过 `speed-test-progress` 上报预热后的延迟、下载速率和上传回执。标准模式下载上限为 20 MiB，采样间隔约 60 ms，上传 8 批，每批 512 KiB。省流量模式下载上限为 4 MiB，采样间隔约 30 ms，上传 4 批，每批 128 KiB。下载曲线按最近三个时间窗口计算速率。上传最多并发两批，曲线按最近两次确认的传输量和对应时间计算，窗口短于一个采样间隔时使用累计均值。完成后可切换仪表查看各阶段总字节数除以总耗时换算出的 Mbps。测速结果仅在组件内存中保留。
- **IP 信息**（`ip_info.rs` + 测速页下方卡片）：进入网络测速页自动调用 `lookup_ip_info`，优先解析 `myip.ipip.net`（中文文本），同时并行发起 `ipinfo.io/json`（JSON）作为回退，避免主节点超时导致等待翻倍；返回公网 IP、IPv4/IPv6、国家/地区、运营商、时区与数据来源，支持重新识别与复制 IP。查询地址固定为 HTTPS，沿用地址解析校验与地址固定、禁止重定向，响应体按分块读取并限制 64 KB。归属地卡片可点击触发 `open_ip_map`：后端校验并构造高德地图 URI 搜索链接（`uri.amap.com/search`），通过系统默认浏览器打开（Windows 使用 `rundll32 url.dll,FileProtocolHandler`，macOS `open`，Linux `xdg-open`）。
- 测速和公网 IP 识别共用 `probe_client`。仅允许内置 HTTPS 主机的 443 端口，固定解析地址、校验证书并禁止重定向。优先选择公网地址。如果解析到 `198.18.0.0/15`，仅在系统路由选出的本机源地址也处于该范围且不同于目标时，才绑定该源地址进行请求。通用 HTTP 请求、网站检查与压测继续使用原有的 `checked_destination` 地址限制。

### 4.10 接口测试、压测与断言

接口测试工作台位于 `pages/TestingPage.tsx`，包含「API 请求 / 抓包调试 / 压测台 / 测试用例」视图，组件位于 `features/testing/`：

- **目标压测**：`local_benchmark.rs` 的 `run_target_benchmark` 接收 `runId` 与 `TargetBenchmarkRequest`（URL、方法、请求头、文本或 Base64 请求体、单次超时、`allow_private`、次数、并发、`keep_alive`、可选的 `duration_ms`、`rate`、`failure_threshold_percent`）。后端复用 `http_tools` 的 `request_headers`、`request_body` 与 `checked_destination`：限制 URL 8 KiB、请求头 64 个/16 KiB、请求体 1 MiB，解析并校验目标地址（默认允许本机与内网，仍阻止组播、链路本地等保留地址；请求设置中取消勾选可恢复内网拦截）、固定解析地址并禁止重定向；次数限制 1–500、并发 1–20、超时 1000–120000 ms、持续时间 1–300 秒、速率 1–1000 次/秒、失败率阈值 1–100%。`duration_ms` 存在时进入持续时间模式，最多收集 1000 个样本；`rate` 存在时按 `index * 1000 / rate` 计算每个请求的预定开始时间并 `sleep_until`（可被取消打断）。每个 worker 在 `JoinSet` 中循环领取请求，`measure_target` 读取响应最多 1 MiB，状态码 ≥ 400 记为失败样本，`tokio::select!` 同时等待取消信号与超时。每完成一个样本通过 `benchmark-progress` 事件上报 `runId/completed/failed/total/elapsedMs/latencyMs/status/error`；失败率达到阈值（至少完成 `min(计划数, 5)` 个样本后判定）时设置 `threshold_hit` 并取消令牌自动停止。`BenchmarkState` 以互斥方式保存当前 `runId` 与 `CancellationToken`，同一时间只允许一个压测，`cancel_target_benchmark` 触发取消；结果包含 `stopReason`（`completed` / `cancelled` / `failure-threshold` / `duration` / `limit`）、`cancelled`、`rate`、`targetDurationMs` 与 `failureThresholdPercent`。`keep_alive=false` 时设置 `pool_max_idle_per_host(0)`。`run_local_benchmark` 保留原内置回环端点基准。前端 `BenchmarkWorkspace.tsx` 提供按次数 / 按持续时间切换、速率限制与失败率阈值输入、实时进度与失败率展示，以及报告的 JSON / CSV（`benchmark-csv.ts`）导出。
- **多断言模型**：`assertions.ts` 定义 `Assertion` 联合类型（`status` / `header` / `json` / `regex` / `text` / `duration` / `size`），提供 `newAssertion`、`validateAssertions`（至少启用一条）与 `evaluateAssertions`。`TestingPage` 默认只初始化状态码断言，避免启用空文本断言导致首次运行或保存失败。状态码按范围判定；响应头支持存在、等于、包含；JSON 路径支持 `$.a.b[0]` 简单路径并仅读取对象自有属性，`null` 与空字符串区分比较；正则默认作用于响应体并可选择响应头；文本包含在响应被截断时标记为 `partial`；响应时间与响应大小按上限判定；敏感响应头/JSON 路径的断言结果带 `sensitive` 标记。`AssertionEditor.tsx` 提供增删、启用/禁用与类型切换。`test-cases.ts` 的 `SavedCase.assertions` 保存断言列表，旧用例缺少该字段时由 `legacyAssertions` 从预期状态码、文本与耗时回退；`evaluateCase` 存在确定性失败时优先判为失败，仅当所有失败均为截断导致时才标记为不完整，并记录首条失败信息与逐条 `assertions` 结果。`TestingPage.tsx` 与用例运行面板共用同一套评估逻辑，逐条展示实际值。
- **用例管理与报告**：`CasesWorkspace.tsx` 支持编辑用例（名称、分组、断言）、复制、删除、按分组与关键字筛选；`exportCases` 导出 JSON 用例集（通过 `sanitizeTemplateDraft` 移除授权与凭据字段，同时保留 `{{变量}}` 模板并过滤模板形式的凭据参数/头名），`parseCases` 校验并规范化导入文件、跳过无效记录、限制 500 条，断言无效时回退旧版字段；导入超过上限时保留已有数据、仅接收剩余容量并提示跳过数量。`TestingPage.tsx` 的运行循环支持 `RunOptions`（失败重试 0–3 次、失败后停止后续用例），`CaseResult` 记录 `attempts` 与 `assertions`；报告保存到 `ybox.testing.case-reports.v1`，界面支持查看断言明细与实际值、导出 JSON / HTML（`reportHtml`）、删除单条报告与清空历史。`sanitizeReport` 对数据行、敏感提取变量值、敏感断言实际值与消息、以及旧报告中的原始值统一脱敏，报告读取与导出均经过该函数；运行结束时基于最新报告引用追加报告，避免期间删除/清空被旧闭包复活。
- **抓包与 HAR**：`CaptureWorkspace.tsx` 维护抓包列表，按协议、响应类型、状态码分类与请求方法筛选，并以方法、URL、主机、状态码、请求/响应头与响应体内容构建搜索索引（`useMemo` 缓存）。`capture-mask.ts` 的 `maskBody` 对 JSON、表单与常见键值文本中的敏感字段脱敏；`createCaptureEntry`、`buildHar` 与 `parseHar` 均对 URL、请求/响应头、Cookie 值及请求/响应体脱敏。`har.ts` 的 `buildHar` / `harJson` 将记录转换为 HAR 1.2（含 queryString、cookies、postData、响应 content、timings，失败请求 status 为 0 并附 `_error`），支持导出 `.har` 与原有 JSON；`parseHar` 读取 HAR 文件并回放为抓包记录（校验方法与 URL、最多 100 条、跳过无效条目）。导入 cURL、原始报文与回放抓包会通过 `stripClientManagedHeaders` 过滤 `Host/Connection/Content-Length/Transfer-Encoding` 等由客户端管理的请求头，`buildRequest` 同样过滤并提示用户。`collection.ts` 提供我的集合的 JSON 导出/导入（`exportSavedRequests` / `parseSavedRequests`，校验并脱敏、最多 100 条，导入超限时保留已有数据并提示跳过数量），界面支持搜索、重命名与导入导出。请求历史保存脱敏后的 URL。
- **测试数据持久化**：`testing_storage.rs` 暴露 `get_testing_data` 与 `save_testing_section`，允许 `cases` / `reports` / `benchmarks` / `saved_requests` / `request_history` / `environments` / `cookies` 七个分区，写入现有 `settings` 表的 `testing.<section>` 键并限制单分区 16 MiB；读取时跳过损坏分区，避免单个分区异常阻塞全部恢复。前端 `testing-storage.ts` 在内存中维护各分区快照，`main.tsx` 在挂载 React 前调用 `hydrateTestingStorage`，从后端直接加载到内存（localStorage 仅作尽力写入的镜像缓存，配额不足不影响读取），并把仅存在于旧版 localStorage 的分区迁移到后端。`writeTestingSection` 更新内存、尽力写入 localStorage，并在 Tauri 下按分区串行写入后端且返回 `Promise<boolean>`；用例、报告、压测历史、集合与环境的保存操作会等待结果，后端超限或失败时提示错误而不是显示成功。`readTestingSection` 在启动恢复后优先返回内存中的后端数据，`readCases()` 等同步读取保持 Agent 等同步调用方兼容。
- **多环境与 Cookie Jar**：`environments.ts` 定义 `EnvironmentState`（`activeId` 与最多 20 个环境，每个环境最多 50 个变量），`readEnvironments` / `normalizeEnvironmentState` 容错读取并保留已存储的超限变量不再静默截断，`exportEnvironments` / `parseEnvironments` 严格校验导入导出文件；`TestingPage` 与 `CasesWorkspace` 保存环境变量时校验不超过 50 项，`TestingPage` 以 `environmentRef` 保存最新状态并在 `execute` 中按环境变量解析草稿。`cookies.ts` 维护 `StoredCookie`（域名、路径、过期时间、Secure、HttpOnly、hostOnly），`applySetCookies` 解析 `Set-Cookie` 的 `Domain` / `Path` / `Max-Age` / `Expires` / `Secure` / `HttpOnly` 并拒绝跨域、单标签域名、非法 IP、常见多级公共后缀（如 `co.uk`）与共享托管后缀（如 `github.io`）Domain；`cookieHeaderFor` 按 host-only/域匹配、路径前缀、过期与 Secure 策略生成 Cookie 头；`mergeCookies` 将 Jar Cookie 合并进请求且不覆盖显式同名 Cookie；`collectSetCookies` 在响应后更新 Jar 并持久化。目标压测与 Agent 运行用例在构造请求时同样通过 `mergeCookies` 携带 Jar Cookie；目标压测不写回响应 Cookie，Agent 运行用例会收集 `Set-Cookie` 更新 Jar。
- **变量提取与数据驱动**：`extractions.ts` 定义 `Extraction`（JSON 路径 / 正则 / 响应头）与 `applyExtractions`，`ExtractionEditor.tsx` 提供编辑；`runSavedCases` 在用例响应后应用提取，顺序运行写回当前环境（非数据驱动），提取结果写入 `CaseResult.extractions`。`data-driven.ts` 提供 RFC 风格 CSV 解析（支持引号、转义与换行、BOM）与 JSON 对象数组 / `{ rows }` 解析，限制 200 行、50 列并校验变量名，单次运行总数（用例数 × 数据行数）限制为 2000；数据驱动运行时 `runSavedCases` 对每行数据以 `{ ...当前环境变量, ...row }` 执行当前筛选用例，结果记录 `caseId`、`dataRow` 与脱敏后的 `data`（`maskDataRow` 对凭据类变量替换为 `••••••••`），报告 `dataRows` 记录数据行数；界面、HTML 与 JSON 导出（`sanitizeReport` 兼容旧报告）均对敏感变量值脱敏。

### 4.11 Docker 容器管理

`pages/DockerPage.tsx` 通过顶部 `概览 / 项目 / 容器 / 镜像 / 网络 / 卷 / 日志 / 事件` 子视图组织，视图切换由 `AppShell.tsx` 的 `dockerView` 状态承载并支持 Agent `navigate` 的 `docker` 子视图；组件位于 `features/docker/`：

- `docker-api.ts` 汇集全部 Docker IPC 类型与 `dockerApi` 调用；`utils.ts` 提供容器名称/状态、时间与错误格式化。
- `DockerPage.tsx` 顶部显示连接状态（共享 `["docker", "overview"]` 查询并每 15 秒复核）；`DockerOverview.tsx` 展示概览卡片、容器状态分布条、引擎信息与独立的磁盘占用查询（加载与失败状态单独展示、可重试）；`ContainersView.tsx` 维护容器列表筛选、操作与删除确认，并切换到 `ContainerDetail.tsx`。详情页包含概览（inspect 数据与脱敏环境变量）、日志（复用 `ContainerLogs.tsx`）、监控（`docker_container_stats` 每 2.5 秒轮询，仅运行中容器启用）与终端（`DockerTerminal.tsx` 保持挂载、通过 `docker_terminal_open` 与 `terminal_*` 会话交互，支持 Shell 修改、字体缩放、复制与断开）。
- `DockerProjects.tsx` 实现项目环境视图：`groupDockerProjects` 按容器的 `composeProject`/`composeService` 聚合项目并记录工作目录与 Compose 文件；项目镜像按容器镜像 ID 或标签匹配 `images` 列表，数据卷与网络按 `composeProject` 标签匹配（标签缺失时兼容 `<项目名>_` 名称前缀）。支持搜索、折叠、项目级启动/停止/重启（`Promise.allSettled` 汇总失败数量与首个错误）、容器级启停/重启、项目日志弹窗（复用 `ContainerLogs.tsx`，可在项目内切换容器，随 `groupsById` 实时数据刷新选择项）以及通过 `DockerPage` 的 `focusedContainerId` 直接打开容器详情；资源查询加载期间各资源区显示同步状态；未归入项目的容器显示为「未分组容器」，无项目时提示执行 `docker compose up -d`。`run_docker_compose` 在项目工作目录中执行 `docker compose up --detach / down / logs / ps`：项目名与文件路径先经 `validate_compose_project`（仅小写字母、数字、连字符与下划线）与 `validate_compose_file` 校验，全局选项 `--project-name` 与 `--file` 置于子命令之前（CLI 要求），WSL 模式下工作目录与文件路径转换为 `/mnt/<盘符>/...` 并以 `sh -s` + stdin 脚本执行，输出经 `read_build_pipe` 实时回传并可取消；`DockerState.compose` 保证同一时间只运行一个 Compose 任务，`wsl_prepare_script` 在缺少插件时通过 apt 安装 `docker-compose-v2`。视图复用 `["docker", "containers" | "images" | "volumes" | "networks"]` 查询，因此 Docker Events 会使项目内容自动刷新。
- `ContainerLogs.tsx` 使用 `startLogs/readLogs/stopLogs` 轮询日志流（约 320 ms 间隔），支持 200/500/1000 行切换、搜索与匹配行高亮、仅显示匹配、暂停/继续（暂停时后端继续缓冲）、自动滚动、复制、导出 `.log` 与重新读取；日志弹窗、详情页与独立日志视图复用该组件。
- `DockerImages.tsx` 提供镜像列表、搜索、拉取（监听 `docker-pull-progress` 事件显示进度，可取消）、构建（使用 `@tauri-apps/plugin-dialog` 选择上下文目录，监听 `docker-build-progress` 实时追加输出，可取消）与删除；`DockerNetworks.tsx`、`DockerVolumes.tsx` 提供列表、搜索、新建与删除确认；- `DockerSettingsModal.tsx` 读取 `get_docker_preferences`、展示概览中的当前连接，提供 WSL 虚拟环境（默认）/ 自动 / 自定义端点三种模式、WSL 发行版选择（`list_wsl_distros`）与虚拟环境状态（`get_wsl_docker_status`），并通过 `control_wsl_docker` 执行初始化并启动、重启引擎与两步确认停止引擎（设置保存后通知 `DockerPage` 递增事件订阅 epoch）。
- `useDockerEvents.ts` 在 Docker 页面可见时启动事件订阅，监听 `docker-event` 并按类型防抖（约 280 ms）失效对应查询前缀（容器事件刷新 containers/overview/inspect/stats；镜像事件刷新 images/overview/disk-usage；网络与卷事件刷新各自列表及关联查询），避免对 `system/df` 等慢查询做无差别刷新；事件本身累积在 `docker-event-store.ts`（模块级 store，保留最近 200 条），由 `useDockerEventFeed` 通过 `useSyncExternalStore` 订阅，因此推送事件不会重渲染整个 Docker 页面；页面隐藏或卸载时停止事件流。
- `DockerTerminal.tsx` 由 `ContainerDetail.tsx` 通过 `React.lazy` + `Suspense` 按需加载，xterm 相关 JS/CSS 从主包拆分；日志行使用 `content-visibility: auto` 降低长日志重绘开销，后端长轮询让前端无需固定间隔轮询 IPC。
- 页面顶部 **刷新** 通过 `useIsFetching` 显示活动状态并失效 `["docker"]` 查询前缀；各列表在页面不可见时停止轮询与事件订阅。

## 5. 数据与安全边界

- CSP 在 `tauri.conf.json` 中配置，前端不依赖远程脚本。
- CSP 显式允许 `worker-src 'self' blob:`，以满足 Monaco 编辑器等 WebView 内部 Worker 的需求。
- 数据库凭据与 AI API Key 只从 Rust 层访问，通过系统凭据管理器保存，不返回浏览器，也不写入 `ybox.db`；AI 凭据按服务商和补全地址区分，切换地址后会清理旧条目。
- 前端确认提示用于降低误操作风险，真正的只读限制仍在后端执行。
- 表名、字段名等标识符通过数据库对应引用方式处理；行值写入使用 SQLx 绑定参数。
- `http_tools.rs` 的 API 请求默认允许访问本机与内网（可在请求设置中取消勾选以拦截），仍阻止组播、链路本地等保留地址；运维的网页/证书检查默认禁止访问本机、内网和保留地址，只有用户显式允许时才可访问内网。两者都会固定已验证地址、禁止重定向以防 DNS 重绑定。
- `operations.rs` 的 SSH/SFTP/诊断命令与 `docker.rs` 的 Docker 命令只接受经过校验的参数和固定脚本，拒绝选项注入、控制字符、路径穿越与通配符；Docker 默认连接 WSL2 Ubuntu 中的独立 Docker Engine（dockerd 仅监听 WSL 回环 `127.0.0.1:23750` 与本机 Unix Socket，不暴露远程 TCP），也支持自定义命名管道/Unix Socket，inspect 返回前会脱敏敏感环境变量，Agent 对容器启停/删除与镜像写操作需用户确认。WSL 准备脚本通过 stdin 传入且限制发行版名称字符，避免命令注入。
- 数据导出在 Rust 内累积结果，设有 100,000 行上限，不是面向超大数据集的流式架构。
- AI 文本请求只在用户主动发送时发生，外发范围：普通对话为对话文本与节选的最近上下文；Agent 模式还包括工具返回结果，例如当前页面/连接/标签/偏好摘要（不含密码与 API Key）、表名、字段、SQL 语句、SQL 结果（每次最多 20 行）、HTTP/运维/工具箱查询结果和本机只读诊断结果。点击语音输入停止录音后，录制的 16kHz 单声道 WAV 音频会发送给当前 AI 服务商转写。执行记录不会发送给 AI 服务。
- 当前没有遥测、自动更新或云同步代码。

## 6. 目录与扩展点

新增数据库能力时，通常按以下顺序修改：

1. `src-tauri/src/core/models.rs`：新增领域结构。
2. `src-tauri/src/db/commands.rs`：暴露 IPC 命令。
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

前端使用 Vitest 运行单元测试，覆盖 Agent 循环、上下文裁剪、SQL 工具、数据库树、行编辑对话框、首页与主题同步等场景；后端测试覆盖 SQL 解析与只读分类、DDL 生成、导出限制、凭据回滚、存储锁异常、HTTP 地址限制与 SQLite 真实读写流程。MySQL 8.0.45 已完成只读冒烟测试；更完整的 MySQL 写入矩阵和 PostgreSQL 真实服务器集成测试仍是下一阶段的重要质量工作。部分需要外部数据库夹具的 Rust 测试默认标记为 `ignored`。

## 8. 已知架构限制

- `AnyPool` 屏蔽了连接差异，但各数据库的元数据、类型解码和 SQL 方言仍存在分支，不能假设完全同质。
- 普通多语句执行仍逐条发送、缺少整体事务；显式事务语句会整批提交并在同一连接执行。取消和超时只停止客户端等待，不能保证服务器端语句已经停止或没有产生副作用。
- 活动数据库是连接级状态。同一连接的多个数据库标签页共享连接池，未限定库名的 SQL 可能使用当前活动库而非标签页历史数据库。
- 计划中的数据库类型、SSH 隧道和 SQL 工作区自然语言入口没有可用实现，不应仅凭界面入口判断能力已交付；自然语言操作目前仅通过 AI 面板的 Agent 模式提供，可操控页面、连接、工作区、偏好与部分运维/工具箱能力，但仍受 12 步、20 行回传、单次 SQL 单目标、只读连接保护与确认机制约束。
- 大型表导出和 SQL 结果均在内存中处理，需通过上限和筛选控制规模。
- SQLite 元数据不提供列注释，DDL 中的 SQL 注释可能显示在 DDL 文本中，但不会解析成列注释。
- 浏览器预览无法访问 Tauri 命令，不能作为数据库功能测试环境。
- MySQL 已完成连接、元数据和只读查询冒烟测试，但尚未覆盖写入与完整版本/SSL 矩阵；PostgreSQL 尚未完成真实服务器兼容性回归。生产使用前应单独验证版本、SSL、权限和写入行为。
