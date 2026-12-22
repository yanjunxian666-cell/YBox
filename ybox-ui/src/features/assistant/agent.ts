import { errorMessage } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { api } from "@/services/tauri";
import type { SqlResult } from "@/types/domain";
import { assistantApi, type AssistantConfig } from "./assistant-api";

export interface Target {
  id: string;
  name: string;
  database: string;
  schema: string;
  dialect: string;
  connectedAt: string;
}

export interface AgentConfirmation {
  title: string;
  message: string;
  detail: string;
  confirmText?: string;
}

export interface AgentHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentContext {
  section?: string;
  views?: Record<string, string>;
  target?: { name: string; database: string; schema: string; dialect: string } | null;
}

export interface AgentControl {
  /** Execute a validated app action and return a JSON-serializable result. */
  run: (action: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Resolve the currently active target after app actions such as connecting or switching tabs. */
  getTarget?: () => Target | undefined;
  /** Compact app context included with each model round so fewer state calls are needed. */
  getContext?: () => AgentContext;
  /** Return confirmation metadata when an app action needs explicit user approval. */
  confirmationFor?: (action: string, args: Record<string, unknown>) => AgentConfirmation | null | Promise<AgentConfirmation | null>;
}

export interface AgentRun {
  target?: Target;
  control?: AgentControl;
  signal: AbortSignal;
  /** Lines shown live in the panel; persisted with the reply when the run succeeds. */
  trace: string[];
  log: (line: string) => void;
  refresh: () => void;
  /** Resolve with false to reject an SQL step before it reaches the database. */
  confirmSql?: (sql: string) => Promise<boolean>;
  /** Resolve with false to reject a risky app action before it executes. */
  confirmAction?: (request: AgentConfirmation) => Promise<boolean>;
  /** Live reasoning deltas from the current model round; transient and not persisted. */
  onReasoning?: (delta: string) => void;
}

const MAX_STEPS = 12;
const MAX_STEP_BYTES = 32_000;
const textEncoder = new TextEncoder();

interface Step {
  action: string;
  result: unknown;
}

const commands = new Map([["time", "系统时间"], ["os", "系统版本"], ["memory", "物理内存（KB）"], ["disk", "磁盘空间（字节）"]]);
const controlCharacters = /[\u0000\u202a-\u202e\u2066-\u2069]/u;

export function targetLabel(target?: Target) {
  return target ? [target.name, target.database, target.schema].filter(Boolean).join(" / ") : "未连接数据库";
}

function message(error: unknown) {
  return errorMessage(error);
}

function utf8Bytes(text: string) {
  return textEncoder.encode(text).length;
}

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  let end = Math.max(1, limit);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end) + "…";
}

// Keep oversized tool output as valid JSON so the next model round can still parse it.
function preview(value: unknown, limit = 3000) {
  const text = JSON.stringify(value) ?? "null";
  if (text.length <= limit) return text;
  let keep = Math.max(120, limit - 200);
  let wrapped = JSON.stringify({ truncated: true, total_chars: text.length, preview: clip(text, keep) });
  while (wrapped.length > limit && keep > 120) {
    keep = Math.floor(keep * 0.8);
    wrapped = JSON.stringify({ truncated: true, total_chars: text.length, preview: clip(text, keep) });
  }
  return wrapped;
}

function tracePreview(text: string) {
  return clip(text, 600);
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function parseObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Try another candidate.
  }
  return null;
}

// Accept a single directive object or an array of directives as a whole document.
function parseDirectives(candidate: string): Record<string, unknown>[] | null {
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (Array.isArray(parsed)) {
      const items = parsed.filter((item): item is Record<string, unknown> =>
        !!item && typeof item === "object" && !Array.isArray(item));
      return items.length ? items : null;
    }
    if (parsed && typeof parsed === "object") return [parsed as Record<string, unknown>];
  } catch {
    // Try another candidate.
  }
  return null;
}

// Collect every balanced {...} or [...] block in prose, ignoring braces inside strings.
function balancedSlices(text: string, open: string, close: string) {
  const slices: string[] = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== open) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") inString = true;
      else if (char === open) depth += 1;
      else if (char === close) {
        depth -= 1;
        if (depth === 0) {
          slices.push(text.slice(start, index + 1));
          break;
        }
      }
    }
  }
  return slices;
}

function parseProposals(raw: string): Record<string, unknown>[] {
  const text = raw.trim();
  const unfenced = text.replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
  const attempts = [...new Set([text, unfenced])];
  for (const attempt of attempts) {
    const parsed = parseDirectives(attempt);
    if (parsed) return parsed;
  }
  for (const attempt of attempts) {
    for (const slice of balancedSlices(attempt, "[", "]")) {
      const parsed = parseDirectives(slice);
      if (parsed) return parsed;
    }
    for (const slice of balancedSlices(attempt, "{", "}")) {
      const parsed = parseObject(slice);
      if (parsed) return [parsed];
    }
  }
  throw new Error("模型未返回有效的 Agent 指令，请仅返回一个 JSON 对象或 JSON 数组");
}

