# 更新日志

本项目的版本变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 新增

- 连接向导开放 MariaDB、SQL Server、Oracle、MongoDB，以及 SSH、SSH 隧道、RDP、Telnet 和串口。
- MariaDB 复用 MySQL 协议。SQL Server 使用 TDS，Oracle 使用纯 Rust 驱动，MongoDB 以集合和文档浏览。
- 数据库连接可配置 SSH 本地转发，密码保存在系统凭据管理器。
- 设置「常规与托盘」可选择界面语言（简体中文 / English），选择后立即生效并保存到本地工作区配置；导航、设置、连接向导、数据库浏览、SQL/Redis、Docker、API 测试、运维、工具箱和 AI 助手等界面提供英文文案覆盖。

## [0.1.0] - 2026-12-22

首个公开版本。

### 新增

- **数据库**：MySQL / PostgreSQL / SQLite 连接管理、类型向导与 URI 导入、只读连接、系统凭据存储；数据库树、结构浏览、DDL 查看、可视化建表、字段/索引管理与对象删除；表数据分页、搜索、筛选、排序、列管理、行内编辑、整行编辑、批量删除与风险确认；ER 关系图编辑、布局保存与 PNG/SVG 导出；SQL 工作区（Monaco 编辑器、多标签、历史、格式化、EXPLAIN、结果导出）与结果集导出。
- **Redis**：单机连接、DB/键树浏览、六类数据查看与编辑、TTL 与受限命令。
- **运维**：内置 SSH 终端与 SFTP 文件部署、服务器编辑、SSH 本地端口转发、网页监控、HTTPS 证书检查。
- **Docker 容器管理**：基于 WSL Ubuntu 的虚拟 Docker Engine 自动初始化与连接设置，Docker Compose 项目识别与管理，容器/镜像/网络/卷、实时日志、统计、事件流和容器终端。
- **API 测试**：七种 HTTP 方法、请求体与授权方式、cURL 导入导出、响应查看与状态说明、Cookie Jar、多环境变量、用例与断言、变量提取、数据驱动、抓包调试与本地压测。
- **工具箱**：二维码生成、网络测速（多线路、代理出口识别、历史趋势）、网络检测（DNS/ICMP/TCP/HTTP/TLS/双栈与报告导出）、端口占用清理和地址生成器。
- **AI 助手**：OpenAI 兼容对话、流式输出与推理过程展示、实时语音录入、Agent 应用操控与本机诊断，以及按操作类型控制的 SQL 二次确认。
- **桌面体验**：浅色/深色/跟随系统主题、强调色、顶部或侧边导航、系统托盘与 Windows 登录启动、工作区与偏好持久化。

### 优化

- 应用数据迁移到后端分区存储（服务器、监控、测速与检测历史、SQL 草稿、Agent 模式），前端保留本地镜像并支持多窗口 `storage` 事件同步。
- Docker 连接检查改为并发受控与失败缓存，连接失败时保留已有列表并停止自动轮询；状态栏、侧边栏、运维监控与隧道轮询统一受可见性和前后台状态控制。
- 大数据导出改为后端分块流式写文件，前端通过保存对话框选择路径；表格超过 80 行时启用虚拟滚动。
- 测速与网络检测页面按职责拆分（工具组件、钩子与纯函数），Rust 网络检测模块按协议阶段拆分（类型、目标、DNS、HTTP、TLS、ICMP、探测流程）。
- 统一错误消息格式化与常见 Windows 网络错误码提示，收拢前后端重复的存储与工具函数。

### 结构与质量

- 增加分区存储、导出请求与流式导出、关键 IPC 结构序列化快照、虚拟滚动、错误提示、存储事件同步等测试。
- 增加 GitHub Actions CI（类型检查、前端测试、Rust 测试）以及可选的实机冒烟工作流。
- 使用 MIT 许可证。

[Unreleased]: https://github.com/yanjunxian666-cell/YBox/compare/v0.1.0...master
[0.1.0]: https://github.com/yanjunxian666-cell/YBox/releases/tag/v0.1.0
