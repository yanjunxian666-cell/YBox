import type { ConnectionInput, DatabaseType } from "../../types/domain";

const supportedSchemes = new Set(["mysql", "postgres", "postgresql", "sqlite"]);

function defaultPort(databaseType: DatabaseType): number | undefined {
  return databaseType === "mysql" ? 3306 : databaseType === "postgres" ? 5432 : undefined;
}

function defaultUser(databaseType: DatabaseType): string {
  return databaseType === "mysql" ? "root" : databaseType === "postgres" ? "postgres" : "";
}

function parseNetworkUri(raw: string): ConnectionInput {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("URI 格式无效，请检查地址和转义字符。");
  }
  const databaseType: DatabaseType = parsed.protocol === "mysql:" ? "mysql" : "postgres";
  if (!parsed.hostname) throw new Error("URI 缺少主机地址。");
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`暂不支持 ${parsed.protocol.replace(":", "")} 类型的 URI。`);
  }
  const rawPort = parsed.port ? Number(parsed.port) : defaultPort(databaseType);
  if (!rawPort || rawPort < 1 || rawPort > 65535) throw new Error("URI 中的端口无效。");
  const sslParameter = parsed.searchParams.get("ssl-mode") ?? parsed.searchParams.get("sslmode");
  const allowedSsl = new Set(["prefer", "disable", "require", "verify-ca", "verify-full"]);
  const sslMode = sslParameter === "disabled" ? "disable" : sslParameter;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  const timeoutParameter = parsed.searchParams.get("connect_timeout") ?? parsed.searchParams.get("connect-timeout");
  const parsedTimeout = timeoutParameter ? Number.parseInt(timeoutParameter, 10) : Number.NaN;
  return {
    name: database || (databaseType === "mysql" ? "MySQL" : "PostgreSQL"),
    group_name: "",
    database_type: databaseType,
    host: parsed.hostname,
    port: rawPort,
    database,
    username: parsed.username ? decodeURIComponent(parsed.username) : defaultUser(databaseType),
    password: parsed.password ? decodeURIComponent(parsed.password) : "",
    ssl_mode: sslMode && allowedSsl.has(sslMode) ? sslMode : databaseType === "mysql" ? "prefer" : "prefer",
    connect_timeout_secs: Number.isFinite(parsedTimeout) ? Math.min(120, Math.max(1, parsedTimeout)) : 10,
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
  if (!scheme) throw new Error("无法识别 URI，请使用 mysql://、postgres:// 或 sqlite:// 开头。");
  if (!supportedSchemes.has(scheme)) throw new Error(`暂不支持 ${scheme} 类型的 URI。`);
  return scheme === "sqlite" ? parseSqliteUri(trimmed) : parseNetworkUri(trimmed);
}
