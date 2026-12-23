import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { api } from "@/services/tauri";
import { assistantApi, configFor } from "./assistant-api";
import { runAgent, type AgentControl, type AgentRun } from "./agent";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/services/tauri", () => ({
  api: { listSessions: vi.fn(), listTables: vi.fn(), getTableMetadata: vi.fn(), cancelQuery: vi.fn() },
}));

const config = configFor("deepseek");
const sql = JSON.stringify({ tool: "sql", sql: "select 1" });
const done = JSON.stringify({ tool: "finish", answer: "完成" });
const run: AgentRun = {
  target: { id: "c", database: "db", name: "local", schema: "", dialect: "sqlite", connectedAt: "t" },
  signal: new AbortController().signal, trace: [], log: vi.fn(), refresh: vi.fn(),
};
const send = vi.spyOn(assistantApi, "send");
const cancel = vi.spyOn(assistantApi, "cancel");

beforeEach(() => {
  vi.resetAllMocks();
  cancel.mockResolvedValue(undefined);
  vi.mocked(api.listSessions).mockResolvedValue([{
    connection_id: "c", database: "db", connected_databases: ["db"], database_type: "sqlite", connected_at: "t",
  }]);
});

it("masks credential fields before returning rows to the model", async () => {
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [{ id: 1, api_key: "sensitive-value" }] });
  await runAgent(config, "查询", run);
  expect(send.mock.calls[1][1][0].content).not.toContain("sensitive-value");
});

it("passes only the table names into the next step", async () => {
  send.mockResolvedValueOnce('{"tool":"tables"}').mockResolvedValueOnce(done);
  vi.mocked(api.listTables).mockResolvedValue([{ name: "items", kind: "table", comment: "private" }]);
  expect(await runAgent(config, "列出表", run)).toBe("完成");
  const payload = send.mock.calls[1][1][0].content;
  expect(payload).toContain("items");
  expect(payload).not.toContain("private");
});

it("runs a write once and reports the blocked repeat back to the model", async () => {
  send.mockResolvedValue(JSON.stringify({ tool: "sql", sql: "update items set n=1 where id=2" }));
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 1 });
  expect(await runAgent(config, "更新", run)).toContain("12 步");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("execute_sql", expect.objectContaining({
    request: expect.objectContaining({ confirm_unsafe: true }),
  }));
  const step = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(step.result).toContain("重复 SQL");
});

it("retries the same SQL after the first attempt failed", async () => {
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockRejectedValueOnce("SQL parse error").mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[1][1][0].content).steps[0].result).toContain("SQL parse error");
});

it("blocks a repeat that only differs in whitespace", async () => {
  const write = JSON.stringify({ tool: "sql", sql: "update items set n=1" });
  send
    .mockResolvedValueOnce(write)
    .mockResolvedValueOnce(JSON.stringify({ tool: "sql", sql: "update    items set n=1" }))
    .mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 1 });
  expect(await runAgent(config, "更新", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(1);
  const step = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(step.result).toContain("重复 SQL");
});

