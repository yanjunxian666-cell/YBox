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
  status: "ok" | "error";
  result: unknown;
}

interface PreparedCall {
  proposal: Record<string, unknown>;
  tool: unknown;
  signature: string;
  action: string;
  cached?: string;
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
  if (text.startsWith("错误：")) return text.slice(3);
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
      status: step.status,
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

// Actions that change data or the machine and must never be replayed.
const singleShotAppActions = new Set([
  "connections.create_database", "connections.delete",
  "ops.docker_remove", "ops.docker_remove_image", "ops.docker_pull", "ops.docker_build",
  "ops.tunnel_start",
]);

// Only a plain SELECT is treated as a read; anything else may modify data.
export function isReadOnlySql(sql: unknown) {
  if (typeof sql !== "string") return false;
  let text = sql.trimStart();
  for (;;) {
    if (text.startsWith("--")) {
      const end = text.indexOf("\n");
      if (end < 0) return false;
      text = text.slice(end + 1).trimStart();
      continue;
    }
    if (text.startsWith("/*")) {
      const end = text.indexOf("*/");
      if (end < 0) return false;
      text = text.slice(end + 2).trimStart();
      continue;
    }
    break;
  }
  const lowered = text.toLowerCase();
  if (!lowered.startsWith("select")) return false;
  if (/\bfor\s+(update|share)\b/.test(lowered)) return false;
  // A trailing semicolon is fine, several statements are not.
  return !lowered.replace(/;\s*$/, "").includes(";");
}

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
  if (tool === "sql") {
    const sql = typeof proposal.sql === "string" ? proposal.sql : "";
    if (!isReadOnlySql(sql)) return "";
    // Keep the exact statement so string literals never collide.
    return JSON.stringify([tool, sql.trim()]);
  }
  return "";
}

