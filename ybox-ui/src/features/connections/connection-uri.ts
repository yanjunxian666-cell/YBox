import type { ConnectionInput, DatabaseType } from "@/types/domain";
import { databaseMeta } from "./connection-catalog";

const supportedSchemes = new Set([
  "mysql",
  "mariadb",
  "postgres",
  "postgresql",
  "sqlite",
  "sqlserver",
  "mssql",
  "oracle",
  "mongodb",
  "mongo",
]);

const schemeTypes: Record<string, DatabaseType> = {
  mysql: "mysql",
  mariadb: "mariadb",
  postgres: "postgres",
  postgresql: "postgres",
  sqlite: "sqlite",
  sqlserver: "sqlserver",
  mssql: "sqlserver",
  oracle: "oracle",
  mongodb: "mongodb",
  mongo: "mongodb",
};

function parseNetworkUri(raw: string, databaseType: DatabaseType): ConnectionInput {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("URI 格式无效，请检查地址和转义字符。");
  }
  if (!parsed.hostname) throw new Error("URI 缺少主机地址。");
  const meta = databaseMeta[databaseType];
  const rawPort = parsed.port ? Number(parsed.port) : meta.port;
  if (!rawPort || rawPort < 1 || rawPort > 65535) throw new Error("URI 中的端口无效。");
  const sslParameter = parsed.searchParams.get("ssl-mode") ?? parsed.searchParams.get("sslmode") ?? parsed.searchParams.get("tls");
  const allowedSsl = new Set(["prefer", "disable", "require", "verify-ca", "verify-full"]);
  const sslMode = sslParameter === "disabled" || sslParameter === "false"
    ? "disable"
    : sslParameter === "true"
      ? "require"
      : sslParameter;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  const timeoutParameter = parsed.searchParams.get("connect_timeout") ?? parsed.searchParams.get("connect-timeout") ?? parsed.searchParams.get("serverSelectionTimeoutMS");
  const parsedTimeout = timeoutParameter ? Number.parseInt(timeoutParameter, 10) : Number.NaN;
  const timeout = Number.isFinite(parsedTimeout)
    ? Math.min(120, Math.max(1, parsedTimeout > 1000 ? Math.round(parsedTimeout / 1000) : parsedTimeout))
    : 10;
  return {
    name: database || meta.label,
    group_name: "",
    database_type: databaseType,
    host: parsed.hostname,
    port: rawPort,
    database,
    username: parsed.username ? decodeURIComponent(parsed.username) : meta.user,
    password: parsed.password ? decodeURIComponent(parsed.password) : "",
    ssl_mode: sslMode && allowedSsl.has(sslMode) ? sslMode : "prefer",
    connect_timeout_secs: timeout,
    readonly: parsed.searchParams.get("mode") === "ro" || parsed.searchParams.get("default_transaction_read_only") === "on",
  };
}

function parseSqliteUri(raw: string): ConnectionInput {
  const withoutScheme = raw.replace(/^sqlite:\/\//i, "").replace(/^sqlite:/i, "");
  const pathPart = withoutScheme.split(/[?]/, 1)[0];
  if (!pathPart) throw new Error("SQLite URI 缺少数据库文件路径。");
  let filename = decodeURIComponent(pathPart);
  if (/^\/[A-Za-z]:[\\/]/.test(filename)) filename = filename.slice(1);
  if (filename.startsWith("localhost/")) filename = filename.slice("localhost/".length);
  const query = new URLSearchParams(withoutScheme.includes("?") ? withoutScheme.slice(withoutScheme.indexOf("?") + 1) : "");
  const basename = filename.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "SQLite";
  return {
    name: basename,
    group_name: "",
    database_type: "sqlite",
    database: filename,
    username: "",
    password: "",
    connect_timeout_secs: 10,
    readonly: query.get("mode") === "ro",
  };
}

export function parseConnectionUri(raw: string): ConnectionInput {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("请输入连接 URI。");
  const scheme = trimmed.match(/^([A-Za-z][A-Za-z0-9+.-]*):/)?.[1]?.toLowerCase();
  if (!scheme) throw new Error("无法识别 URI，请使用 mysql://、postgres://、sqlserver://、oracle://、mongodb:// 或 sqlite:// 开头。");
  if (!supportedSchemes.has(scheme)) throw new Error(`暂不支持 ${scheme} 类型的 URI。`);
  const databaseType = schemeTypes[scheme];
  return databaseType === "sqlite" ? parseSqliteUri(trimmed) : parseNetworkUri(trimmed, databaseType);
}
