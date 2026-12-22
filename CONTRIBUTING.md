# 贡献指南

[简体中文](CONTRIBUTING.md) · [English README](README.en.md)

感谢你愿意改进 YBox！提交 Issue 或 Pull Request 前，请先阅读下面的约定。

## 环境准备

- Windows 10/11（64 位），Node.js 20.19+ 或 22.12+，Rust stable 1.94+，Visual Studio Build Tools（使用 C++ 的桌面开发）以及 WebView2 Runtime。
- 在仓库根目录执行 `npm ci && npm ci --prefix ybox-ui` 安装依赖。
- 开发方式、目录说明和构建命令见 [README](README.md)。

## 开发流程

1. 从 `master` 创建功能分支，例如 `feat/sql-export-stream` 或 `fix/docker-polling`。
2. 保持改动聚焦：一个 PR 只解决一个问题，避免顺带重命名无关文件或调整无关格式。
3. 前端代码在 `ybox-ui/`，Rust 后端在 `src-tauri/`；跨前后端的接口改动需要同时更新 TypeScript 类型与 Rust 结构，并为序列化字段补充测试。
4. 数据持久化统一使用 `section-store`（前端）与 `section_store`（Rust），不要在新的模块中直接读写 `localStorage`。
5. 提交前运行完整校验：

```powershell
npm run check
```

该命令依次执行 TypeScript 类型检查、Vitest 前端测试与 Cargo Rust 测试。CI 会在 Windows runner 上运行同一命令。

## 提交信息

提交信息使用 `type(scope): 摘要` 格式，例如：

```text
feat(testing): 支持 JSON Patch 请求体校验
fix(docker): 连接失败时停止自动轮询
refactor(app): 拆分网络检测面板与测速视图
docs: 补充实机测试说明
```

常用类型：`feat`、`fix`、`perf`、`refactor`、`test`、`docs`、`chore`。

## Pull Request 约定

- 在描述中说明改动目的、实现方式和测试结果；涉及界面变化时建议附截图或录屏。
- 不要提交数据库密码、AI API Key、令牌、个人路径或真实业务数据。
- 涉及 MySQL/PostgreSQL/Redis/WSL Docker 或外网请求的改动，请说明实际验证环境；默认测试不依赖这些外部服务。
- 修复 Issue 时请在描述中写 `Fixes #编号`。

## 目录与边界

- `docs/ARCHITECTURE.md`：模块边界、存储模型与扩展入口。
- `docs/USER_GUIDE.md`：面向用户的功能说明。
- `src-tauri/src/`：Tauri 命令、本地 SQLite 存储、数据库/Redis/SSH/Docker/网络/API 测试/AI 等后端能力。
- `ybox-ui/src/`：React 界面；`features/` 按业务模块组织，`services/` 封装 IPC 与本地存储。
- `ybox-live` 相关实机测试通过 `live-tests` feature 启用，见 `.github/workflows/smoke.yml`。

## 行为约定

参与本项目即表示你同意尊重其他贡献者，围绕技术和使用场景进行讨论。发布版本前请确认依赖说明、变更日志和已知限制保持同步。
