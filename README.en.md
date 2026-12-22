<p align="center">
  <img src="src-tauri/icons/icon.png" width="120" height="120" alt="YBox icon" />
</p>

<h1 align="center">YBox</h1>

<p align="center">A local-first desktop workbench for databases, APIs, servers, and Docker</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-b45309?style=flat-square" alt="version 0.1.0" />
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-2563eb?style=flat-square" alt="platform Windows 10/11" />
  <img src="https://img.shields.io/badge/Tauri-2-f97316?style=flat-square" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/UI-React%2019%20%2B%20TS-16a34a?style=flat-square" alt="UI React 19 + TypeScript" />
  <img src="https://img.shields.io/badge/backend-Rust%201.94-7c3aed?style=flat-square" alt="backend Rust 1.94" />
  <img src="https://img.shields.io/badge/data-local%20only-0d9488?style=flat-square" alt="data local only" />
  <a href="https://github.com/yanjunxian666-cell/YBox/actions/workflows/ci.yml"><img src="https://github.com/yanjunxian666-cell/YBox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-9a3412?style=flat-square" alt="license MIT" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

## Contents

[Overview](#overview) · [Features](#features) · [Project Structure](#project-structure) · [Requirements](#windows-requirements) · [Quick Start](#quick-start) · [Development Commands](#development-commands) · [AI Chat and Agent](#ai-chat-and-agent) · [Data and Security](#data-and-security) · [Current Limitations](#current-limitations) · [Roadmap](#roadmap) · [Contributing](#contributing) · [License](#license)

## Overview

YBox is a desktop developer workbench built with Tauri 2, React, and Rust. The Home and Database sections share a connection sidebar: Home shows connection and activity stats, connection cards, quick-create shortcuts, and recent tables and SQL; SQL and Redis open in tabbed workspaces. Other modules cover server operations, Docker container management (through a WSL virtual Docker environment), API testing, local software checks, utilities, and AI chat. The interface can be switched instantly between Simplified Chinese and English. The current version is **0.1.0**.

Database, HTTP, and AI requests are sent from the desktop app to the endpoints you configure. Database passwords, SSH passwords, and AI keys are stored in the operating system credential manager.

## Features

| Module | What's included |
| --- | --- |
| Connections | Two-step type picker, URI import, MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Oracle / MongoDB / Redis, SSH local forwarding, groups, connection testing, read-only flag, system credential storage; SSH, SSH tunnel, RDP, Telnet, and serial entries open the matching Operations editor |
| Database navigation | Lists databases and selects an accessible one automatically; database tree and schema switching, version, object counts, recent visits, and SQL activity; MySQL / MariaDB / PostgreSQL / SQL Server can create databases; MongoDB is browsed as collections and documents |
| Schema browser | Columns, primary keys, indexes, foreign keys, DDL; visual table creation, add column, create index, drop objects |
| Data browser | Paging, full-table search, filters, sorting, hide columns, column resizing, cell details |
| Data editing | Inline cell editing, batch commit/rollback, insert row, row editor, batch delete by primary key, confirmation for risky actions |
| ER diagram | Auto layout, drag, zoom, search, show/hide columns, relationship highlighting, saved layouts, PNG/SVG export |
| SQL workspace | Split Monaco editor, database picker, F5 / Ctrl+Enter, EXPLAIN, draggable divider, history drawer, completion, formatting, result export |
| Export | CSV/JSON export of filtered table results and SQL result sets |
| Local workspace | Light / dark / system theme, configurable accent color, Simplified Chinese / English UI, per-tab connection/database/schema restoration, recent visits, SQL history, and ER layout persistence |
| Operations | Built-in terminal and server editor, SSH and SFTP, SFTP file deployment, website monitoring, certificate checks, SSH local forwarding |
| API testing | Request editor, multiple auth modes, cURL import, highlighted JSON responses, Set-Cookie and timing views, in-app capture, Cookie Jar, environment variables, request history, local test cases, assertions, variable extraction, data-driven runs, and benchmarks |
| Docker | WSL Ubuntu virtual Docker environment (only WSL2 Ubuntu needed, no Docker Desktop): automatically detects Ubuntu and prepares Docker Engine (installs `docker.io` on first connect, configures and starts `dockerd` on the WSL loopback address); connection modes WSL (default) / Auto (WSL or Docker Desktop) / Custom endpoint; engine status, initialize/start/restart/stop; overview, Compose project grouping, container list and details, resource limits, logs, stats, container terminal, images (pull/build/history/tags/prune), networks, volumes, and live events; AI Agent can inspect and operate Docker through controlled tools |
| Toolbox | QR code generator (PNG/SVG); network speed test (proxy egress detection, continuous Ping, traceroute, multi-DNS comparison, quality grading, regional node selection, custom HTTPS endpoints, IPv4/IPv6, median of 3 runs, loaded latency, contracted bandwidth comparison, Tencent Cloud + LibreSpeed or Cloudflare, live charts, stage progress, stage retry, egress detection, local history and export); network check (DNS A/AAAA/CNAME/MX/TXT with TTL and custom DNS, ICMP Ping with jitter, TCP 80/443 and up to 8 custom ports, HTTP/HTTPS details, redirect and TLS certificate chain, dual-stack IPv4/IPv6, timeout/method/Host/SNI/sampling options, diagnostics, history, JSON/Markdown export); free port (filter listening ports and end processes); address generator (US, China, Japan, UK, Canada, Australia, Germany, France, Italy, Spain, Korea, Singapore, Brazil formats, generated locally) |
| AI and desktop settings | OpenAI-compatible chat, live voice input (segmented transcription written into the input box; DeepSeek / OpenAI / Qwen / custom providers), Agent app control (navigation, connections, workspace tabs, preferences, SQL/Redis, HTTP, Docker, Operations, Toolbox) and local diagnostics, AI SQL confirmation, SQL editor and formatting preferences, accent colors, top or side navigation, system tray, and Windows launch at login |

> **Verification scope:** The repository includes a SQLite sample database for the main flows. MySQL 8.0.45 was smoke-tested in the development environment for connection, database listing, object tree, table structure, and read-only SQL; writes, other MySQL versions, and SSL combinations still need verification in target environments. PostgreSQL is implemented but has not been tested against a real server. MariaDB uses the MySQL protocol; SQL Server, Oracle, and MongoDB implement connections, object browsing, data browsing, basic writes, and SSH local forwarding, but have not been tested against real servers yet. Oracle requires a service name; MongoDB is browsed as collections and documents. Docker was verified on Windows + WSL2 Ubuntu 22.04: YBox installed and started Docker Engine 29.1.3 (API 1.52) inside Ubuntu, and verified start/stop/restart, image build and pull inside WSL, container logs, interactive terminal input, Docker Events refresh, and Compose label project detection. Docker Desktop named pipes are kept as an Auto/Custom fallback; macOS/Linux Unix sockets have not been verified in a target environment.

The UI is available in Simplified Chinese and English and can be switched immediately under **Settings → General & Tray → Interface language**. All connection types are available in the wizard; standalone SSH and SFTP are also managed in **Operations**. See the [User Guide](docs/USER_GUIDE.md) (Chinese) for local tool requirements.

## Project Structure

```text
YBox/
├── README.md                                # Chinese README
├── README.en.md                             # English README
├── package.json                             # Tauri CLI and root dev/build/test scripts
├── LICENSE                                  # MIT license
├── CONTRIBUTING.md                          # Contribution guide
├── SECURITY.md                              # Security policy
├── CHANGELOG.md                             # Release notes
├── .github/                                 # CI workflows, issue/PR templates, Dependabot
├── src-tauri/                               # Rust backend and desktop configuration
│   ├── Cargo.toml
│   ├── tauri.conf.json                      # Window, frontend entry, and installer settings
│   └── src/
│       ├── main.rs / lib.rs                 # Desktop entry, storage/session setup, IPC registration
│       ├── core/                            # Error, models, security, storage, desktop integration
│       ├── db/                              # mod, commands, mysql, mysql_rows, postgres, postgres_rows,
│       │                                    # sqlite, sqlserver, oracle, mongo, tunnel, query, ddl, export
│       ├── redis_store/                     # Redis sessions, credentials, commands, tests
│       ├── operations/                      # SSH, SFTP, site checks, certificates, embedded terminal, proxy, serial
│       ├── docker/                          # WSL Docker environment, Engine API, containers/images/networks/volumes/logs
│       ├── network/                         # Diagnostics and speed test: check, live, speed_test, speed_route, ip_info, port_tools
│       ├── testing/                         # API testing, benchmarks, persisted testing data
│       └── assistant/                       # AI config, keys, chat, transcription, Agent tools
├── ybox-ui/                                 # React, TypeScript, Vite frontend
│   └── src/
│       ├── pages/                           # Home, overview, data browser, SQL workspace, Redis, Operations, Testing, Docker, Toolbox, Settings
│       ├── components/                      # layout (AppShell, Sidebar, DatabaseTree, TabBar, Inspector), common, ui
│       ├── features/                        # connections, redis, database, data-browser, sql-workspace, er-diagram,
│       │                                    # assistant, operations, testing, toolbox, docker
│       ├── i18n/                            # Simplified Chinese / English dictionary and UI translation
│       ├── services/tauri.ts                # IPC client
│       ├── stores/                          # workspace, redis, suite state
│       ├── types/domain.ts                  # IPC TypeScript types
│       ├── hooks/                           # theme synchronization
│       ├── lib/utils.ts                     # formatting, class names, identifier quoting
│       └── styles/globals.css               # Global styles and design tokens
├── examples/sample.db                       # SQLite demo database
├── scripts/                                 # Sample database and icon generators
└── docs/
    ├── ARCHITECTURE.md                      # Architecture and module boundaries (Chinese)
    └── USER_GUIDE.md                        # User guide (Chinese)
```

### Finding Code from the UI

| Area | Where to start |
| --- | --- |
| Panel layout and resizing | `AppShell.tsx` lays out panes; `WorkspaceResizeHandle.tsx` handles input; `workspace.ts` persists widths. |
| Connect/disconnect a single database | `DatabaseTree.tsx` triggers actions, `services/tauri.ts` calls IPC, and `db/commands.rs` manages pools through `db/mod.rs`. |
| Browse table rows | `DataBrowser.tsx` builds the request, `db/commands.rs` resolves the database, and `db/mod.rs` runs paged queries. |
| SQL execution | `SqlWorkspace.tsx` submits and shows results, `db/commands.rs` records history, and `db/query.rs` classifies, executes, and cancels queries. |
| API testing | `TestingPage.tsx` composes panels, `features/testing/` manages requests/cases, and `testing/http_tools.rs` sends requests on desktop. |
| Connections and SSH tunnels | `ConnectionDialog.tsx` saves connection settings, `connection-catalog.ts` defines available types, `db/tunnel.rs` manages local forwards, and `operations/sessions.rs` drives OpenSSH. |
| Language and preferences | `i18n/` contains the dictionary and translator; `SettingsPage.tsx` and `workspace.ts` manage preferences. |
| Docker | `DockerPage.tsx` and `features/docker/` manage views; `src-tauri/src/docker/mod.rs` manages the WSL Docker environment and Engine API. |

## Windows Requirements

- Windows 10 or Windows 11, 64-bit.
- [Node.js](https://nodejs.org/) **20.19+** or **22.12+**, with npm.
- [Rust stable](https://rustup.rs/) **1.94+** installed via `rustup`.
- Visual Studio Build Tools with **Desktop development with C++**.
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (usually preinstalled on Windows 11).
- Python 3 only when regenerating the sample database or icons.

```powershell
node --version
npm --version
rustc --version
cargo --version
```

## Quick Start

### 1. Install dependencies

From the repository root:

```powershell
npm install
npm --prefix ybox-ui install
```

Or run `npm run setup` once.

### 2. Start the desktop app

```powershell
npm run tauri dev
```

The first Rust build can take several minutes. `tauri dev` starts the Vite frontend through `beforeDevCommand`, then compiles and opens the desktop window.

To preview the frontend only:

```powershell
npm run dev
```

Browser preview can show empty states and layout, but **cannot connect to databases**. Connections, schema loading, and SQL execution require the Tauri desktop app.

### 3. Open the sample database

1. Click **New connection** in the YBox sidebar.
2. Choose **SQLite** in the New connection dialog and click **Next**.
3. Enter `YBox Sample` as the connection name, click **Browse** next to Database file, and select `examples/sample.db`.
4. Leave **Read-only connection** off for a first run, or enable it under Advanced options to browse only.
5. Click **Test connection**, then **Save & connect** once it succeeds.

The sample database contains 80 users, 48 products, 240 orders, and 600 order items, enough to try paging, filters, sorting, ER diagrams, and SQL. Amounts are stored in cents to avoid floating-point errors.

### 4. Connection wizard and database switching

- The type grid supports search and lists MySQL, MariaDB, PostgreSQL, SQL Server, Oracle, SQLite, MongoDB, Redis, plus SSH, SSH tunnel, RDP, Telnet, and serial. Server types open their matching editor in **Operations**.
- **Import connection from URI** accepts `mysql://`, `mariadb://`, `postgres://`/`postgresql://`, `sqlserver://`/`mssql://`, `oracle://`, `mongodb://`/`mongo://`, `sqlite://`, `redis://`, and `rediss://`. URIs are parsed into the form only and are not saved separately; they may contain passwords, so avoid sharing screenshots or raw URIs.
- For MySQL/MariaDB/PostgreSQL/SQL Server, the default database is optional. Oracle expects a service name, and MongoDB accepts a default/auth database. When left empty, YBox connects first and lets you pick a database from the sidebar; SQLite uses the file's `main` database. Database connections can enable SSH local forwarding on the SSH tab.
- Both the sidebar tree and SQL workspace can switch the active database. A switch creates a new pool and replaces the previous one only after connecting successfully. Switching is blocked while a SQL query is running.
- Workspace tabs remember their connection, database, and schema context. The active database is connection-level state; confirm the target before running SQL without a database qualifier.

### 5. Build and test

```powershell
# Frontend type check
npm run typecheck

# Frontend unit tests (Vitest)
npm run test:ui

# Rust unit tests
npm test

# Live integration tests (require MySQL/PostgreSQL/Redis/Docker/network)
cargo test --manifest-path src-tauri/Cargo.toml --features live-tests

# Full check (typecheck + frontend tests + Rust tests)
npm run check

# Build the Windows NSIS installer
npm run build
```

Build artifacts are written to `src-tauri/target/release/bundle/nsis/`. The current Windows bundle target in `tauri.conf.json` is NSIS; macOS icon assets exist but signing and release are not configured.

GitHub Actions runs `npm run check` on pushes and pull requests. Live smoke tests that need WSL Docker, MySQL, Redis, or network access run manually through `.github/workflows/smoke.yml` on a self-hosted Windows runner with the `live-tests` feature.

## Development Commands

```powershell
npm run setup              # Install root and frontend dependencies
npm run tauri dev          # Desktop development mode
npm run tauri build        # Run the Tauri build only
npm run dev                # Frontend Vite only
npm run typecheck          # Strict TypeScript check
npm run test:ui            # Vitest unit tests
npm test                   # Cargo unit tests
npm run check              # typecheck + test:ui + test
npm run sample:db          # Regenerate the sample database
npm run icons              # Regenerate Tauri icons
```

If you change the sample database generator, update `scripts/generate_sample_db.py`. The script overwrites its target file.

## AI Chat and Agent

The AI panel on the right of the workspace supports chat and Agent modes with the same OpenAI-compatible configuration (provider, base URL, model, and API key, set in Settings).

- **Chat mode** sends only conversation text and a trimmed recent context. The model cannot read the workspace, databases, or local state. Replies support streaming, reasoning display, and Markdown rendering (headings, lists, quotes, tables, code blocks, and copyable links). You can copy a reply or regenerate the last one, and stop generation while keeping partial output.
- **Input box** shows the active connection and database, a **Chat / Agent · Auto** toggle (saved locally), a **Voice** button (live recording is transcribed at pauses or roughly every 5 seconds into the input cursor, flushed on stop, up to about 120 seconds, and sent to the configured AI provider), a searchable model picker with manual model ID entry and reasoning effort, and a send button. `Enter` sends and `Shift+Enter` inserts a newline; suggested prompts in the empty state send immediately when clicked. Sent user messages can be edited to regenerate later replies.
- **Agent mode** lets the model call tools step by step within the task: inspect the current page/connection/tabs/preferences, navigate views, list/connect/disconnect/delete SQL and Redis connections, switch databases or Redis DBs, create databases, switch schemas, open/activate/close tabs, update appearance/editor/format preferences, configure QR codes, pick speed test nodes and start/stop tests, send HTTP requests, run saved API cases, inspect SSH servers/Docker containers and logs/website and certificate status/SSH tunnels, open SSH or SFTP sessions, start/stop forwards, look up public IP, run Redis commands, list tables, inspect columns, execute single SQL statements, and read local read-only diagnostics before returning a summary.
- Agent runs at most 12 steps and returns at most 20 SQL rows per query. Duplicate SQL after whitespace normalization and repeated read-only operations are blocked. The active target is used after connection or database switches.
- Agent follow-ups include recent conversation text only (roles and content, without reasoning or step records). When the provider streams reasoning, the current round's thinking appears live above the step log. The model prefers native function calls; providers that reject tools fall back to JSON text. Invalid directives are returned as an error step so the model can correct them within the remaining steps. Successful tool results stay structured, and read-only calls are not repeated until a later write or navigation.
- Tool errors are returned to the model as a step result. Database session changes, disconnects, or rejected confirmations stop the task.
- Agent SQL goes through the normal execution path: read-only connections stay read-only, writes actually run, and there is no automatic rollback. **Settings → Database → AI SQL confirmation** controls confirmation for queries, inserts, updates, and deletes separately (writes default on, queries off); schema changes, multi-statement writes, and unrecognized statements always require confirmation.
- Creating databases, deleting connections, non-safe HTTP methods/test cases, Redis writes, opening SSH sessions, and starting SSH tunnels show separate confirmation dialogs. The Agent cannot change AI SQL confirmation switches, default read-only, or credential settings. API HTTP requests may access localhost/private networks by default (toggle in request settings); website and certificate checks block private addresses by default.
- **Stop remaining actions** cancels the in-flight model request and running SQL without rolling back completed changes.
- Step records are saved next to each reply and remain expandable when revisiting the conversation.
- AI HTTP errors include the provider's reason when available (for example insufficient balance, missing model, or context too long, up to 200 characters).

## Data and Security

- Connection metadata, SQL history, recent visits, ER layouts, workspace snapshots, and preferences are stored locally in `ybox.db` in the app data directory (`%APPDATA%\com.ybox.desktop\ybox.db` on Windows).
- Workspace snapshots record each tab's connection, database, and schema. Startup restores tabs without connecting automatically; double-click a connection, use the card button, or click **Connect to this database** on a tab to actually connect. Disconnecting closes pools immediately.
- Database passwords and SSH passwords are stored in the OS credential manager under the `com.ybox.desktop` service, never in the connection table or returned by IPC.
- URI import does not write the raw URI into the connection config; parsed passwords go to the credential manager after saving. SSH passwords enabled in a connection use the credential manager too.
- **Read-only connections are enforced by the backend**, not just a UI switch. SQLite opens the file read-only; use least-privilege database accounts as a second layer for MySQL/PostgreSQL and the other engines.
- Modifying SQL and deletes require confirmation by default (configurable per type in Settings; schema changes, multi-statement writes, and unrecognized statements always require confirmation). YBox is not a sandbox; confirmed statements run for real and deletes usually cannot be undone.
- AI API keys are stored in the OS credential manager under the `com.ybox.assistant` service and never written to `ybox.db` or sent back in chat history.
- AI text requests occur only when you send them: chat sends conversation text and trimmed recent context; Agent mode also sends recent conversation text and tool results including current UI/connection/preferences summaries (without passwords or API keys), table names, columns, SQL, results (at most 20 rows per query), HTTP/Operations/Toolbox results, and read-only local diagnostics. Live voice input sends segmented WAV audio to the configured provider for transcription.
- SQL history, SQL drafts in `localStorage`, and exported files may contain business data. Do not leave secrets on shared computers or write passwords/tokens into SQL comments.
- `ybox.db` and WebView storage are not additionally encrypted at the application layer; rely on OS accounts, disk encryption, and file permissions.

See the [User Guide](docs/USER_GUIDE.md) (Chinese) for details and [Architecture](docs/ARCHITECTURE.md) (Chinese) for module boundaries.

## Current Limitations

- Redis supports standalone connections, sidebar DB/key browsing, six data types, expiry management, and a restricted command line (INFO for version/key counts; RENAME/FLUSHDB are writable-only with confirmation). Cluster, Sentinel, and binary values are not supported yet.
- MariaDB uses the MySQL protocol. SQL Server, Oracle, and MongoDB implement connections, object browsing, data viewing, and basic writes, but have not been tested against real servers. Oracle cannot create databases through SQL; MongoDB is browsed as collections and documents.
- Database connections can save SSH local forwarding. Standalone SSH, SSH tunnel, RDP, Telnet, and serial connections open their Operations editors from the wizard.
- MySQL has only read-only smoke tests; writes and broader version/SSL combinations still need regression. PostgreSQL has not been tested against a real server.
- Multi-statement SQL runs sequentially **without an automatic transaction wrapper**; earlier statements may already be committed if a later one fails. Explicit transactions must include complete `BEGIN` / `COMMIT` / `ROLLBACK` in one execution; unclosed, nested, or unmatched transaction control is rejected. Stop and timeout stop client waiting and cancel further statements, but do not guarantee server-side cancellation or rollback.
- The SQL workspace edits one draft at a time; **New query** opens a new tab. The AI panel does not read the editor or selection; paste SQL into chat manually.
- Agent can switch connections/databases and control app modules, but each SQL runs against the active target. It cannot read/write credentials, run arbitrary system commands, or change safety confirmation switches. Local diagnostics are fixed read-only items on Windows only. AI chat and step records stay in session memory and are cleared when closing or starting a new chat.
- EXPLAIN is shown as a raw result table, not a visual plan, and accepts one read-only statement only.
- SQL results display up to 1,000 rows; table export is limited to 100,000 rows (filter first).
- Row updates and batch deletes require a complete primary key.
- Default page size and query timeout are configurable in Settings; manual page size on an open page still takes precedence, and SQL result tables show 100 rows per page.
- ER diagrams rely on real foreign keys and do not infer relationships without them.
- The table designer does not visually define foreign keys, composite indexes, or composite primary keys yet; use SQL for those.
- Docker runs a real Docker Engine inside a Windows WSL2 Ubuntu distribution (auto-selected by name or configured in Connection settings; systemd recommended): first connect installs `docker.io` via apt (network required), configures `dockerd` on the Unix socket and WSL loopback `127.0.0.1:23750`, and falls back to a background `dockerd` without systemd. Stopping the engine stops its containers and does not auto-restart; reinitialize/start in Connection settings. Compose projects are grouped by labels and can run `docker compose up/down/logs` in the project directory; creating or editing Compose files, Swarm, Kubernetes, image push, a private registry login UI, and multi-distro management are not supported. Auto/Custom modes can fall back to Docker Desktop named pipes or Unix sockets; TCP remote engines are rejected.
- Migration management, backup schedules, plugins, and cloud sync are not included yet.

## Roadmap

1. Build an automated compatibility matrix against real MySQL 8+ and PostgreSQL 15+ servers.
2. Improve SQL transaction boundaries, server-side cancellation, and streaming results.
3. Expand the table designer for foreign keys, composite indexes, and composite primary keys.
4. Regress against real SQL Server, Oracle, and MongoDB instances; add schema comparison, migration, backup/restore, and import wizards.
5. Improve ER layout algorithms and large-schema rendering performance.
6. Improve macOS/Linux packaging, auto-update, and crash diagnostics.

## Contributing

Issues and pull requests are welcome. Read the [Contribution Guide](CONTRIBUTING.md) (Chinese) before starting. Report security issues privately through the [Security Policy](SECURITY.md) (Chinese). See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

Released under the [MIT License](LICENSE).
