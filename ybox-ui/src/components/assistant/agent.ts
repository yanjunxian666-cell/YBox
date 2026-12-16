import { invoke } from "@tauri-apps/api/core";
import { api } from "../../services/tauri";
import type { SqlResult } from "../../types/domain";
import { assistantApi, type AssistantConfig } from "./assistant-api";

export interface Target {
  id: string;
  name: string;
  database: string;
  schema: string;
  dialect: string;
  connectedAt: string;
}

export interface AgentRun {
  target?: Target;
  signal: AbortSignal;
  /** Lines shown live in the panel; persisted with the reply when the run succeeds. */
  trace: string[];
  log: (line: string) => void;
  refresh: () => void;
  /** Resolve with false to reject an SQL step before it reaches the database. */
  confirmSql?: (sql: string) => Promise<boolean>;
}

interface Step {
  action: string;
  result: string;
}

const commands = new Map([["time", "系统时间"], ["os", "系统版本"], ["memory", "物理内存（KB）"], ["disk", "磁盘空间（字节）"]]);
const controlCharacters = /[\u0000\u202a-\u202e\u2066-\u2069]/u;

export function targetLabel(target?: Target) {
  return target ? [target.name, target.database, target.schema].filter(Boolean).join(" / ") : "未连接数据库";
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function preview(value: unknown) {
  const text = JSON.stringify(value);
  return text.length > 3000 ? text.slice(0, 3000) + "…（已截断）" : text;
}

function redactRow(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) =>
    [name, /password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key/i.test(name) ? "[已脱敏]" : value]));
}

function describe(tool: unknown, table: unknown, command: unknown, sql: unknown) {
  if (tool === "redis") return "Redis · " + JSON.stringify(command);
  if (tool === "tables") return "查看表名";
  if (tool === "columns") return typeof table === "string" && table ? `查看列 · ${table}` : "查看列";
  if (tool === "sql") return typeof sql === "string" && sql.trim() ? `SQL · ${sql}` : "SQL";
  if (tool === "system") return typeof command === "string" ? `系统诊断 · ${commands.get(command) ?? command}` : "系统诊断";
  if (tool === "finish") return "结束任务";
  return "未识别的工具";
}

// A changed session cannot be recovered by the model, so it still ends the task.
class SessionEnded extends Error {}
// The user explicitly rejected an SQL step; stop the task instead of asking the model to retry.
class SqlRejected extends Error {}

async function verifySession(target: Target, signal: AbortSignal) {
  const sessions = await api.listSessions();
  signal.throwIfAborted();
  if (!sessions.some(s => s.connection_id === target.id && s.connected_at === target.connectedAt
    && s.connected_databases.includes(target.database))) throw new SessionEnded("原数据库已断开或重连，请重新发起任务");
}

// Tool mistakes are returned to the model as a normal step so the next round can correct them.
async function runTool(
  tool: unknown,
  args: { table: unknown; command: unknown; sql: unknown },
  run: AgentRun,
  executed: Set<string>,
) {
  const { target, signal, log } = run;
  if (tool === "system") {
    if (typeof args.command !== "string" || !commands.has(args.command)) {
      throw new Error(`不支持的系统诊断命令：${String(args.command)}`);
    }
    return preview(await invoke<string>("agent_diagnostic", { command: args.command }));
  }
  if (tool === "finish") throw new Error("finish 需要提供非空 answer");
  if (!target) throw new Error("当前没有已连接的数据库，可改用系统诊断或直接 finish");
  const { id, database, schema, connectedAt } = target;
  if (target.dialect === "redis") {
    if (tool !== "redis" || !Array.isArray(args.command) || !args.command.every(a => typeof a === "string")) {
      throw new Error("请使用 Redis 只读命令数组");
    }
    return preview(await invoke("redis_agent_read", { token: connectedAt, args: args.command }));
  }
  await verifySession(target, signal);
  if (tool === "tables") {
    const names = (await api.listTables(id, database, schema)).map(t => t.name);
    return preview({ total: names.length, tables: names.slice(0, 200) });
  }
  if (tool === "columns") {
    if (typeof args.table !== "string" || !args.table || args.table.length > 256) {
      throw new Error("columns 需要 1-256 个字符的表名");
    }
    const meta = await api.getTableMetadata(id, database, args.table, schema);
    const columns = meta.columns.map(c => [c.name, c.data_type, c.primary_key]);
    return preview({ total: columns.length, columns: columns.slice(0, 80) });
  }
  if (tool === "sql") {
    const sql = args.sql;
    if (typeof sql !== "string" || !sql.trim() || sql.length > 4000 || controlCharacters.test(sql)) {
      throw new Error("SQL 为空、超过 4000 字符或包含控制字符");
    }
    // Whitespace-only edits are still the same statement.
    const key = sql.replace(/\s+/g, " ").trim();
    if (executed.has(key)) throw new Error("已阻止重复 SQL，请改写语句或直接 finish");
    if (run.confirmSql && !(await run.confirmSql(sql))) {
      signal.throwIfAborted();
      throw new SqlRejected("已取消执行该 SQL，后续操作已停止");
    }
    signal.throwIfAborted();
    const queryId = crypto.randomUUID();
    const cancel = () => { void api.cancelQuery(queryId).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    let data: SqlResult;
    try {
      data = await invoke<SqlResult>("execute_sql", { agentSession: connectedAt, request: {
        connection_id: id, database, schema, sql, query_id: queryId, max_rows: 20, timeout_secs: 20, confirm_unsafe: true,
      } });
    } finally {
      signal.removeEventListener("abort", cancel);
      run.refresh();
    }
    executed.add(key);
    log(`SQL 已完成 · ${data.duration_ms} ms · 影响行数 ${data.affected_rows ?? "未知"}`);
    signal.throwIfAborted();
    return preview({ affected: data.affected_rows, rows: data.rows.slice(0, 20).map(redactRow), truncated: data.truncated });
  }
  throw new Error("未识别的工具或参数");
}

export async function runAgent(config: AssistantConfig, task: string, run: AgentRun) {
  const { target, signal, log } = run;
  const steps: Step[] = [];
  const executed = new Set<string>();
  for (let i = 0; i <= 5; i++) {
    signal.throwIfAborted();
    const content = JSON.stringify({ task, dialect: target?.dialect ?? null, steps });
    const requestId = crypto.randomUUID();
    const cancel = () => { void assistantApi.cancel(requestId).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    let raw: string;
    try {
      raw = await assistantApi.send(config, [{ role: "user", content }], true, requestId);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    let proposal;
    try {
      proposal = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ""));
    } catch {
      throw new Error("模型未返回有效的 Agent 指令，已停止后续操作");
    }
    const { tool, answer, table, command, sql } = proposal ?? {};
    if (tool === "finish" && typeof answer === "string" && answer.trim()) return answer;
    if (i === 5) throw new Error("达到 5 步限制");
    const action = describe(tool, table, command, sql);
    log(action);
    let result: string;
    try {
      result = await runTool(tool, { table, command, sql }, run, executed);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SessionEnded || error instanceof SqlRejected) throw error;
      result = `错误：${message(error)}`;
    }
    signal.throwIfAborted();
    log(result);
    steps.push({ action, result });
  }
  throw new Error("Agent 已停止");
}