function resultText(result: unknown) {
  return typeof result === "string" ? result : JSON.stringify(result) ?? "null";
}

function structuredResult(text: string): unknown {
  if (text.startsWith("错误：")) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// A repeated read-only call reuses the previous payload instead of spending another round trip.
function reusedResult(cached: string) {
  try {
    return JSON.stringify({ cached: true, result: JSON.parse(cached) });
  } catch {
    return JSON.stringify({ cached: true, result: cached });
  }
}

function shrinkResult(result: unknown, max: number): unknown {
  const text = resultText(result);
  if (text.length <= max) return result;
  return { truncated: true, total_chars: text.length, preview: clip(text, Math.max(80, max - 64)) };
}

// Keep older step results small so long runs stay within the backend message limit.
function compactSteps(steps: Step[]) {
  const compact = (scale: number) => steps.map((step, index) => {
    const fromEnd = steps.length - 1 - index;
    const base = fromEnd === 0 ? 3000 : fromEnd <= 2 ? 1200 : 600;
    return {
      action: clip(step.action, 300),
      result: shrinkResult(step.result, Math.max(160, Math.floor(base * scale))),
    };
  });
  if (utf8Bytes(JSON.stringify(steps)) <= MAX_STEP_BYTES) return steps;
  let scaled = compact(1);
  for (let scale = 0.75; utf8Bytes(JSON.stringify(scaled)) > MAX_STEP_BYTES && scale >= 0.25; scale *= 0.75) {
    scaled = compact(scale);
  }
  return scaled;
}

function compactHistory(history: AgentHistoryMessage[]) {
  return history.slice(-10).flatMap((item) => {
    const content = typeof item.content === "string" ? clip(item.content.trim(), 1200) : "";
    if (!content) return [];
    return [{ role: item.role === "assistant" ? "assistant" as const : "user" as const, content }];
  });
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const readOnlyAppActions = new Set([
  "state", "connections.list", "workspace.list", "settings.get",
  "ops.servers", "ops.docker", "ops.docker_overview", "ops.docker_inspect", "ops.docker_stats",
  "ops.docker_images", "ops.docker_networks", "ops.docker_volumes",
  "ops.tunnels", "ip.lookup", "testing.cases.list",
]);

function readSignature(tool: unknown, proposal: Record<string, unknown>) {
  if (tool === "app" && typeof proposal.action === "string" && readOnlyAppActions.has(proposal.action)) {
    return stableStringify(proposal);
  }
  if (tool === "tables" || tool === "columns") {
    return JSON.stringify([tool, typeof proposal.table === "string" ? proposal.table.trim() : proposal.table ?? ""]);
  }
  if (tool === "system") {
    const command = typeof proposal.command === "string" ? proposal.command.trim().toLowerCase() : proposal.command;
    return JSON.stringify([tool, command ?? ""]);
  }
  return "";
}

function redactRow(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) =>
    [name, /password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key/i.test(name) ? "[已脱敏]" : value]));
}

function describe(tool: unknown, args: Record<string, unknown>) {
  if (tool === "app") {
    const action = typeof args.action === "string" ? args.action : "未识别操作";
    if (action === "navigate") return `切换页面 · ${typeof args.section === "string" ? args.section : "?"}`;
    return `应用操作 · ${action}`;
  }
  if (tool === "redis") return `Redis · ${clip(JSON.stringify(args.command) ?? "", 300)}`;
  if (tool === "tables") return "查看表名";
  if (tool === "columns") return typeof args.table === "string" && args.table ? `查看列 · ${clip(args.table, 120)}` : "查看列";
  if (tool === "sql") {
    const sql = typeof args.sql === "string" ? args.sql.trim() : "";
    return sql ? `SQL · ${clip(sql, 300)}` : "SQL";
  }
  if (tool === "system") return typeof args.command === "string" ? `系统诊断 · ${commands.get(args.command) ?? args.command}` : "系统诊断";
  if (tool === "finish") return "结束任务";
  return "未识别的工具";
}

// A changed session cannot be recovered by the model, so it still ends the task.
class SessionEnded extends Error {}
// The user explicitly rejected a risky step; stop the task instead of asking the model to retry.
class SqlRejected extends Error {}
class ActionRejected extends Error {}

async function verifySession(target: Target, signal: AbortSignal) {
  const sessions = await withAbort(api.listSessions(), signal);
  signal.throwIfAborted();
  if (!sessions.some(s => s.connection_id === target.id && s.connected_at === target.connectedAt
    && s.connected_databases.includes(target.database))) throw new SessionEnded("原数据库已断开或重连，请重新发起任务");
}

