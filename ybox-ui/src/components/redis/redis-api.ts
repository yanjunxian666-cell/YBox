import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { api, isTauri } from "../../services/tauri";

export interface Profile {
  id: string; name: string; host: string; port: number; username: string;
  database: number; readonly: boolean; tls: boolean; hasPassword: boolean;
}
export function parseRedisUri(text: string) {
  try {
    const url = new URL(text.trim());
    if (!["redis:", "rediss:"].includes(url.protocol) || !url.hostname || url.hash || url.search
      || !/^\/?\d*$/.test(url.pathname)) throw Error();
    const database = Number(url.pathname.slice(1) || "0");
    const port = Number(url.port || "6379");
    if (database > 65535 || !port) throw Error();
    const host = decodeURIComponent(url.hostname).replace(/^\[|\]$/g, "");
    const profile: Profile = {
      name: "Redis · " + host, id: "", database, port, host,
      tls: url.protocol === "rediss:", readonly: false, hasPassword: false,
      username: decodeURIComponent(url.username),
    };
    return { profile, password: decodeURIComponent(url.password) };
  } catch {
    throw Error("Redis URI 无效，请使用 redis://[用户名:密码@]主机:端口/数据库编号，TLS 使用 rediss://");
  }
}

export interface Session { token: string; profile: Profile }
export interface Status { profiles: Profile[]; session: Session | null }
export const redisKey = ["redis-status"];
export const agentKey = ["redis-agent-read"];
export const permission = "redis_agent_read";

export function useRedisStatus(enabled = true) {
  return useQuery({
    queryKey: redisKey, queryFn: () => invoke<Status>("redis_status"),
    enabled: enabled && isTauri(), retry: false,
  });
}

export function useRedisPermission(enabled = true) {
  return useQuery({ queryKey: agentKey, queryFn: () => api.getSetting<boolean>(permission), enabled: enabled && isTauri() });
}

export function command<T = string>(token: string, ...args: string[]) {
  return invoke<T>("redis_command", { token, args });
}

export interface RedisInfo {
  version?: string;
  memory?: string;
  clients?: string;
  keyspace: Record<number, number>;
}

export function parseRedisInfo(value: unknown): RedisInfo {
  const info: RedisInfo = { keyspace: {} };
  if (typeof value !== "string") return info;
  for (const raw of value.split(/\r?\n/)) {
    const line = raw.trim();
    const index = line.indexOf(":");
    if (index <= 0) continue;
    const key = line.slice(0, index);
    const content = line.slice(index + 1).trim();
    if (key === "redis_version") info.version = content;
    else if (key === "used_memory_human") info.memory = content;
    else if (key === "connected_clients") info.clients = content;
    else {
      const db = /^db(\d+)$/.exec(key);
      const keys = /keys=(\d+)/.exec(content);
      if (db && keys) info.keyspace[Number(db[1])] = Number(keys[1]);
    }
  }
  return info;
}

export function useRedisInfo(token?: string) {
  return useQuery({
    queryKey: ["redis", token, "info"],
    queryFn: async () => parseRedisInfo(await command(token!, "INFO")),
    enabled: Boolean(token) && isTauri(),
    retry: false,
    staleTime: 5_000,
  });
}

type KeyPage = [string, string[], string?];

export async function findKeys(token: string, pattern: string, cursor: string, signal: AbortSignal): Promise<KeyPage> {
  if (!/[*?\[]/.test(pattern)) {
    signal.throwIfAborted();
    const exists = await command(token, "EXISTS", pattern);
    return ["0", exists === "1" ? [pattern] : []];
  }
  // Sparse patterns can yield many empty replies. Bound work per user request.
  const start = performance.now();
  let skipped = 0;
  for (let i = 0; i < 10; i++) {
    signal.throwIfAborted();
    const [next, keys, binary] = await command<KeyPage>(token, "SCAN", cursor, "MATCH", pattern, "COUNT", "100");
    skipped += Number(binary ?? 0);
    cursor = next;
    if (keys.length || next === "0" || i === 9 || performance.now() - start >= 400) {
      return [next, keys, skipped ? String(skipped) : undefined];
    }
  }
  throw Error("扫描中断");
}

export function parseCommand(text: string): string[] {
  const args: string[] = [];
  let part = "", quote = "", started = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") {
      if (++i === text.length) throw Error("末尾转义符不完整");
      part += ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[text[i]] ?? text[i];
    } else if (quote) {
      if (char === quote) quote = "";
      else part += char;
    } else if (char === "'" || char === '"') quote = char;
    else if (/\s/.test(char)) {
      if (started) args.push(part);
      started = false;
      part = "";
      continue;
    } else part += char;
    started = true;
  }
  if (quote) throw Error("引号未闭合");
  if (started) args.push(part);
  if (!args.length) throw Error("请输入命令");
  return args;
}

export function ttlLabel(ttl: number) {
  if (ttl === -2) return "键已过期或不存在";
  if (ttl === -1) return "永久";
  return ttl + " 秒";
}

export async function readKey(token: string, key: string, cursor: string) {
  const [type, ttl] = await Promise.all([command(token, "TYPE", key), command(token, "TTL", key)]);
  const read = (...args: string[]) => command<string[]>(token, ...args);
  let value: unknown;
  let next = "0";
  if (type === "string") value = await command(token, "GET", key);
  else if (["hash", "set", "zset"].includes(type)) {
    const [offset, entries] = await command<[string, string[]]>(token, type[0].toUpperCase() + "SCAN", key, cursor, "COUNT", "100");
    next = offset;
    value = type === "set" ? entries : pairs(entries);
  } else if (type === "list") {
    const offset = Number(cursor);
    const entries = await read("LRANGE", key, cursor, String(offset + 99));
    value = entries;
    if (entries.length === 100 && Number(await command(token, "LLEN", key)) > offset + 100) next = String(offset + 100);
  } else if (type === "stream") {
    const entries = await command<[string, string[]][]>(token, "XRANGE", key, cursor === "0" ? "-" : cursor, "+", "COUNT", "100");
    value = entries;
    if (entries.length === 100) {
      const [ms, seq] = entries[99][0].split("-");
      next = ms + "-" + (BigInt(seq) + 1n).toString();
    }
  }
  return { type, ttl: Number(ttl), value, next };
}

function pairs(entries: string[]) {
  return Array.from({ length: Math.floor(entries.length / 2) }, (_, i) => entries.slice(i * 2, i * 2 + 2));
}
