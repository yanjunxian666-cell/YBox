import { errorMessage } from "@/lib/utils";
import type { QueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { api } from "@/services/tauri";
import { useWorkspace, type Accent, type SqlIndentSize, type SqlKeywordCase } from "@/stores/workspace";
import { useRedisUi } from "@/stores/redis";
import type { SavedConnection, SessionInfo } from "@/types/domain";
import { redisKey, type Profile as RedisProfile, type Session as RedisSession, type Status as RedisStatus } from "@/features/redis/redis-api";
import type { QrConfig, QrErrorLevel, QrFormat } from "@/features/toolbox/qrcode/QrCodeTool";
import type { SpeedTestNode } from "@/features/toolbox/speed-test/speed-test-api";
import { buildRequest, sendRequest } from "@/features/testing/request/http-client";
import { activeVariables, readEnvironments } from "@/features/testing/request/environments";
import { applyExtractions } from "@/features/testing/assertions/extractions";
import { collectSetCookies, mergeCookies, readCookies } from "@/features/testing/request/cookies";
import { evaluateCase, readCases, resolveDraft, type Environment, type Outcome } from "@/features/testing/cases/test-cases";
import { writeTestingSection } from "@/features/testing/request/testing-storage";
import { readAppSection } from "@/services/app-storage";
import type { AgentConfirmation, AgentContext, AgentControl, Target } from "./agent";

const sections = ["home", "database", "operations", "testing", "docker", "toolbox", "settings"] as const;
const sectionViews: Record<string, readonly string[]> = {
  toolbox: ["qrcode", "speed", "ports", "address"],
  testing: ["request", "inspect", "test", "cases"],
  operations: ["servers", "docker", "deploy", "monitor", "certificates", "tunnels"],
  docker: ["overview", "projects", "containers", "images", "networks", "volumes", "logs", "events"],
  settings: ["appearance", "desktop", "database", "assistant", "about"],
};
const dockerContainerActions = {
  "ops.docker_start": { action: "start", verb: "启动", confirmText: "启动容器" },
  "ops.docker_stop": { action: "stop", verb: "停止", confirmText: "停止容器" },
  "ops.docker_restart": { action: "restart", verb: "重启", confirmText: "重启容器" },
  "ops.docker_remove": { action: "remove", verb: "删除", confirmText: "删除容器" },
} as const;
const accents: readonly Accent[] = ["neutral", "slate", "indigo", "blue", "teal", "green", "amber", "orange", "red", "pink", "purple"];
const pageSizes = [25, 50, 100, 200, 500];
const editorSizes = [12, 13, 14, 15, 16];
const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const safeHttpMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const redisReadCommand = /^(PING|INFO|DBSIZE|GET|TTL|PTTL|TYPE|EXISTS|STRLEN|HLEN|LLEN|SCARD|ZCARD|XLEN|HGET|HEXISTS|LINDEX|SISMEMBER|ZSCORE|[HSZ]?SCAN|[LZX]RANGE)$/i;
const booleanSettings = [
  "showTableComments", "showFieldTypes",
  "editorLineNumbers", "editorHighlightLine", "editorWordWrap", "editorAutoComplete",
] as const;

export interface AgentControlDeps {
  queryClient: QueryClient;
  section: () => string;
  views?: () => Record<string, string>;
  navigate: (section: string, view?: string) => void;
  openSqlConnection: (connection: SavedConnection) => Promise<void>;
  selectSqlDatabase: (connectionId: string, database: string) => Promise<void>;
  disconnectSqlConnection: (connectionId: string) => Promise<void>;
  connectRedisProfile: (profile: RedisProfile) => Promise<void>;
  disconnectRedisProfile: (profile: RedisProfile) => Promise<void>;
  openOverview: () => void;
  openEr: () => void;
  openSql: (initialSql?: string) => void;
  openTable: (table: string, schema?: string) => void;
  openData: (table: string, schema?: string) => void;
  openRedisKey: (key: string) => void;
  updateQrConfig: (patch: Partial<QrConfig>) => void;
  commandSpeed: (action: "start" | "cancel" | "select", node?: SpeedTestNode) => void;
}

function text(value: unknown, name: string, max = 256) {
  if (typeof value !== "string") throw new Error(`${name} 需要字符串`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new Error(`${name} 需要 1-${max} 个字符`);
  return trimmed;
}

function optionalText(value: unknown, name: string, max = 256) {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, name, max);
}

function boolean(value: unknown, name: string) {
  if (typeof value !== "boolean") throw new Error(`${name} 需要布尔值`);
  return value;
}

function integer(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 需要 ${min}-${max} 的整数`);
  }
  return value;
}

function pick<T extends string | number>(value: unknown, name: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error(`${name} 需要以下之一：${allowed.join(", ")}`);
  return value as T;
}

function controlFree(value: string, name: string) {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${name} 不能包含控制字符`);
  return value;
}

function dockerContainerId(value: unknown) {
  const id = controlFree(text(value, "container_id", 64), "container_id");
  if (!/^[a-fA-F0-9]{12,64}$/.test(id)) throw new Error("container_id 需要 12-64 位十六进制字符");
  return id;
}