// Tool mistakes are returned to the model as a normal step so the next round can correct them.
async function runTool(
  tool: unknown,
  args: Record<string, unknown>,
  run: AgentRun,
  executed: Set<string>,
) {
  const { signal, log } = run;
  if (tool === "system") {
    const command = typeof args.command === "string" ? args.command.trim().toLowerCase() : args.command;
    if (typeof command !== "string" || !commands.has(command)) {
      throw new Error(`不支持的系统诊断命令：${String(args.command)}`);
    }
    return preview(await withAbort(invoke<string>("agent_diagnostic", { command }), signal));
  }
  if (tool === "finish") throw new Error("finish 需要提供非空 answer");
  if (tool === "app") {
    const action = typeof args.action === "string" ? args.action.trim() : "";
    if (!action) throw new Error("app 需要 action");
    if (!run.control) throw new Error("当前环境不支持应用操控");
    const { tool: _ignoredTool, ...actionArgs } = args;
    const confirmation = await run.control.confirmationFor?.(action, actionArgs);
    if (confirmation) {
      if (!run.confirmAction) throw new Error("此操作需要用户确认，但当前无法确认");
      if (!(await run.confirmAction(confirmation))) {
        signal.throwIfAborted();
        throw new ActionRejected("已取消该操作，后续操作已停止");
      }
    }
    signal.throwIfAborted();
    const result = await withAbort(run.control.run(action, actionArgs), signal);
    signal.throwIfAborted();
    return preview(result);
  }
  const target = run.control?.getTarget?.() ?? run.target;
  if (!target) throw new Error("当前没有已连接的目标，可先使用 app 工具连接数据库，或改用系统诊断/直接 finish");
  const { id, database, schema, connectedAt } = target;
  if (target.dialect === "redis") {
    if (tool !== "redis" || !Array.isArray(args.command) || !args.command.every(a => typeof a === "string")) {
      throw new Error("请使用 Redis 只读命令数组，或改用 app 工具");
    }
    return preview(await withAbort(invoke("redis_agent_read", { token: connectedAt, args: args.command }), signal));
  }
  await verifySession(target, signal);
  if (tool === "tables") {
    const names = (await withAbort(api.listTables(id, database, schema), signal)).map(t => t.name);
    return preview({ total: names.length, tables: names.slice(0, 200) });
  }
  if (tool === "columns") {
    if (typeof args.table !== "string" || !args.table || args.table.length > 256) {
      throw new Error("columns 需要 1-256 个字符的表名");
    }
    const meta = await withAbort(api.getTableMetadata(id, database, args.table, schema), signal);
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

export async function runAgent(
  config: AssistantConfig,
  task: string,
  run: AgentRun,
  history: AgentHistoryMessage[] = [],
) {
  const { target, signal, log } = run;
  const steps: Step[] = [];
  const executed = new Set<string>();
  const readCache = new Map<string, string>();
  const boundedHistory = compactHistory(history);
  let usedSteps = 0;
  for (let round = 0; round <= MAX_STEPS; round++) {
    if (usedSteps >= MAX_STEPS) throw new Error(`达到 ${MAX_STEPS} 步限制`);
    signal.throwIfAborted();
    const currentTarget = run.control?.getTarget?.() ?? target;
    const context = run.control?.getContext?.() ?? null;
    const content = JSON.stringify({
      task,
      dialect: currentTarget?.dialect ?? null,
      ...(boundedHistory.length ? { history: boundedHistory } : {}),
      context,
      remaining_steps: MAX_STEPS - usedSteps,
      steps: compactSteps(steps),
    });
    const requestId = crypto.randomUUID();
    const cancel = () => { void assistantApi.cancel(requestId).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    let raw: string;
    try {
      raw = await assistantApi.send(
        config,
        [{ role: "user", content }],
        true,
        requestId,
        undefined,
        (delta) => run.onReasoning?.(delta),
      );
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    let proposals: Record<string, unknown>[];
    try {
      proposals = parseProposals(raw);
    } catch (error) {
      usedSteps += 1;
      const action = "解析模型指令";
      log(action);
      const result = `错误：${message(error)}`;
      log(tracePreview(result));
      steps.push({ action, result });
      continue;
    }
    // A round may carry several independent calls; they run in order and share the step budget.
    for (const proposal of proposals) {
      if (typeof proposal.tool === "string") proposal.tool = proposal.tool.trim().toLowerCase();
      if (typeof proposal.action === "string") proposal.action = proposal.action.trim().toLowerCase();
      const { tool, answer } = proposal;
      if (tool === "finish" && typeof answer === "string" && answer.trim()) return answer;
      if (usedSteps >= MAX_STEPS) throw new Error(`达到 ${MAX_STEPS} 步限制`);
      usedSteps += 1;
      const baseAction = describe(tool, proposal);
      const signature = readSignature(tool, proposal);
      const cached = signature ? readCache.get(signature) : undefined;
      const action = cached === undefined ? baseAction : `${baseAction} · 复用上次结果`;
      log(action);
      let result: string;
      if (cached !== undefined) {
        result = reusedResult(cached);
      } else {
        try {
          result = await runTool(tool, proposal, run, executed);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof SessionEnded || error instanceof SqlRejected || error instanceof ActionRejected) throw error;
          result = `错误：${message(error)}`;
        }
        if (!result.startsWith("错误：")) {
          if (signature) readCache.set(signature, result);
          else readCache.clear();
        }
      }
      signal.throwIfAborted();
      log(tracePreview(result));
      steps.push({ action, result: structuredResult(result) });
    }
  }
  throw new Error("Agent 已停止");
}