// Reads never change state, so independent calls of one batch can run concurrently.
// SQL stays sequential because every statement may need its own confirmation dialog.
function isParallelSafe(tool: unknown, proposal: Record<string, unknown>) {
  if (typeof tool !== "string") return false;
  if (tool === "tables" || tool === "columns" || tool === "system" || tool === "redis") return true;
  if (tool === "app") {
    const action = typeof proposal.action === "string" ? proposal.action : "";
    return readOnlyAppActions.has(action);
  }
  return false;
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

interface ToolOutcome {
  result: string;
  fatal: Error | null;
}

// The session check is reused for a short while so a run does not re-list sessions on every statement.
const SESSION_TTL_MS = 10_000;

interface SessionGuard {
  key: string;
  checkedAt: number;
}

async function verifySession(target: Target, signal: AbortSignal, guard: SessionGuard) {
  const key = `${target.id}|${target.connectedAt}|${target.database}`;
  if (guard.key === key && Date.now() - guard.checkedAt < SESSION_TTL_MS) return;
  const sessions = await withAbort(api.listSessions(), signal);
  signal.throwIfAborted();
  if (!sessions.some(s => s.connection_id === target.id && s.connected_at === target.connectedAt
    && s.connected_databases.includes(target.database))) throw new SessionEnded("原数据库已断开或重连，请重新发起任务");
  guard.key = key;
  guard.checkedAt = Date.now();
}

// Tool mistakes are returned to the model as a normal step so the next round can correct them.
async function callTool(
  proposal: Record<string, unknown>,
  run: AgentRun,
  executed: Set<string>,
  guard: SessionGuard,
): Promise<ToolOutcome> {
  try {
    return { result: await runTool(proposal.tool, proposal, run, executed, guard), fatal: null };
  } catch (error) {
    if (error instanceof SessionEnded || error instanceof SqlRejected || error instanceof ActionRejected) {
      return { result: "", fatal: error };
    }
    if (run.signal.aborted) return { result: "", fatal: error };
    return { result: `错误：${message(error)}`, fatal: null };
  }
}

function normalizeProposal(proposal: Record<string, unknown>) {
  if (typeof proposal.tool === "string") proposal.tool = proposal.tool.trim().toLowerCase();
  if (typeof proposal.action === "string") proposal.action = proposal.action.trim().toLowerCase();
}

function finishAnswer(proposal: Record<string, unknown>) {
  if (proposal.tool !== "finish") return null;
  return typeof proposal.answer === "string" && proposal.answer.trim() ? proposal.answer : null;
}

interface AgentPayload {
  task: string;
  dialect: string | null;
  history?: AgentHistoryMessage[];
  context: AgentContext | null;
  remaining_steps: number;
  final?: boolean;
  steps: Step[];
}

function buildPayload(payload: AgentPayload) {
  return JSON.stringify({
    task: payload.task,
    dialect: payload.dialect,
    ...(payload.history?.length ? { history: payload.history } : {}),
    context: payload.context,
    remaining_steps: payload.remaining_steps,
    ...(payload.final ? { final: true } : {}),
    steps: compactSteps(payload.steps),
  });
}

// The step budget is gone: ask the model to summarize instead of failing the whole task.
async function finalSummary(
  config: AssistantConfig,
  payload: AgentPayload,
  run: AgentRun,
): Promise<string> {
  const { signal } = run;
  const requestId = crypto.randomUUID();
  const cancel = () => { void assistantApi.cancel(requestId).catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const raw = await assistantApi.send(
      config,
      [{ role: "user", content: buildPayload({ ...payload, remaining_steps: 0, final: true }) }],
      true,
      requestId,
      undefined,
      (delta) => run.onReasoning?.(delta),
    );
    signal.throwIfAborted();
    for (const proposal of parseProposals(raw)) {
      normalizeProposal(proposal);
      const answer = finishAnswer(proposal);
      if (answer) return answer;
    }
  } catch (error) {
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  const last = payload.steps[payload.steps.length - 1];
  const detail = last ? `${last.action}：${clip(resultText(last.result), 200)}` : "无";
  return `已达到 ${MAX_STEPS} 步上限，共完成 ${payload.steps.length} 个操作。最后一步是「${detail}」。可以缩小任务范围后让我继续。`;
}

function prepareCall(proposal: Record<string, unknown>, readCache: Map<string, string>): PreparedCall {
  const tool = proposal.tool;
  const signature = readSignature(tool, proposal);
  return {
    proposal,
    tool,
    signature,
    baseAction: describe(tool, proposal),
    cached: signature ? readCache.get(signature) : undefined,
  };
}

// Run one group of calls: independent reads run concurrently, identical reads share one execution.
async function executeGroup(
  group: PreparedCall[],
  run: AgentRun,
  executed: Set<string>,
  readCache: Map<string, string>,
  failures: Map<string, number>,
  guard: SessionGuard,
): Promise<Step[]> {
  // Calls repeated inside one batch reuse the first execution instead of querying again.
  const seen = new Set<string>();
  const shared = group.map((item) => {
    if (!item.signature) return false;
    if (seen.has(item.signature)) return true;
    seen.add(item.signature);
    return false;
  });
  for (let position = 0; position < group.length; position += 1) {
    const item = group[position];
    const reused = item.cached !== undefined || shared[position];
    run.log(reused ? `${item.baseAction} · 复用上次结果` : item.baseAction);
  }
  const inflight = new Map<string, Promise<ToolOutcome>>();
  const settled = await Promise.all(group.map((item, position) => {
    if (item.cached !== undefined) {
      return Promise.resolve({ outcome: { result: reusedResult(item.cached), fatal: null }, reused: true });
    }
    if (shared[position]) {
      const pending = item.signature ? inflight.get(item.signature) : undefined;
      if (pending) return pending.then((outcome) => ({
        outcome: { result: reusedResult(outcome.result), fatal: outcome.fatal },
        reused: true,
      }));
    }
    const promise = callTool(item.proposal, run, executed, guard);
    if (item.signature) inflight.set(item.signature, promise);
    return promise.then((outcome) => ({ outcome, reused: false }));
  }));
  const fatal = settled.find((entry) => entry.outcome.fatal)?.outcome.fatal ?? null;
  if (fatal) throw fatal;
  const steps: Step[] = [];
  group.forEach((item, index) => {
    const { outcome, reused } = settled[index];
    const failed = outcome.result.startsWith("错误：");
    const action = item.cached !== undefined || reused ? `${item.baseAction} · 复用上次结果` : item.baseAction;
    let result: unknown;
    if (failed) {
      const key = item.signature || stableStringify(item.proposal);
      const count = (failures.get(key) ?? 0) + 1;
      failures.set(key, count);
      const detail = outcome.result.slice(3);
      result = count > 1 ? `${detail}（同样的操作已失败 ${count} 次，请改用其他方式或直接 finish）` : detail;
    } else {
      result = structuredResult(outcome.result);
      // A reused result must not overwrite the cache, otherwise the wrapper nests on every reuse.
      if (!reused) {
        if (item.signature) readCache.set(item.signature, outcome.result);
        else readCache.clear();
      }
      failures.delete(item.signature || stableStringify(item.proposal));
    }
    run.log(reused ? "复用上次结果" : tracePreview(failed ? `错误：${outcome.result.slice(3)}` : outcome.result));
    steps.push({ action, status: failed ? "error" : "ok", result });
  });
  return steps;
}

// Tool mistakes are returned to the model as a normal step so the next round can correct them.
async function runTool(
  tool: unknown,
  args: Record<string, unknown>,
  run: AgentRun,
  executed: Set<string>,
  guard: SessionGuard,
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
    // Destructive actions must not be replayed once they succeeded.
    const key = singleShotAppActions.has(action) ? `app:${stableStringify({ action, ...actionArgs })}` : "";
    if (key && executed.has(key)) throw new Error("已阻止重复应用操作，请直接使用之前的结果或 finish");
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
    if (key) executed.add(key);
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
  await verifySession(target, signal, guard);
  if (tool === "tables") {
    try {
      const names = (await withAbort(api.listTables(id, database, schema), signal)).map(t => t.name);
      return preview({ total: names.length, tables: names.slice(0, 200) });
    } catch (error) {
      guard.checkedAt = 0;
      throw error;
    }
  }
  if (tool === "columns") {
    try {
      if (typeof args.table !== "string" || !args.table || args.table.length > 256) {
        throw new Error("columns 需要 1-256 个字符的表名");
      }
      const meta = await withAbort(api.getTableMetadata(id, database, args.table, schema), signal);
      const columns = meta.columns.map(c => [c.name, c.data_type, c.primary_key]);
      return preview({ total: columns.length, columns: columns.slice(0, 80) });
    } catch (error) {
      guard.checkedAt = 0;
      throw error;
    }
  }
  if (tool === "sql") {
    const sql = args.sql;
    if (typeof sql !== "string" || !sql.trim() || sql.length > 4000 || controlCharacters.test(sql)) {
      throw new Error("SQL 为空、超过 4000 字符或包含控制字符");
    }
    const readOnly = isReadOnlySql(sql);
    // Whitespace-only edits are still the same statement.
    const key = sql.replace(/\s+/g, " ").trim();
    // Reads may run again to see fresh data; writes must never be replayed.
    if (!readOnly && executed.has(key)) throw new Error("已阻止重复 SQL，请改写语句或直接 finish");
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
    } catch (error) {
      guard.checkedAt = 0;
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    if (!readOnly) executed.add(key);
    log(`SQL 已完成 · ${data.duration_ms} ms · 影响行数 ${data.affected_rows ?? "未知"}`);
    signal.throwIfAborted();
    return preview({ affected: data.affected_rows, rows: data.rows.slice(0, 20).map(redactRow), truncated: data.truncated });
  }
  const detail = typeof args.detail === "string" && args.detail.trim() ? `：${args.detail.trim()}` : "";
  throw new Error(`未识别的工具或参数${detail}`);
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
  const failures = new Map<string, number>();
  const guard: SessionGuard = { key: "", checkedAt: 0 };
  const boundedHistory = compactHistory(history);
  let usedSteps = 0;
  for (let round = 0; round <= MAX_STEPS; round++) {
    if (usedSteps >= MAX_STEPS) {
      return finalSummary(config, {
        task, dialect: currentDialect(run, target), history: boundedHistory,
        context: run.control?.getContext?.() ?? null, remaining_steps: 0, steps,
      }, run);
    }
    signal.throwIfAborted();
    const currentTarget = run.control?.getTarget?.() ?? target;
    const context = run.control?.getContext?.() ?? null;
    const content = buildPayload({
      task,
      dialect: currentTarget?.dialect ?? null,
      history: boundedHistory,
      context,
      remaining_steps: MAX_STEPS - usedSteps,
      steps,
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
      steps.push({ action, status: "error", result: message(error) });
      continue;
    }
    // A round may carry several independent calls; they share the step budget and run in order.
    let sqlExecuted = false;
    try {
      for (let index = 0; index < proposals.length; index += 1) {
        const proposal = proposals[index];
        normalizeProposal(proposal);
        const answer = finishAnswer(proposal);
        if (answer) return answer;
        // Consecutive reads are independent, so they are collected into one concurrent group.
        const group: Record<string, unknown>[] = [proposal];
        let cursor = index + 1;
        while (cursor < proposals.length) {
          const candidate = proposals[cursor];
          normalizeProposal(candidate);
          if (finishAnswer(candidate) || !isParallelSafe(candidate.tool, candidate)) break;
          group.push(candidate);
          cursor += 1;
        }
        index = cursor - 1;
        const allowance = MAX_STEPS - usedSteps;
        if (allowance <= 0) {
          return finalSummary(config, {
            task, dialect: currentDialect(run, target), history: boundedHistory,
            context: run.control?.getContext?.() ?? null, remaining_steps: 0, steps,
          }, run);
        }
        const runnable = group.slice(0, allowance);
        usedSteps += runnable.length;
        const prepared = runnable.map((entry) => prepareCall(entry, readCache));
        if (prepared.some((entry) => entry.tool === "sql" && entry.cached === undefined)) sqlExecuted = true;
        steps.push(...await executeGroup(prepared, run, executed, readCache, failures, guard));
      }
    } finally {
      // One refresh per round keeps the workspace in sync without refetching after every statement.
      if (sqlExecuted) run.refresh();
    }
  }
  return finalSummary(config, {
    task, dialect: currentDialect(run, target), history: boundedHistory,
    context: run.control?.getContext?.() ?? null, remaining_steps: 0, steps,
  }, run);
}

function currentDialect(run: AgentRun, target?: Target) {
  return run.control?.getTarget?.()?.dialect ?? target?.dialect ?? null;
}