function settingsSnapshot() {
  const state = useWorkspace.getState();
  return {
    theme: state.theme,
    accent: state.accent,
    navigationPosition: state.navigationPosition,
    navigationCollapsed: state.navigationCollapsed,
    pageSize: state.pageSize,
    queryTimeout: state.queryTimeout,
    defaultReadonly: state.defaultReadonly,
    showTableComments: state.showTableComments,
    showFieldTypes: state.showFieldTypes,
    confirmSqlQuery: state.confirmSqlQuery,
    confirmSqlInsert: state.confirmSqlInsert,
    confirmSqlUpdate: state.confirmSqlUpdate,
    confirmSqlDelete: state.confirmSqlDelete,
    editorFontSize: state.editorFontSize,
    editorLineNumbers: state.editorLineNumbers,
    editorHighlightLine: state.editorHighlightLine,
    editorWordWrap: state.editorWordWrap,
    editorAutoComplete: state.editorAutoComplete,
    formatKeywordCase: state.formatKeywordCase,
    formatIndentSize: state.formatIndentSize,
  };
}

function updateSettings(args: Record<string, unknown>) {
  const allowed = new Set([
    "action", "theme", "accent", "navigationPosition", "navigationCollapsed",
    "pageSize", "queryTimeout", "editorFontSize", "formatKeywordCase", "formatIndentSize",
    ...booleanSettings,
  ]);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) throw new Error(`不支持的设置项：${key}`);
  }
  const state = useWorkspace.getState();
  const patch: Record<string, unknown> = {};
  if (args.theme !== undefined) state.setTheme(pick(args.theme, "theme", ["light", "dark", "system"] as const));
  if (args.accent !== undefined) state.setAccent(pick(args.accent, "accent", accents));
  if (args.navigationPosition !== undefined) state.setNavigationPosition(pick(args.navigationPosition, "navigationPosition", ["side", "top"] as const));
  if (args.navigationCollapsed !== undefined) state.setNavigationCollapsed(boolean(args.navigationCollapsed, "navigationCollapsed"));
  if (args.pageSize !== undefined) patch.pageSize = pick(args.pageSize, "pageSize", pageSizes);
  if (args.queryTimeout !== undefined) patch.queryTimeout = integer(args.queryTimeout, "queryTimeout", 1, 3600);
  if (args.editorFontSize !== undefined) patch.editorFontSize = pick(args.editorFontSize, "editorFontSize", editorSizes);
  if (args.formatKeywordCase !== undefined) patch.formatKeywordCase = pick(args.formatKeywordCase, "formatKeywordCase", ["upper", "lower"] as const) as SqlKeywordCase;
  if (args.formatIndentSize !== undefined) patch.formatIndentSize = pick(args.formatIndentSize, "formatIndentSize", [2, 4] as const) as SqlIndentSize;
  for (const key of booleanSettings) {
    if (args[key] !== undefined) patch[key] = boolean(args[key], key);
  }
  if (Object.keys(patch).length) state.setSettings(patch as Parameters<typeof state.setSettings>[0]);
  return settingsSnapshot();
}

function tabSummary(tab: ReturnType<typeof useWorkspace.getState>["tabs"][number], activeId: string | null) {
  return {
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    connection_id: tab.connectionId,
    database: tab.database,
    schema: tab.schema,
    active: tab.id === activeId,
  };
}

function findTab(args: Record<string, unknown>) {
  const workspace = useWorkspace.getState();
  const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
  const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
  if (!id && !title) throw new Error("需要提供标签 id 或 title");
  const tab = id
    ? workspace.tabs.find((entry) => entry.id === id)
    : workspace.tabs.find((entry) => entry.title === title);
  if (!tab) throw new Error(`未找到标签：${id ?? title}`);
  return tab;
}

async function redisStatus() {
  return invoke<RedisStatus>("redis_status");
}

async function connectionsSnapshot() {
  const [connections, sessions, redis] = await Promise.all([api.listConnections(), api.listSessions(), redisStatus()]);
  return {
    sql: connections.map((connection) => {
      const session = sessions.find((entry) => entry.connection_id === connection.id);
      return {
        id: connection.id,
        name: connection.name,
        type: connection.database_type,
        host: connection.host,
        port: connection.port,
        database: connection.database,
        readonly: connection.readonly,
        connected: Boolean(session),
        active_database: session?.active_database ?? session?.database ?? null,
        connected_databases: session?.connected_databases ?? [],
      };
    }),
    redis: {
      profiles: redis.profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        host: profile.host,
        port: profile.port,
        database: profile.database,
        readonly: profile.readonly,
        tls: profile.tls,
        connected: redis.session?.profile.id === profile.id,
      })),
      session: redis.session ? { profile_id: redis.session.profile.id, name: redis.session.profile.name, database: redis.session.profile.database } : null,
    },
  };
}

function sqlTarget() {
  const workspace = useWorkspace.getState();
  if (!workspace.activeConnectionId || !workspace.database) {
    throw new Error("当前没有活动的 SQL 数据库，请先使用 connections.connect 或 connections.select_database");
  }
  return workspace;
}

