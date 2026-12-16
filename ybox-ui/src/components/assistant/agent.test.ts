import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../../services/tauri";
import { assistantApi, configFor } from "./assistant-api";
import { runAgent, type AgentRun } from "./agent";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../services/tauri", () => ({
  api: { listSessions: vi.fn(), listTables: vi.fn(), cancelQuery: vi.fn() },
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
  await expect(runAgent(config, "更新", run)).rejects.toThrow("5 步");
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
  send.mockResolvedValueOnce(sql).mockResolvedValueOnce(JSON.stringify({ tool: "sql", sql: "select    1" })).mockResolvedValueOnce(done);
  vi.mocked(invoke).mockResolvedValueOnce({ rows: [], affected_rows: 0 });
  expect(await runAgent(config, "查询", run)).toBe("完成");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[2][1][0].content).steps[1].result).toContain("重复 SQL");
});

it("caps a large table list so the step stays readable", async () => {
  send.mockResolvedValueOnce('{"tool":"tables"}').mockResolvedValueOnce(done);
  vi.mocked(api.listTables).mockResolvedValue(Array.from({ length: 500 }, (_, index) => ({
    name: `t${index}`, kind: "table",
  })));
  expect(await runAgent(config, "列出表", run)).toBe("完成");
  const step = JSON.parse(send.mock.calls[1][1][0].content).steps[0];
  const result = JSON.parse(step.result);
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
  expect(JSON.parse(step.result).rows).toHaveLength(20);
});

it("rejects a disconnected session before execution", async () => {
  send.mockResolvedValueOnce(sql);
  vi.mocked(api.listSessions).mockResolvedValueOnce([]);
  await expect(runAgent(config, "查询", run)).rejects.toThrow("断开");
  expect(invoke).not.toHaveBeenCalled();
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
  send.mockResolvedValue('{"tool":"system","command":"time"}');
  vi.mocked(invoke).mockResolvedValue("12:00");
  await expect(runAgent(config, "时间", run)).rejects.toThrow("5 步");
  expect(invoke).toHaveBeenCalledTimes(5);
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
  expect(invoke).toHaveBeenCalledWith("redis_agent_read", { token: "t", args: ["TTL", "item"] });
  expect(api.listSessions).not.toHaveBeenCalled();
});