it("runs a read-only query again after a write to see fresh data", async () => {
  const write = JSON.stringify({ tool: "sql", sql: "update items set n=1" });
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(write).mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValue({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询后更新再查", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(3);
  const step = JSON.parse(send.mock.calls[3][1][0].content).steps[2];
  expect(step.status).toBe("ok");
  expect(step.result).not.toMatchObject({ cached: true });
});

it("blocks a repeated destructive app action", async () => {
  const control: AgentControl = { run: vi.fn(async () => ({ removed: "shop" })) };
  const call = '{"tool":"app","action":"connections.create_database","connection_id":"c","name":"shop"}';
  send.mockResolvedValueOnce(call).mockResolvedValueOnce(call).mockResolvedValueOnce(done);
  expect(await runAgent(config, "建库", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledTimes(1);
  const step = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(step.result).toContain("重复应用操作");
});

it("caps a large table list so the step stays readable", async () => {
  send.mockResolvedValueOnce('{"tool":"tables"}').mockResolvedValueOnce(done);
  vi.mocked(api.listTables).mockResolvedValue(Array.from({ length: 500 }, (_, index) => ({
    name: `t${index}`, kind: "table",
  })));
  expect(await runAgent(config, "列出表", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  const result = step.result as { total: number; tables: string[] };
  expect(result.total).toBe(500);
  expect(result.tables).toHaveLength(200);
});

it("automatically returns at most 20 rows from the pinned session", async () => {
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: Array.from({ length: 21 }, (_, id) => ({ id })) });
  await runAgent(config, "查询", run);
  expect(invoke).toHaveBeenCalledWith("execute_sql", {
    agentSession: "t", request: expect.objectContaining({ sql: "select 1", connection_id: "c", database: "db" }),
  });
  expect(send).toHaveBeenCalledTimes(2);
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect((step.result as { rows: unknown[] }).rows).toHaveLength(20);
});

it("rejects a disconnected session before execution", async () => {
  send.mockResolvedValueOnce(sql);
  vi.mocked(api.listSessions).mockResolvedValueOnce([]);
  await expect(runAgent(config, "查询", run)).rejects.toThrow("断开");
  expect(invoke).not.toHaveBeenCalled();
});

it("does not nest the reuse wrapper when the same read repeats", async () => {
  const read = JSON.stringify({ tool: "system", command: "time" });
  send.mockResolvedValueOnce(read).mockResolvedValueOnce(read).mockResolvedValueOnce(read).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValue("12:00");
  await runAgent(config, "时间", run);
  const steps = JSON.parse(send.mock.calls[3][1][0].content).steps;
  expect(steps[1].result).toMatchObject({ cached: true });
  expect((steps[1].result as { result?: unknown }).result).toEqual("12:00");
  expect((steps[2].result as { result?: unknown }).result).toEqual("12:00");
});

it("checks the session once for a short while instead of on every statement", async () => {
  const first = JSON.stringify({ tool: "sql", sql: "select 1" });
  const second = JSON.stringify({ tool: "sql", sql: "select 2" });
  send.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValue({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(api.listSessions).toHaveBeenCalledTimes(1);
});

it("checks the session again after a failed statement", async () => {
  const first = JSON.stringify({ tool: "sql", sql: "select 1" });
  const second = JSON.stringify({ tool: "sql", sql: "select 2" });
  send.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockRejectedValueOnce("连接已断开").mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(api.listSessions).toHaveBeenCalledTimes(2);
});

it("returns unsupported system commands to the model", async () => {
  send.mockResolvedValueOnce('{"tool":"system","command":"time; echo extra"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "时间", run)).toBe("完成");
  expect(invoke).not.toHaveBeenCalled();
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.result).toContain("不支持的系统诊断命令");
});

it("returns an unknown tool to the model instead of aborting", async () => {
  send.mockResolvedValueOnce('{"tool":"cpus"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "看看", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.action).toBe("未识别的工具");
  expect(step.result).toContain("未识别的工具或参数");
});

it("reports an unusable tool call back to the model so it can retry", async () => {
  send
    .mockResolvedValueOnce('{"tool":"invalid","detail":"上一次工具调用无法解析，请重新发起一次合法调用"}')
    .mockResolvedValueOnce(done);
  expect(await runAgent(config, "看看", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.status).toBe("error");
  expect(step.result).toContain("未识别的工具或参数");
  expect(step.result).toContain("无法解析");
});

it("reports a failed system diagnostic back to the model", async () => {
  send.mockResolvedValueOnce('{"tool":"system","command":"time"}').mockResolvedValueOnce(done);
  vi.mocked(invoke).mockRejectedValueOnce("系统诊断目前仅支持 Windows");
  expect(await runAgent(config, "时间", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.result).toContain("仅支持 Windows");
});

it("stops before executing a late response", async () => {
  const control = new AbortController();
  send.mockImplementationOnce(async () => {
    control.abort();
    return '{"tool":"system","command":"time"}';
  });
  await expect(runAgent(config, "时间", { ...run, signal: control.signal })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it("cancels the in-flight model request when the task is aborted", async () => {
  const control = new AbortController();
  let requestId: string | undefined;
  send.mockImplementationOnce(async (_config, _messages, _agent, id) => {
    requestId = id;
    control.abort();
    return done;
  });
  await expect(runAgent(config, "时间", { ...run, signal: control.signal })).rejects.toThrow();
  expect(requestId).toBeTruthy();
  expect(cancel).toHaveBeenCalledWith(requestId);
});

it("bounds autonomous diagnostic loops", async () => {
  const diagnostics = ["time", "os", "memory", "disk"];
  let index = 0;
  send.mockImplementation(async () => JSON.stringify({ tool: "system", command: diagnostics[index++ % diagnostics.length] }));
  vi.mocked(invoke).mockResolvedValue("12:00");
  expect(await runAgent(config, "时间", run)).toContain("12 步");
  expect(invoke).toHaveBeenCalledTimes(4);
});

it("asks for confirmation before running SQL when a confirmer is provided", async () => {
  const confirmSql = vi.fn().mockResolvedValue(true);
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", { ...run, confirmSql })).toBe("完成");
  expect(confirmSql).toHaveBeenCalledWith("select 1");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("stops the task when the user rejects the SQL confirmation", async () => {
  const confirmSql = vi.fn().mockResolvedValue(false);
  send.mockResolvedValueOnce(sql);
  await expect(runAgent(config, "查询", { ...run, confirmSql })).rejects.toThrow("取消");
  expect(invoke).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it("routes Redis tasks to the isolated read-only tool", async () => {
  send.mockResolvedValueOnce('{"tool":"redis","command":["TTL","item"]}').mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce("42");
  await runAgent(config, "剩余时间", { ...run, target: { ...run.target!, dialect: "redis" } });
  expect(invoke).toHaveBeenCalledWith("redis_agent_read", { token: "t", args: ["TTL","item"] });
  expect(api.listSessions).not.toHaveBeenCalled();
});

it("executes app actions and returns their result to the model", async () => {
  const control: AgentControl = {
    run: vi.fn(async () => ({ section: "toolbox", view: "speed" })),
  };
  send.mockResolvedValueOnce('{"tool":"app","action":"navigate","section":"toolbox","view":"speed"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "打开测速", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledWith("navigate", expect.objectContaining({ section: "toolbox", view: "speed" }));
  expect(control.run).toHaveBeenCalledWith("navigate", expect.not.objectContaining({ tool: "app" }));
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.action).toContain("toolbox");
  expect(JSON.stringify(step.result)).toContain("toolbox");
});

it("extracts JSON from prose or fences and normalizes tool names", async () => {
  send.mockResolvedValueOnce("好的，我来查看：\n```json\n{\"tool\":\"APP\",\"action\":\"NAVIGATE\",\"section\":\"toolbox\"}\n```")
    .mockResolvedValueOnce('{"tool":"FINISH","answer":"完成"}');
  const control: AgentControl = { run: vi.fn(async () => ({ section: "toolbox" })) };
  expect(await runAgent(config, "打开工具箱", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledWith("navigate", expect.objectContaining({ section: "toolbox" }));
});

it("includes compact app context and aborts pending app actions promptly", async () => {
  const abort = new AbortController();
  const control: AgentControl = {
    run: vi.fn(() => {
      abort.abort();
      return new Promise(() => undefined);
    }),
    getContext: () => ({ section: "database", views: {}, target: { name: "local", database: "db", schema: "", dialect: "sqlite" } }),
  };
  send.mockResolvedValueOnce('{"tool":"app","action":"connections.list"}');
  await expect(runAgent(config, "查看连接", { ...run, control, signal: abort.signal })).rejects.toThrow();
  const payload = JSON.parse(send.mock.calls[0][1][0].content);
  expect(payload.context).toMatchObject({ section: "database", target: { name: "local", dialect: "sqlite" } });
});

it("reuses repeated read-only app calls and keeps truncated previews as valid JSON", async () => {
  const control: AgentControl = { run: vi.fn(async () => ({ ok: true })) };
  send.mockResolvedValueOnce('{"tool":"app","action":"state"}').mockResolvedValueOnce('{"tool":"app","action":"state"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "状态", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledTimes(1);
  const reused = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(reused.action).toContain("复用");
  expect(reused.result).toMatchObject({ cached: true });

  vi.mocked(invoke).mockResolvedValueOnce("x".repeat(5000));
  send.mockResolvedValueOnce('{"tool":"system","command":"disk"}').mockResolvedValueOnce(done);
  await runAgent(config, "磁盘", run);
  const payload = JSON.parse(send.mock.calls[4][1][0].content);
  expect(payload.remaining_steps).toBe(11);
  const truncated = payload.steps[0].result;
  expect(truncated).toMatchObject({ truncated: true, total_chars: 5002 });
  expect(truncated.preview.length).toBeLessThan(3000);
});

it("asks for confirmation before a risky app action and stops when rejected", async () => {
  const control: AgentControl = {
    run: vi.fn(async () => ({ created: "shop" })),
    confirmationFor: () => ({ title: "确认创建数据库", message: "确认？", detail: "CREATE DATABASE `shop`;" }),
  };
  const confirmAction = vi.fn().mockResolvedValue(false);
  send.mockResolvedValueOnce('{"tool":"app","action":"connections.create_database","connection_id":"c","name":"shop"}');
  await expect(runAgent(config, "建库", { ...run, control, confirmAction })).rejects.toThrow("取消");
  expect(confirmAction).toHaveBeenCalledWith(expect.objectContaining({ title: "确认创建数据库" }));
  expect(control.run).not.toHaveBeenCalled();
});

it("executes a risky app action after confirmation and returns errors to the model", async () => {
  const control: AgentControl = {
    run: vi.fn(async () => { throw new Error("数据库已存在"); }),
    confirmationFor: () => ({ title: "确认创建数据库", message: "确认？", detail: "SQL" }),
  };
  const confirmAction = vi.fn().mockResolvedValue(true);
  send.mockResolvedValueOnce('{"tool":"app","action":"connections.create_database","connection_id":"c","name":"shop"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "建库", { ...run, control, confirmAction })).toBe("完成");
  expect(confirmAction).toHaveBeenCalledOnce();
  expect(control.run).toHaveBeenCalledOnce();
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.result).toContain("数据库已存在");
});

it("uses the dynamically resolved target after app actions", async () => {
  const control: AgentControl = {
    run: vi.fn(async () => ({ connected: "c2" })),
    getTarget: () => ({ id: "c2", database: "db2", name: "second", schema: "", dialect: "sqlite", connectedAt: "t2" }),
  };
  vi.mocked(api.listSessions).mockResolvedValue([{
    connection_id: "c2", database: "db2", connected_databases: ["db2"], database_type: "sqlite", connected_at: "t2",
  }]);
  send.mockResolvedValueOnce('{"tool":"app","action":"connections.connect","connection_id":"c2"}').mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "连接后查询", { ...run, control })).toBe("完成");
  expect(invoke).toHaveBeenCalledWith("execute_sql", expect.objectContaining({
    agentSession: "t2",
    request: expect.objectContaining({ connection_id: "c2", database: "db2" }),
  }));
  const next = JSON.parse(send.mock.calls[1][1][0].content);
  expect(next.dialect).toBe("sqlite");
});

it("returns a malformed directive to the model so it can recover", async () => {
  send.mockResolvedValueOnce("这不是 JSON").mockResolvedValueOnce(done);
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(send).toHaveBeenCalledTimes(2);
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(step.action).toBe("解析模型指令");
  expect(step.result).toContain("有效");
  expect(step.result).toContain("JSON");
});

it("extracts the first valid JSON object when prose contains braces or extra objects", async () => {
  send.mockResolvedValueOnce('说明 {"broken": } 后面 {"tool":"finish","answer":"完成 {含大括号}"} 以及 {"extra":"ignored"}');
  expect(await runAgent(config, "查询", run)).toBe("完成 {含大括号}");
  expect(send).toHaveBeenCalledTimes(1);
});

it("treats reordered read-only app arguments as the same operation", async () => {
  const control: AgentControl = { run: vi.fn(async () => ({ ok: true })) };
  send
    .mockResolvedValueOnce('{"tool":"app","action":"state","x":1,"y":2}')
    .mockResolvedValueOnce('{"y":2,"x":1,"action":"state","tool":"app"}')
    .mockResolvedValueOnce(done);
  expect(await runAgent(config, "状态", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledTimes(1);
  const reused = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(reused.action).toContain("复用");
  expect(reused.result).toMatchObject({ cached: true });
});

it("reuses a repeated system diagnostic", async () => {
  send
    .mockResolvedValueOnce('{"tool":"system","command":"memory"}')
    .mockResolvedValueOnce('{"tool":"system","command":"MEMORY"}')
    .mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce("1024");
  expect(await runAgent(config, "内存", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(1);
  const reused = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(reused.action).toContain("复用");
  expect(reused.result).toMatchObject({ cached: true });
});

it("includes bounded follow-up history in the agent payload", async () => {
  send.mockResolvedValueOnce(done);
  await runAgent(config, "再按日期汇总", run, [
    { role: "user", content: "查一下订单" },
    { role: "assistant", content: "共有 3 条订单" },
  ]);
  const payload = JSON.parse(send.mock.calls[0][1][0].content);
  expect(payload.history).toEqual([
    { role: "user", content: "查一下订单" },
    { role: "assistant", content: "共有 3 条订单" },
  ]);
});

it("forwards streamed reasoning deltas from the current model round", async () => {
  const onReasoning = vi.fn();
  send.mockImplementationOnce(async (_config, _messages, _agent, _requestId, _onDelta, onReason) => {
    onReason?.("先分析");
    onReason?.("再执行");
    return done;
  });
  expect(await runAgent(config, "分析", { ...run, onReasoning })).toBe("完成");
  expect(onReasoning.mock.calls).toEqual([["先分析"], ["再执行"]]);
});

it("compacts long CJK step history by UTF-8 bytes", async () => {
  send
    .mockResolvedValueOnce('{"tool":"system","command":"memory"}')
    .mockResolvedValueOnce('{"tool":"system","command":"disk"}')
    .mockResolvedValueOnce('{"tool":"system","command":"time"}')
    .mockResolvedValueOnce('{"tool":"system","command":"os"}')
    .mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValue("内".repeat(3000));
  expect(await runAgent(config, "诊断", run)).toBe("完成");
  const beforeCompaction = JSON.parse(send.mock.calls[3][1][0].content).steps[0];
  const afterCompaction = JSON.parse(send.mock.calls[4][1][0].content).steps[0];
  const size = (result: unknown) => JSON.stringify(result).length;
  expect(size(afterCompaction.result)).toBeLessThan(size(beforeCompaction.result));
  expect(size(afterCompaction.result)).toBeLessThan(1000);
});

it("reuses an earlier read after another read-only step", async () => {
  const control: AgentControl = { run: vi.fn(async () => ({ ok: true })) };
  send
    .mockResolvedValueOnce('{"tool":"app","action":"state"}')
    .mockResolvedValueOnce('{"tool":"system","command":"time"}')
    .mockResolvedValueOnce('{"tool":"app","action":"state"}')
    .mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce("12:00");
  expect(await runAgent(config, "状态", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(1);
  const reused = JSON.parse(send.mock.calls[3][1][0].content).steps[2];
  expect(reused.action).toContain("复用");
  expect(reused.result).toMatchObject({ cached: true });
});

it("runs every call of a batched round and records each step", async () => {
  send
    .mockResolvedValueOnce(JSON.stringify([
      { tool: "tables" },
      { tool: "columns", table: "items" },
    ]))
    .mockResolvedValueOnce(done);
  vi.mocked(api.listTables).mockResolvedValue([{ name: "items", kind: "table", comment: "private" }]);
  vi.mocked(api.getTableMetadata).mockResolvedValue({
    columns: [{ name: "id", data_type: "int", primary_key: true }],
  } as never);
  expect(await runAgent(config, "查看结构", run)).toBe("完成");
  expect(api.listTables).toHaveBeenCalledTimes(1);
  expect(api.getTableMetadata).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(send.mock.calls[1][1][0].content);
  expect(payload.steps).toHaveLength(2);
  expect(payload.steps[0].action).toBe("查看表名");
  expect(payload.steps[1].action).toContain("items");
  expect(payload.remaining_steps).toBe(10);
});

it("stops at the first finish call inside a batched round", async () => {
  send.mockResolvedValueOnce(JSON.stringify([
    { tool: "system", command: "time" },
    { tool: "finish", answer: "已经完成" },
  ]));
  vi.mocked(invoke).mockResolvedValueOnce("12:00");
  expect(await runAgent(config, "时间", run)).toBe("已经完成");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("allows the same read again after a mutating action", async () => {
  const control: AgentControl = { run: vi.fn(async () => ({ moved: true })) };
  send
    .mockResolvedValueOnce('{"tool":"app","action":"state"}')
    .mockResolvedValueOnce('{"tool":"app","action":"navigate","section":"toolbox"}')
    .mockResolvedValueOnce('{"tool":"app","action":"state"}')
    .mockResolvedValueOnce(done);
  expect(await runAgent(config, "刷新", { ...run, control })).toBe("完成");
  expect(control.run).toHaveBeenCalledTimes(3);
});

it("runs independent reads of one batch concurrently", async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  let active = 0;
  let peak = 0;
  const track = async <T>(value: T) => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 2000))]);
    active -= 1;
    return value;
  };
  vi.mocked(api.listTables).mockImplementation(() => track([{ name: "items", kind: "table" }]) as never);
  vi.mocked(invoke).mockImplementation(() => track("12:00") as never);
  send
    .mockResolvedValueOnce(JSON.stringify([{ tool: "tables" }, { tool: "system", command: "time" }]))
    .mockResolvedValueOnce(done);
  setTimeout(() => release(), 20);
  expect(await runAgent(config, "查看", run)).toBe("完成");
  expect(peak).toBe(2);
});

it("executes an identical read of one batch only once", async () => {
  send
    .mockResolvedValueOnce(JSON.stringify([{ tool: "system", command: "time" }, { tool: "system", command: "time" }]))
    .mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce("12:00");
  expect(await runAgent(config, "时间", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(send.mock.calls[1][1][0].content);
  expect(payload.steps).toHaveLength(2);
  expect(payload.steps[1].action).toContain("复用上次结果");
  expect(payload.steps[1].result).toMatchObject({ cached: true });
});

it("keeps a write ordered after the reads of the same batch", async () => {
  const order: string[] = [];
  vi.mocked(invoke).mockImplementation(async (name: string) => {
    order.push(String(name));
    if (name === "agent_diagnostic") await new Promise((resolve) => setTimeout(resolve, 30));
    return name === "agent_diagnostic" ? "12:00" : { rows: [], affected_rows: 1 };
  });
  send
    .mockResolvedValueOnce(JSON.stringify([
      { tool: "system", command: "time" },
      { tool: "sql", sql: "update items set n=1 where id=2" },
    ]))
    .mockResolvedValueOnce(done);
  expect(await runAgent(config, "更新", run)).toBe("完成");
  expect(order).toEqual(["agent_diagnostic", "execute_sql"]);
});

it("reuses the result of a repeated read-only query", async () => {
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [{ id: 1 }], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(1);
  const step = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(step.action).toContain("复用上次结果");
  expect(step.result).toMatchObject({ cached: true });
});

it("keeps a repeated write blocked even when the query is read-only", async () => {
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(sql).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[2][1][0].content).steps[1];
  expect(step.status).toBe("ok");
  expect(step.result).toMatchObject({ cached: true });
});

it("hints the model when the same operation keeps failing", async () => {
  send.mockResolvedValue(sql);
  vi.mocked(invoke).mockRejectedValue("SQL parse error");
  expect(await runAgent(config, "查询", run)).toContain("12 步");
  const steps = JSON.parse(send.mock.calls[2][1][0].content).steps;
  expect(steps[0].status).toBe("error");
  expect(steps[0].result).toContain("SQL parse error");
  expect(steps[1].result).toContain("已失败 2 次");
});

it("asks the model for a summary when the step budget runs out", async () => {
  let calls = 0;
  send.mockImplementation(async () => {
    calls += 1;
    return calls > 12 ? JSON.stringify({ tool: "finish", answer: "已完成统计" }) : sql;
  });
  vi.mocked(invoke).mockResolvedValue({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("已完成统计");
  const finalPayload = JSON.parse(send.mock.calls[12][1][0].content);
  expect(finalPayload.final).toBe(true);
  expect(finalPayload.remaining_steps).toBe(0);
  expect(finalPayload.steps).toHaveLength(12);
});

it("falls back to a local summary when the model refuses to finish", async () => {
  send.mockResolvedValue(sql);
  vi.mocked(invoke).mockResolvedValue({ rows: [], affected_rows: 0 });
  const summary = await runAgent(config, "查询", run);
  expect(summary).toContain("12 步上限");
  expect(summary).toContain("SQL");
});

it("labels every step with its outcome", async () => {
  send.mockResolvedValueOnce('{"tool":"system","command":"bogus"}').mockResolvedValueOnce(done);
  expect(await runAgent(config, "时间", run)).toBe("完成");
  const failed = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  expect(failed.status).toBe("error");
  expect(failed.result).toContain("不支持的系统诊断命令");

  send.mockResolvedValueOnce('{"tool":"system","command":"time"}').mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce("12:00");
  expect(await runAgent(config, "时间", run)).toBe("完成");
  const ok = JSON.parse(send.mock.calls[3][1][0].content).steps[0];
  expect(ok.status).toBe("ok");
});