interface SavedServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
}

function serverRecords(): unknown[] {
  const raw = readAppSection<unknown>("servers", []);
  return Array.isArray(raw) ? raw : [];
}

function savedServers(): SavedServer[] {
  try {
    return serverRecords().filter((entry) => {
      const server = entry as { protocol?: string };
      return entry && (!server.protocol || server.protocol === "ssh");
    }).slice(0, 100).map((entry) => {
      const server = entry as Partial<SavedServer>;
      return {
        id: String(server.id ?? ""),
        name: String(server.name ?? ""),
        host: String(server.host ?? ""),
        port: Number(server.port ?? 22),
        username: String(server.username ?? ""),
      };
    }).filter((server) => server.id && server.host);
  } catch {
    return [];
  }
}

function requireServer(serverId: string): SavedServer {
  const summary = savedServers().find((entry) => entry.id === serverId);
  if (!summary) throw new Error(`未找到已保存的 SSH 服务器：${serverId}`);
  return (serverRecords().find((entry) => (entry as Partial<SavedServer> | null)?.id === summary.id) as SavedServer | undefined) ?? summary;
}

function findCase(args: Record<string, unknown>) {
  const cases = readCases();
  const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
  const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : undefined;
  if (!id && !name) throw new Error("需要提供测试用例 id 或 name");
  const entry = id ? cases.find((item) => item.id === id) : cases.find((item) => item.name === name);
  if (!entry) throw new Error(`未找到测试用例：${id ?? name}`);
  return entry;
}

function variablesFrom(value: unknown): Environment {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("variables 需要键值对象");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 50) throw new Error("variables 不能超过 50 项");
  const variables: Environment = {};
  for (const [name, item] of entries) {
    if (!/^[A-Za-z_][\w.-]*$/.test(name) || typeof item !== "string" || item.length > 4096) {
      throw new Error("variables 的键或值格式无效");
    }
    variables[name] = item;
  }
  return variables;
}

async function runCase(entry: ReturnType<typeof findCase>, args: Record<string, unknown>) {
  const baseVariables = { ...activeVariables(readEnvironments()), ...variablesFrom(args.variables) };
  const resolved = resolveDraft(entry.draft, baseVariables);
  const request = mergeCookies(buildRequest(resolved), readCookies());
  const outcome: Outcome = await sendRequest(request).then(
    (response) => ({ response }),
    (error) => ({ error: errorMessage(error) }),
  );
  if (outcome.response && outcome.response.headers.some(({ name }) => name.toLowerCase() === "set-cookie")) {
    const nextCookies = collectSetCookies(readCookies(), request.url, outcome.response);
    void writeTestingSection("cookies", nextCookies);
  }
  const result = evaluateCase(entry, outcome);
  if (outcome.response && entry.extractions?.length) {
    result.extractions = applyExtractions(entry.extractions, outcome.response, baseVariables).outcomes;
  }
  return {
    case: entry.name,
    group: entry.group,
    expected_status: entry.expectedStatus,
    expected_text: entry.expectedText,
    result,
    response: outcome.response ? {
      status: outcome.response.status,
      status_text: outcome.response.status_text,
      duration_ms: outcome.response.duration_ms,
      truncated: outcome.response.truncated,
      body: outcome.response.body.slice(0, 2000),
    } : undefined,
    error: outcome.error,
  };
}

async function sendHttp(args: Record<string, unknown>) {
  const method = pick(typeof args.method === "string" ? args.method.toUpperCase() : args.method, "method", httpMethods);
  const url = controlFree(text(args.url, "url", 8192), "url");
  const headers: { name: string; value: string }[] = [];
  if (args.headers !== undefined) {
    if (!args.headers || typeof args.headers !== "object" || Array.isArray(args.headers)) throw new Error("headers 需要键值对象");
    const entries = Object.entries(args.headers as Record<string, unknown>);
    if (entries.length > 40) throw new Error("headers 不能超过 40 项");
    for (const [name, value] of entries) {
      if (!name.trim() || name.length > 128 || /[\u0000-\u001f\u007f]/.test(name) || typeof value !== "string" || value.length > 8192 || /[\r\n]/.test(value)) {
        throw new Error("请求头格式无效");
      }
      headers.push({ name: name.trim(), value });
    }
  }
  if (args.body !== undefined && args.body !== null && typeof args.body !== "string") throw new Error("body 需要字符串");
  const body = typeof args.body === "string" ? args.body : undefined;
  if (body && body.length > 1_048_576) throw new Error("请求体不能超过 1 MiB");
  const timeoutMs = args.timeout_ms === undefined ? 30_000 : integer(args.timeout_ms, "timeout_ms", 1_000, 120_000);
  const response = await invoke<{
    status: number; status_text: string; headers: { name: string; value: string }[];
    body: string; bytes_received: number; truncated: boolean; duration_ms: number;
  }>("send_http_request", {
    request: { url, method, headers, body: body ?? null, body_base64: null, timeout_ms: timeoutMs, allow_private: true },
  });
  return {
    status: response.status,
    status_text: response.status_text,
    duration_ms: response.duration_ms,
    bytes_received: response.bytes_received,
    truncated: response.truncated,
    headers: response.headers.slice(0, 50).map((header) => ({
      name: header.name,
      value: /set-cookie|authorization|token|api[-_]?key/i.test(header.name) ? "[已脱敏]" : header.value,
    })),
    body: response.body.slice(0, 4000),
  };
}

export function createAgentControl(deps: AgentControlDeps): AgentControl {
  const { queryClient } = deps;

  function getTarget(): Target | undefined {
    const workspace = useWorkspace.getState();
    const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId) ?? workspace.tabs[0];
    const redis = queryClient.getQueryData<RedisStatus>(redisKey);
    if (activeTab?.kind === "redis") {
      const session = redis?.session;
      if (!session) return undefined;
      return {
        id: session.profile.id,
        name: session.profile.name,
        database: "DB " + session.profile.database,
        schema: "",
        dialect: "redis",
        connectedAt: session.token,
      };
    }
    const connections = queryClient.getQueryData<SavedConnection[]>(["connections"]) ?? [];
    const sessions = queryClient.getQueryData<SessionInfo[]>(["sessions"]) ?? [];
    const connection = connections.find((entry) => entry.id === workspace.activeConnectionId);
    const session = sessions.find((entry) => entry.connection_id === workspace.activeConnectionId && entry.connected_databases.includes(workspace.database));
    if (!connection || !session || !workspace.database) return undefined;
    return {
      id: connection.id,
      name: connection.name,
      database: workspace.database,
      schema: workspace.schema,
      dialect: session.database_type,
      connectedAt: session.connected_at,
    };
  }

  function getContext(): AgentContext {
    const target = getTarget();
    return {
      section: deps.section(),
      views: deps.views?.() ?? {},
      target: target ? { name: target.name, database: target.database, schema: target.schema, dialect: target.dialect } : null,
    };
  }

  function activeTabInfo() {
    const workspace = useWorkspace.getState();
    const active = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
    return active ? { tab_id: active.id, title: active.title, kind: active.kind } : { tab_id: null, title: null, kind: null };
  }

  async function confirmationFor(action: string, args: Record<string, unknown>): Promise<AgentConfirmation | null> {
    if (action === "connections.create_database") {
      const connectionId = text(args.connection_id, "connection_id", 128);
      const name = controlFree(text(args.name, "name", 128), "name");
      const connections = await api.listConnections().catch(() => [] as SavedConnection[]);
      const connection = connections.find((entry) => entry.id === connectionId);
      if (connection?.database_type === "sqlite") return null;
      const charset = optionalText(args.charset, "charset", 64);
      const collation = optionalText(args.collation, "collation", 64);
      let preview: string;
      if (connection?.database_type === "postgres") {
        preview = `CREATE DATABASE "${name.replaceAll('"', '""')}";`;
      } else {
        let sql = `CREATE DATABASE \`${name.replaceAll("`", "``")}\``;
        if (charset) sql += ` CHARACTER SET ${charset}`;
        if (collation) sql += ` COLLATE ${collation}`;
        preview = `${sql};`;
      }
      return {
        title: "确认创建数据库",
        message: `Agent 请求在连接 ${connection?.name ?? connectionId} 上创建数据库，是否继续？`,
        detail: preview,
        confirmText: "创建数据库",
      };
    }
    if (action === "http.send") {
      const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
      if (safeHttpMethods.has(method)) return null;
      return {
        title: "确认发送 HTTP 请求",
        message: `Agent 请求发送 ${method || "未知方法"} 请求，可能修改远程数据。`,
        detail: `${method} ${typeof args.url === "string" ? args.url : ""}\n${typeof args.body === "string" ? args.body.slice(0, 2000) : ""}`.trim(),
        confirmText: "发送请求",
      };
    }
    if (action === "redis.command") {
      const commandArgs = Array.isArray(args.args) ? args.args : [];
      const commandName = typeof commandArgs[0] === "string" ? commandArgs[0] : "";
      if (!commandName || redisReadCommand.test(commandName)) return null;
      const status = await redisStatus().catch(() => null);
      if (!status?.session || status.session.profile.readonly) return null;
      return {
        title: "确认执行 Redis 写命令",
        message: "Agent 请求执行以下 Redis 写命令，可能修改或删除数据。",
        detail: JSON.stringify(commandArgs),
        confirmText: "执行命令",
      };
    }
    if (action === "connections.delete") {
      const kind = pick(args.kind, "kind", ["sql", "redis"] as const);
      const id = text(args.id, "id", 128);
      if (kind === "sql") {
        const connections = await api.listConnections().catch(() => [] as SavedConnection[]);
        const connection = connections.find((entry) => entry.id === id);
        if (!connection) return null;
        return {
          title: "确认删除连接",
          message: `将从 YBox 中移除“${connection.name}”的连接配置及已保存密码，不会删除数据库中的任何数据。`,
          detail: `${connection.database_type} · ${connection.host ?? ""}${connection.port ? `:${connection.port}` : ""}`,
          confirmText: "删除连接",
        };
      }
      const status = await redisStatus().catch(() => null);
      const profile = status?.profiles.find((entry) => entry.id === id);
      if (!profile) return null;
      return {
        title: "确认删除 Redis 连接",
        message: `将从 YBox 中移除“${profile.name}”的本地配置和凭据，不会删除服务器数据。`,
        detail: `${profile.host}:${profile.port} · DB ${profile.database}`,
        confirmText: "删除连接",
      };
    }
    if (action === "ops.open_session") {
      const server = requireServer(text(args.server_id, "server_id", 128));
      const mode = pick(args.mode, "mode", ["terminal", "files"] as const);
      return {
        title: "确认打开 SSH 会话",
        message: `将使用系统${mode === "files" ? "文件管理器（SFTP）" : "终端（SSH）"}打开服务器 ${server.name}。`,
        detail: `${server.username}@${server.host}:${server.port}`,
        confirmText: "打开会话",
      };
    }
    if (action === "ops.tunnel_start") {
      const server = requireServer(text(args.server_id, "server_id", 128));
      const localPort = integer(args.local_port, "local_port", 1, 65535);
      const targetHost = controlFree(text(args.target_host, "target_host", 255), "target_host");
      const targetPort = integer(args.target_port, "target_port", 1, 65535);
      return {
        title: "确认启动 SSH 隧道",
        message: `将在本机 127.0.0.1:${localPort} 启动到 ${targetHost}:${targetPort} 的转发，是否继续？`,
        detail: `SSH 服务器：${server.name}（${server.username}@${server.host}:${server.port}）\n本地监听：127.0.0.1:${localPort}\n目标地址：${targetHost}:${targetPort}`,
        confirmText: "启动转发",
      };
    }
    if (action in dockerContainerActions) {
      const spec = dockerContainerActions[action as keyof typeof dockerContainerActions];
      const containerId = dockerContainerId(args.container_id);
      return {
        title: `${spec.verb} Docker 容器`,
        message: action === "ops.docker_remove"
          ? `Agent 请求删除 Docker 容器 ${containerId}，删除后容器及其可写层将被移除且无法恢复，是否继续？`
          : `Agent 请求${spec.verb} Docker 容器 ${containerId}，是否继续？`,
        detail: `容器 ID：${containerId}`,
        confirmText: spec.confirmText,
      };
    }
    if (action === "ops.docker_pull") {
      const reference = controlFree(text(args.reference, "reference", 256), "reference");
      return {
        title: "确认拉取 Docker 镜像",
        message: `Agent 请求从镜像仓库拉取 ${reference} 到本机 Docker 引擎。`,
        detail: reference,
        confirmText: "拉取镜像",
      };
    }
    if (action === "ops.docker_remove_image") {
      const image = controlFree(text(args.image, "image", 256), "image");
      return {
        title: "确认删除 Docker 镜像",
        message: `Agent 请求删除 Docker 镜像 ${image}，删除后可能无法恢复。`,
        detail: image,
        confirmText: "删除镜像",
      };
    }
    if (action === "ops.docker_build") {
      const context = controlFree(text(args.context, "context", 4096), "context");
      const tag = optionalText(args.tag, "tag", 256);
      return {
        title: "确认构建 Docker 镜像",
        message: `Agent 请求使用本地目录构建镜像${tag ? `（标签 ${tag}）` : ""}，构建会执行目录中的 Dockerfile。`,
        detail: `上下文：${context}${tag ? `\n标签：${tag}` : ""}`,
        confirmText: "构建镜像",
      };
    }
    if (action === "testing.cases.run") {
      let entry;
      try {
        entry = findCase(args);
      } catch {
        return null;
      }
      const method = entry.draft.method.toUpperCase();
      if (safeHttpMethods.has(method)) return null;
      return {
        title: "确认运行测试用例",
        message: `Agent 请求运行测试用例“${entry.name}”（${method} ${entry.draft.url}），可能修改远程数据。`,
        detail: `${method} ${entry.draft.url}\n${entry.draft.body.slice(0, 2000)}`.trim(),
        confirmText: "运行用例",
      };
    }
    return null;
  }

  async function run(action: string, args: Record<string, unknown>): Promise<unknown> {
    switch (action) {
      case "state": {
        const workspace = useWorkspace.getState();
        const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId) ?? workspace.tabs[0];
        return {
          section: deps.section(),
          views: deps.views?.() ?? {},
          active_connection_id: workspace.activeConnectionId,
          database: workspace.database,
          schema: workspace.schema,
          active_tab: activeTab ? tabSummary(activeTab, workspace.activeTabId) : null,
          tabs: workspace.tabs.map((tab) => tabSummary(tab, workspace.activeTabId)),
          connections: await connectionsSnapshot(),
          preferences: settingsSnapshot(),
        };
      }
      case "navigate": {
        const section = pick(args.section, "section", sections);
        let view: string | undefined;
        if (args.view !== undefined) {
          const allowed = sectionViews[section];
          if (!allowed) throw new Error(`页面 ${section} 不支持 view 参数`);
          view = pick(args.view, "view", allowed);
        }
        deps.navigate(section, view);
        return { section, view: view ?? null };
      }
      case "connections.list":
        return connectionsSnapshot();
      case "connections.connect": {
        const connectionId = text(args.connection_id, "connection_id", 128);
        const connections = await api.listConnections();
        const connection = connections.find((entry) => entry.id === connectionId);
        if (!connection) throw new Error(`未找到连接：${connectionId}`);
        await deps.openSqlConnection(connection);
        return { connected: connection.id, name: connection.name, type: connection.database_type, target: getTarget() ?? null };
      }
      case "connections.disconnect": {
        const connectionId = text(args.connection_id, "connection_id", 128);
        await deps.disconnectSqlConnection(connectionId);
        return { disconnected: connectionId };
      }
      case "connections.select_database": {
        const connectionId = text(args.connection_id, "connection_id", 128);
        const database = controlFree(text(args.database, "database", 256), "database");
        await deps.selectSqlDatabase(connectionId, database);
        return { connection_id: connectionId, database, target: getTarget() ?? null };
      }
      case "connections.redis_connect": {
        const profileId = text(args.profile_id, "profile_id", 128);
        const status = await redisStatus();
        const profile = status.profiles.find((entry) => entry.id === profileId);
        if (!profile) throw new Error(`未找到 Redis 连接：${profileId}`);
        await deps.connectRedisProfile(profile);
        return { connected: profile.id, name: profile.name, database: profile.database, target: getTarget() ?? null };
      }
      case "connections.redis_disconnect": {
        const profileId = text(args.profile_id, "profile_id", 128);
        const status = await redisStatus();
        const profile = status.profiles.find((entry) => entry.id === profileId);
        if (!profile) throw new Error(`未找到 Redis 连接：${profileId}`);
        await deps.disconnectRedisProfile(profile);
        return { disconnected: profileId };
      }
      case "connections.redis_select_db": {
        const database = integer(args.database, "database", 0, 65535);
        const status = await redisStatus();
        if (!status.session) throw new Error("Redis 尚未连接，请先使用 connections.redis_connect");
        const next = await invoke<RedisSession>("redis_select", { token: status.session.token, database });
        queryClient.setQueryData<RedisStatus>(redisKey, (current) => current ? { ...current, session: next } : current);
        useRedisUi.getState().setSelectedKey(null);
        const workspace = useWorkspace.getState();
        const tab = workspace.tabs.find((entry) => entry.kind === "redis" && entry.connectionId === next.profile.id);
        if (tab) workspace.updateTab(tab.id, { database: String(next.profile.database), title: next.profile.name || "Redis" });
        await queryClient.invalidateQueries({ queryKey: redisKey });
        return { database: next.profile.database, profile_id: next.profile.id };
      }
      case "connections.create_database": {
        const connectionId = text(args.connection_id, "connection_id", 128);
        const name = controlFree(text(args.name, "name", 128), "name");
        const charset = optionalText(args.charset, "charset", 64);
        const collation = optionalText(args.collation, "collation", 64);
        await api.createDatabase({ connection_id: connectionId, name, charset, collation });
        await queryClient.invalidateQueries({ queryKey: ["databases", connectionId] });
        return { created: name, connection_id: connectionId };
      }
      case "connections.delete": {
        const kind = pick(args.kind, "kind", ["sql", "redis"] as const);
        const id = text(args.id, "id", 128);
        if (kind === "sql") {
          await api.deleteConnection(id);
          await queryClient.invalidateQueries({ queryKey: ["connections"] });
          await queryClient.invalidateQueries({ queryKey: ["sessions"] });
          const workspace = useWorkspace.getState();
          if (workspace.activeConnectionId === id) workspace.setConnection(null);
          for (const tab of workspace.tabs.filter((entry) => entry.connectionId === id)) {
            useWorkspace.getState().closeTab(tab.id);
          }
          return { deleted: id, kind };
        }
        await invoke("redis_remove", { id });
        const cached = queryClient.getQueryData<RedisStatus>(redisKey);
        if (cached?.session?.profile.id === id) {
          queryClient.setQueryData<RedisStatus>(redisKey, { ...cached, session: null });
        }
        useRedisUi.getState().setSelectedKey(null);
        const workspace = useWorkspace.getState();
        const tab = workspace.tabs.find((entry) => entry.kind === "redis" && entry.connectionId === id);
        if (tab) workspace.closeTab(tab.id);
        await queryClient.invalidateQueries({ queryKey: redisKey });
        return { deleted: id, kind };
      }
      case "workspace.list": {
        const workspace = useWorkspace.getState();
        return { tabs: workspace.tabs.map((tab) => tabSummary(tab, workspace.activeTabId)) };
      }
      case "workspace.open": {
        const kind = pick(args.kind, "kind", ["overview", "er", "sql", "data", "structure", "redis_key"] as const);
        if (kind === "redis_key") {
          if (typeof args.key !== "string" || args.key.length > 4096) throw new Error("key 需要字符串且不超过 4096 个字符");
          controlFree(args.key, "key");
          const status = await redisStatus();
          if (!status.session) throw new Error("Redis 尚未连接，请先使用 connections.redis_connect");
          deps.openRedisKey(args.key);
          return { opened: kind, key: args.key, ...activeTabInfo() };
        }
        sqlTarget();
        if (kind === "overview") deps.openOverview();
        else if (kind === "er") deps.openEr();
        else if (kind === "sql") {
          const initialSql = optionalText(args.initial_sql, "initial_sql", 4000);
          if (initialSql) controlFree(initialSql, "initial_sql");
          deps.openSql(initialSql);
        } else {
          const table = controlFree(text(args.table, "table", 256), "table");
          const schema = optionalText(args.schema, "schema", 256);
          if (kind === "data") deps.openData(table, schema);
          else deps.openTable(table, schema);
          return { opened: kind, table, schema: schema ?? null, ...activeTabInfo() };
        }
        return { opened: kind, ...activeTabInfo() };
      }
      case "workspace.activate": {
        const tab = findTab(args);
        const workspace = useWorkspace.getState();
        if (tab.kind === "redis") {
          workspace.setActiveTab(tab.id);
        } else if (tab.connectionId && tab.database) {
          if (workspace.activeConnectionId !== tab.connectionId || workspace.database !== tab.database) {
            await deps.selectSqlDatabase(tab.connectionId, tab.database);
          }
          useWorkspace.getState().setActiveTab(tab.id);
        } else {
          workspace.setActiveTab(tab.id);
        }
        deps.navigate("database");
        return { activated: tab.id, title: tab.title, kind: tab.kind };
      }
      case "workspace.close": {
        const tab = findTab(args);
        if (tab.kind === "redis") {
          const status = await redisStatus().catch(() => null);
          if (status?.session && status.session.profile.id === tab.connectionId) {
            await invoke("redis_disconnect", { token: status.session.token }).catch(() => undefined);
            await queryClient.invalidateQueries({ queryKey: redisKey });
          }
          useRedisUi.getState().setSelectedKey(null);
        }
        useWorkspace.getState().closeTab(tab.id);
        return { closed: tab.id, title: tab.title };
      }
      case "workspace.set_schema": {
        sqlTarget();
        const schema = controlFree(text(args.schema, "schema", 256), "schema");
        const workspace = useWorkspace.getState();
        workspace.setSchema(schema);
        const active = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
        if (active && active.kind !== "redis" && active.connectionId === workspace.activeConnectionId) {
          workspace.updateTab(active.id, { schema });
        }
        return { schema };
      }
      case "settings.get":
        return settingsSnapshot();
      case "settings.update":
        return updateSettings(args);
      case "http.send":
        return sendHttp(args);
      case "ops.servers":
        return { servers: savedServers() };
      case "ops.docker":
        return { containers: await invoke("list_docker_containers") };
      case "ops.docker_overview":
        return invoke("get_docker_overview");
      case "ops.docker_inspect": {
        const containerId = dockerContainerId(args.container_id);
        return invoke("inspect_docker_container", { containerId });
      }
      case "ops.docker_stats": {
        const containerId = dockerContainerId(args.container_id);
        return invoke("docker_container_stats", { containerId });
      }
      case "ops.docker_logs": {
        const containerId = dockerContainerId(args.container_id);
        const tail = args.tail === undefined ? null : integer(args.tail, "tail", 10, 2000);
        const logs = await invoke<string>("read_docker_logs", { containerId, tail });
        return { container_id: containerId, logs: logs.slice(0, 4000), truncated: logs.length > 4000 };
      }
      case "ops.docker_start":
      case "ops.docker_stop":
      case "ops.docker_restart":
      case "ops.docker_remove": {
        const containerId = dockerContainerId(args.container_id);
        const spec = dockerContainerActions[action as keyof typeof dockerContainerActions];
        await invoke("docker_container_action", { containerId, action: spec.action });
        return { container_id: containerId, action: spec.action };
      }
      case "ops.docker_images":
        return { images: await invoke("list_docker_images") };
      case "ops.docker_pull": {
        const reference = controlFree(text(args.reference, "reference", 256), "reference");
        const result = await invoke<string>("pull_docker_image", { reference });
        return { reference, result };
      }
      case "ops.docker_remove_image": {
        const image = controlFree(text(args.image, "image", 256), "image");
        await invoke("remove_docker_image", { image });
        return { removed: image };
      }
      case "ops.docker_build": {
        const context = controlFree(text(args.context, "context", 4096), "context");
        const dockerfile = optionalText(args.dockerfile, "dockerfile", 512);
        const tag = optionalText(args.tag, "tag", 256);
        const target = optionalText(args.target, "target", 128);
        if (args.build_args !== undefined && (!Array.isArray(args.build_args) || args.build_args.length > 50 || !args.build_args.every((item) => typeof item === "string"))) {
          throw new Error("build_args 需要最多 50 个字符串");
        }
        const buildArgs = (args.build_args as string[] | undefined)?.map((item) => controlFree(item, "build_args")) ?? [];
        const result = await invoke<{ success: boolean; output: string }>("build_docker_image", {
          request: { context, dockerfile, tag, target, buildArgs, noCache: args.no_cache === true },
        });
        return { success: result.success, output: result.output.slice(-3000) };
      }
      case "ops.docker_networks":
        return { networks: await invoke("list_docker_networks") };
      case "ops.docker_volumes":
        return { volumes: await invoke("list_docker_volumes") };
      case "ops.website": {
        const url = controlFree(text(args.url, "url", 2048), "url");
        return invoke("check_website", { url, allowPrivate: false });
      }
      case "ops.certificate": {
        const url = controlFree(text(args.url, "url", 2048), "url");
        return invoke("inspect_certificate", { url });
      }
      case "ops.tunnels":
        return { tunnels: await invoke("list_ssh_tunnels") };
      case "ops.open_session": {
        const server = requireServer(text(args.server_id, "server_id", 128));
        const mode = pick(args.mode, "mode", ["terminal", "files"] as const);
        const remoteDirectory = optionalText(args.remote_directory, "remote_directory", 1024);
        if (remoteDirectory) controlFree(remoteDirectory, "remote_directory");
        await invoke("open_remote_session", { endpoint: server, mode, remoteDirectory });
        return { opened: server.name, mode, remote_directory: remoteDirectory ?? null };
      }
      case "ops.tunnel_start": {
        const server = requireServer(text(args.server_id, "server_id", 128));
        const localPort = integer(args.local_port, "local_port", 1, 65535);
        const targetHost = controlFree(text(args.target_host, "target_host", 255), "target_host");
        const targetPort = integer(args.target_port, "target_port", 1, 65535);
        return invoke("start_ssh_tunnel", { endpoint: server, localPort, targetHost, targetPort });
      }
      case "ops.tunnel_stop": {
        const localPort = integer(args.local_port, "local_port", 1, 65535);
        await invoke("stop_ssh_tunnel", { localPort });
        return { stopped: localPort };
      }
      case "ip.lookup":
        return invoke("lookup_ip_info");
      case "toolbox.qr": {
        const allowed = new Set(["action", "content", "size", "level", "format", "border"]);
        for (const key of Object.keys(args)) {
          if (!allowed.has(key)) throw new Error(`不支持的二维码参数：${key}`);
        }
        const patch: Partial<QrConfig> = {};
        if (args.content !== undefined) {
          if (typeof args.content !== "string" || args.content.length > 4000) throw new Error("content 需要不超过 4000 个字符的字符串");
          patch.content = args.content;
        }
        if (args.size !== undefined) patch.size = pick(args.size, "size", [200, 300, 400, 500]);
        if (args.level !== undefined) patch.level = pick(args.level, "level", ["L", "M", "Q", "H"] as const) as QrErrorLevel;
        if (args.format !== undefined) patch.format = pick(args.format, "format", ["png", "svg"] as const) as QrFormat;
        if (args.border !== undefined) patch.border = integer(args.border, "border", 0, 10);
        deps.updateQrConfig(patch);
        deps.navigate("toolbox", "qrcode");
        return { updated: Object.keys(patch), content_length: patch.content?.length ?? null, note: "已更新二维码设置并切换到二维码页面" };
      }
      case "toolbox.speed": {
        const commandAction = pick(args.action, "action", ["start", "cancel", "select"] as const);
        const node = args.node === undefined ? undefined : pick(args.node, "node", ["domestic", "overseas"] as const) as SpeedTestNode;
        if (commandAction === "select" && !node) throw new Error("select 需要 node（domestic 或 overseas）");
        deps.commandSpeed(commandAction, node);
        deps.navigate("toolbox", "speed");
        return {
          action: commandAction,
          node: node ?? null,
          note: commandAction === "start" ? "测速已在工具箱页面启动，结果会实时显示在页面中" : "已更新工具箱测速页状态",
        };
      }
      case "testing.cases.list":
        return {
          cases: readCases().map((entry) => ({
            id: entry.id,
            name: entry.name,
            group: entry.group,
            method: entry.draft.method,
            url: entry.draft.url,
            expected_status: entry.expectedStatus,
            expected_text: entry.expectedText,
          })),
        };
      case "testing.cases.run":
        return runCase(findCase(args), args);
      case "redis.command": {
        if (!Array.isArray(args.args) || !args.args.length || args.args.length > 128 || !args.args.every((item) => typeof item === "string")) {
          throw new Error("args 需要 1-128 个字符串参数");
        }
        const commandArgs = args.args as string[];
        if (commandArgs.reduce((total, item) => total + item.length, 0) > 65_536) throw new Error("Redis 命令参数过长");
        const status = await redisStatus();
        if (!status.session) throw new Error("Redis 尚未连接，请先使用 connections.redis_connect");
        const write = !redisReadCommand.test(commandArgs[0]);
        if (write && status.session.profile.readonly) throw new Error("只读连接不能执行写命令");
        const result = await invoke("redis_command", { token: status.session.token, args: commandArgs });
        if (write) {
          await queryClient.invalidateQueries({ queryKey: ["redis", status.session.token] });
          await queryClient.invalidateQueries({ queryKey: redisKey });
        }
        return { result };
      }
      default:
        throw new Error(`未识别的应用操作：${action}`);
    }
  }

  return { run, getTarget, getContext, confirmationFor };
}
