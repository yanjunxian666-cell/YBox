import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import { useRedisUi } from "../../stores/redis";
import { createAgentControl, type AgentControlDeps } from "./agent-control";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../services/tauri", () => ({
  isTauri: () => true,
  api: { listConnections: vi.fn(), listSessions: vi.fn(), createDatabase: vi.fn(), deleteConnection: vi.fn() },
}));

function setup() {
  const queryClient = new QueryClient();
  const deps: AgentControlDeps = {
    queryClient,
    section: () => "home",
    views: () => ({ toolbox: "qrcode" }),
    navigate: vi.fn(),
    openSqlConnection: vi.fn(async () => undefined),
    selectSqlDatabase: vi.fn(async () => undefined),
    disconnectSqlConnection: vi.fn(async () => undefined),
    connectRedisProfile: vi.fn(async () => undefined),
    disconnectRedisProfile: vi.fn(async () => undefined),
    openOverview: vi.fn(),
    openEr: vi.fn(),
    openSql: vi.fn(),
    openTable: vi.fn(),
    openData: vi.fn(),
    openRedisKey: vi.fn(),
    updateQrConfig: vi.fn(),
    commandSpeed: vi.fn(),
  };
  return { queryClient, deps, control: createAgentControl(deps) };
}

beforeEach(() => {
  vi.resetAllMocks();
  useRedisUi.getState().reset();
  useWorkspace.setState({
    activeConnectionId: null, database: "", schema: "", tabs: [{ id: "welcome", kind: "overview", title: "概览" }], activeTabId: "welcome",
    theme: "light", accent: "neutral", navigationCollapsed: true, pageSize: 100, queryTimeout: 30,
  });
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(api.listSessions).mockResolvedValue([]);
  vi.mocked(invoke).mockResolvedValue({ profiles: [], session: null });
});

describe("createAgentControl", () => {
  it("returns state, navigates with validated subviews and rejects unknown sections", async () => {
    const { control, deps } = setup();
    expect(await control.run("state", {})).toMatchObject({ section: "home", views: { toolbox: "qrcode" } });
    await control.run("navigate", { section: "toolbox", view: "speed" });
    expect(deps.navigate).toHaveBeenCalledWith("toolbox", "speed");
    await control.run("navigate", { section: "docker" });
    expect(deps.navigate).toHaveBeenCalledWith("docker", undefined);
    await control.run("navigate", { section: "docker", view: "projects" });
    expect(deps.navigate).toHaveBeenCalledWith("docker", "projects");
    await expect(control.run("navigate", { section: "docker", view: "bad" })).rejects.toThrow("view");
    await expect(control.run("navigate", { section: "unknown" })).rejects.toThrow("section");
    await expect(control.run("navigate", { section: "services" })).rejects.toThrow("section");
    await expect(control.run("navigate", { section: "toolbox", view: "bad" })).rejects.toThrow("view");
    await expect(control.run("services.inspect", {})).rejects.toThrow("未识别的应用操作");
  });

  it("updates safe UI preferences but refuses confirmation guardrails", async () => {
    const { control } = setup();
    const updated = await control.run("settings.update", { theme: "dark", accent: "blue", pageSize: 200, queryTimeout: 60, editorFontSize: 14, formatKeywordCase: "lower", formatIndentSize: 4, showFieldTypes: false });
    expect(updated).toMatchObject({ theme: "dark", accent: "blue", pageSize: 200, queryTimeout: 60, editorFontSize: 14, formatKeywordCase: "lower", formatIndentSize: 4, showFieldTypes: false });
    await expect(control.run("settings.update", { confirmSqlDelete: false })).rejects.toThrow("不支持的设置项");
    await expect(control.run("settings.update", { pageSize: 7 })).rejects.toThrow("pageSize");
    await expect(control.run("settings.update", { queryTimeout: 0 })).rejects.toThrow("queryTimeout");
  });

  it("sends safe HTTP requests directly and asks confirmation for write methods", async () => {
    const { control } = setup();
    vi.mocked(invoke).mockResolvedValueOnce({ status: 200, status_text: "OK", headers: [{ name: "Set-Cookie", value: "secret" }, { name: "Content-Type", value: "text/plain" }], body: "ok", bytes_received: 2, truncated: false, duration_ms: 12 });
    expect(await control.confirmationFor?.("http.send", { method: "GET", url: "https://example.com" })).toBeNull();
    const result = await control.run("http.send", { method: "GET", url: "https://example.com", headers: { Accept: "text/plain" } });
    expect(invoke).toHaveBeenCalledWith("send_http_request", {
      request: expect.objectContaining({ method: "GET", url: "https://example.com", allow_private: true }),
    });
    expect(result).toMatchObject({ status: 200, body: "ok" });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(await control.confirmationFor?.("http.send", { method: "POST", url: "https://example.com", body: "x" })).toMatchObject({ title: "确认发送 HTTP 请求" });
  });

  it("confirms database creation with a SQL preview and refreshes databases", async () => {
    const { control, queryClient } = setup();
    vi.mocked(api.listConnections).mockResolvedValue([{ id: "c1", name: "MySQL", database_type: "mysql", database: "", readonly: false, has_password: false, created_at: "", updated_at: "" }]);
    const confirmation = await control.confirmationFor?.("connections.create_database", { connection_id: "c1", name: "shop", charset: "utf8mb4" });
    expect(confirmation?.detail).toBe("CREATE DATABASE `shop` CHARACTER SET utf8mb4;");
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await control.run("connections.create_database", { connection_id: "c1", name: "shop", charset: "utf8mb4" });
    expect(api.createDatabase).toHaveBeenCalledWith({ connection_id: "c1", name: "shop", charset: "utf8mb4", collation: undefined });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["databases", "c1"] });
  });

  it("validates workspace actions against the active SQL database", async () => {
    const { control, deps } = setup();
    await expect(control.run("workspace.open", { kind: "sql" })).rejects.toThrow("没有活动的 SQL 数据库");
    useWorkspace.setState({ activeConnectionId: "c1", database: "shop" });
    await control.run("workspace.open", { kind: "sql", initial_sql: "select 1" });
    expect(deps.openSql).toHaveBeenCalledWith("select 1");
    await control.run("workspace.open", { kind: "data", table: "orders" });
    expect(deps.openData).toHaveBeenCalledWith("orders", undefined);
    vi.mocked(invoke).mockResolvedValue({ profiles: [], session: { token: "t", profile: { id: "r", name: "Redis", readonly: false, database: 0 } } });
    useRedisUi.getState().setSelectedKey(null);
    await control.run("workspace.open", { kind: "redis_key", key: "user:1" });
    expect(deps.openRedisKey).toHaveBeenCalledWith("user:1");
  });

  it("confirms Redis writes and blocks them on read-only sessions", async () => {
    const { control } = setup();
    vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
      if (cmd === "redis_status") return { profiles: [], session: { token: "t", profile: { id: "r", name: "cache", readonly: false } } };
      if (cmd === "redis_command") return (payload as { args: string[] }).args[0] === "GET" ? "value" : "OK";
      return null;
    });
    expect(await control.confirmationFor?.("redis.command", { args: ["GET", "k"] })).toBeNull();
    expect(await control.confirmationFor?.("redis.command", { args: ["DEL", "k"] })).toMatchObject({ title: "确认执行 Redis 写命令" });
    expect(await control.run("redis.command", { args: ["GET", "k"] })).toEqual({ result: "value" });
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "redis_status") return { profiles: [], session: { token: "t", profile: { id: "r", name: "cache", readonly: true } } };
      return null;
    });
    expect(await control.confirmationFor?.("redis.command", { args: ["DEL", "k"] })).toBeNull();
    await expect(control.run("redis.command", { args: ["DEL", "k"] })).rejects.toThrow("只读连接");
  });

  it("updates QR settings and controls the speed test view", async () => {
    const { control, deps } = setup();
    expect(await control.run("toolbox.qr", { content: "https://example.com", size: 300, level: "H", format: "svg", border: 4 })).toMatchObject({ updated: ["content", "size", "level", "format", "border"] });
    expect(deps.updateQrConfig).toHaveBeenCalledWith({ content: "https://example.com", size: 300, level: "H", format: "svg", border: 4 });
    expect(deps.navigate).toHaveBeenLastCalledWith("toolbox", "qrcode");
    await expect(control.run("toolbox.qr", { size: 123 })).rejects.toThrow("size");
    await control.run("toolbox.speed", { action: "start", node: "overseas" });
    expect(deps.commandSpeed).toHaveBeenCalledWith("start", "overseas");
    expect(deps.navigate).toHaveBeenLastCalledWith("toolbox", "speed");
    await expect(control.run("toolbox.speed", { action: "select" })).rejects.toThrow("node");
  });

  it("lists and runs saved test cases with confirmation for write methods", async () => {
    const { control } = setup();
    const draft = {
      id: "d1", name: "req", method: "GET" as const, url: "https://example.com/items", params: [], headers: [],
      bodyType: "none" as const, body: "", authType: "none" as const, token: "", username: "", password: "", timeoutSeconds: 30,
    };
    localStorage.setItem("ybox.testing.cases.v1", JSON.stringify([
      { id: "case-1", name: "列表", group: "positive", draft, expectedStatus: 200, expectedText: "ok" },
      { id: "case-2", name: "创建", group: "positive", draft: { ...draft, id: "d2", method: "POST", bodyType: "json", body: "{}" }, expectedStatus: 201, expectedText: "" },
    ]));
    expect(await control.run("testing.cases.list", {})).toMatchObject({ cases: [{ name: "列表", method: "GET" }, { name: "创建", method: "POST" }] });
    expect(await control.confirmationFor?.("testing.cases.run", { name: "列表" })).toBeNull();
    expect(await control.confirmationFor?.("testing.cases.run", { name: "创建" })).toMatchObject({ title: "确认运行测试用例" });
    vi.mocked(invoke).mockResolvedValueOnce({ status: 200, status_text: "OK", headers: [], body: "ok", bytes_received: 2, truncated: false, duration_ms: 5 });
    const result = await control.run("testing.cases.run", { name: "列表" });
    expect(result).toMatchObject({ case: "列表", result: { state: "passed", status: 200 } });
    localStorage.removeItem("ybox.testing.cases.v1");
  });

  it("uses the active environment and applies variable extractions when running cases", async () => {
    const { control } = setup();
    const draft = {
      id: "d1", name: "req", method: "GET" as const, url: "{{baseUrl}}/items", params: [], headers: [],
      bodyType: "none" as const, body: "", authType: "none" as const, token: "", username: "", password: "", timeoutSeconds: 30,
    };
    localStorage.setItem("ybox.testing.environments.v1", JSON.stringify({
      activeId: "e1",
      environments: [{ id: "e1", name: "测试", variables: { baseUrl: "https://example.com" } }],
    }));
    localStorage.setItem("ybox.testing.cases.v1", JSON.stringify([
      {
        id: "case-1", name: "提取", group: "positive", draft, expectedStatus: 200, expectedText: "token",
        extractions: [{ id: "x1", enabled: true, type: "json", path: "$.token", variable: "token" }],
      },
    ]));
    vi.mocked(invoke).mockResolvedValueOnce({ status: 200, status_text: "OK", headers: [], body: "{\"token\":\"abc\"}", bytes_received: 15, truncated: false, duration_ms: 5 });
    const result = await control.run("testing.cases.run", { name: "提取" });
    expect(invoke).toHaveBeenCalledWith("send_http_request", { request: expect.objectContaining({ url: "https://example.com/items" }) });
    expect(result).toMatchObject({ result: { state: "passed", extractions: [{ variable: "token", value: "abc" }] } });
    localStorage.removeItem("ybox.testing.environments.v1");
    localStorage.removeItem("ybox.testing.cases.v1");
  });

  it("carries Cookie Jar cookies and stores Set-Cookie when running cases", async () => {
    const { control } = setup();
    const draft = {
      id: "d1", name: "req", method: "GET" as const, url: "https://example.com/items", params: [], headers: [],
      bodyType: "none" as const, body: "", authType: "none" as const, token: "", username: "", password: "", timeoutSeconds: 30,
    };
    localStorage.setItem("ybox.testing.cookies.v1", JSON.stringify([
      { name: "sid", value: "jar", domain: "example.com", path: "/", hostOnly: true },
    ]));
    localStorage.setItem("ybox.testing.cases.v1", JSON.stringify([
      { id: "case-cookie", name: "cookie", group: "positive", draft, expectedStatus: 200, expectedText: "ok" },
    ]));
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "send_http_request") {
        return { status: 200, status_text: "OK", headers: [{ name: "Set-Cookie", value: "fresh=1; Path=/" }], body: "ok", bytes_received: 2, truncated: false, duration_ms: 5 };
      }
      if (command === "save_testing_section") return undefined;
      throw new Error(`unexpected ${command}`);
    });
    const result = await control.run("testing.cases.run", { name: "cookie" });
    expect(invoke).toHaveBeenCalledWith("send_http_request", {
      request: expect.objectContaining({ headers: expect.arrayContaining([{ name: "Cookie", value: "sid=jar" }]) }),
    });
    expect(result).toMatchObject({ result: { state: "passed" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invoke).toHaveBeenCalledWith("save_testing_section", {
      section: "cookies",
      data: expect.arrayContaining([expect.objectContaining({ name: "fresh", value: "1" })]),
    });
    localStorage.removeItem("ybox.testing.cookies.v1");
    localStorage.removeItem("ybox.testing.cases.v1");
  });

  it("manages SSH tunnels and sessions with confirmation", async () => {
    const { control } = setup();
    localStorage.setItem("ybox.ops.servers", JSON.stringify([{ id: "s1", name: "prod", host: "10.0.0.5", port: 22, username: "root" }]));
    expect(await control.confirmationFor?.("ops.open_session", { server_id: "s1", mode: "terminal" })).toMatchObject({ title: "确认打开 SSH 会话" });
    expect(await control.confirmationFor?.("ops.tunnel_start", { server_id: "s1", local_port: 3306, target_host: "db.internal", target_port: 3306 })).toMatchObject({ title: "确认启动 SSH 隧道" });
    vi.mocked(invoke).mockResolvedValueOnce({ localPort: 3306, sshHost: "10.0.0.5", targetHost: "db.internal", targetPort: 3306 });
    await control.run("ops.tunnel_start", { server_id: "s1", local_port: 3306, target_host: "db.internal", target_port: 3306 });
    expect(invoke).toHaveBeenCalledWith("start_ssh_tunnel", { endpoint: expect.objectContaining({ id: "s1" }), localPort: 3306, targetHost: "db.internal", targetPort: 3306 });
    await control.run("ops.tunnel_stop", { local_port: 3306 });
    expect(invoke).toHaveBeenCalledWith("stop_ssh_tunnel", { localPort: 3306 });
    await control.run("ops.open_session", { server_id: "s1", mode: "files" });
    expect(invoke).toHaveBeenCalledWith("open_remote_session", { endpoint: expect.objectContaining({ id: "s1" }), mode: "files", remoteDirectory: undefined });
    localStorage.removeItem("ybox.ops.servers");
  });

  it("confirms and deletes saved connections", async () => {
    const { control, queryClient } = setup();
    vi.mocked(api.listConnections).mockResolvedValue([{ id: "c1", name: "MySQL", database_type: "mysql", database: "", readonly: false, has_password: false, created_at: "", updated_at: "" }]);
    expect(await control.confirmationFor?.("connections.delete", { kind: "sql", id: "c1" })).toMatchObject({ title: "确认删除连接" });
    await control.run("connections.delete", { kind: "sql", id: "c1" });
    expect(api.deleteConnection).toHaveBeenCalledWith("c1");
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await control.run("connections.delete", { kind: "redis", id: "r1" });
    expect(invoke).toHaveBeenCalledWith("redis_remove", { id: "r1" });
    expect(queryClient).toBeTruthy();
  });

  it("updates the active schema", async () => {
    const { control } = setup();
    useWorkspace.setState({
      activeConnectionId: "c1", database: "shop", schema: "public",
      tabs: [{ id: "t1", kind: "data", title: "orders", connectionId: "c1", database: "shop", schema: "public", table: "orders" }], activeTabId: "t1",
    });
    expect(await control.run("workspace.set_schema", { schema: "analytics" })).toEqual({ schema: "analytics" });
    expect(useWorkspace.getState()).toMatchObject({ schema: "analytics", tabs: [expect.objectContaining({ schema: "analytics" })] });
  });

  it("returns compact context with the current section and target", () => {
    const { control, queryClient } = setup();
    queryClient.setQueryData(["connections"], [{ id: "c1", name: "MySQL", database_type: "mysql", database: "", readonly: false, has_password: false, created_at: "", updated_at: "" }]);
    queryClient.setQueryData(["sessions"], [{ connection_id: "c1", database: "shop", connected_databases: ["shop"], database_type: "mysql", connected_at: "t1" }]);
    useWorkspace.setState({
      activeConnectionId: "c1", database: "shop", schema: "",
      tabs: [{ id: "sql-1", kind: "sql", title: "查询 1", connectionId: "c1", database: "shop" }], activeTabId: "sql-1",
    });
    expect(control.getContext?.()).toEqual({
      section: "home",
      views: { toolbox: "qrcode" },
      target: { name: "MySQL", database: "shop", schema: "", dialect: "mysql" },
    });
  });

  it("resolves the current target from workspace tabs and cached sessions", () => {
    const { control, queryClient } = setup();
    queryClient.setQueryData(["connections"], [{ id: "c1", name: "MySQL", database_type: "mysql", database: "", readonly: false, has_password: false, created_at: "", updated_at: "" }]);
    queryClient.setQueryData(["sessions"], [{ connection_id: "c1", database: "shop", connected_databases: ["shop"], database_type: "mysql", connected_at: "t1" }]);
    useWorkspace.setState({
      activeConnectionId: "c1", database: "shop", schema: "",
      tabs: [{ id: "sql-1", kind: "sql", title: "查询 1", connectionId: "c1", database: "shop" }], activeTabId: "sql-1",
    });
    expect(control.getTarget?.()).toMatchObject({ id: "c1", database: "shop", dialect: "mysql", connectedAt: "t1" });
    queryClient.setQueryData(["redis-status"], { profiles: [], session: { token: "rt", profile: { id: "r1", name: "Redis", readonly: false, database: 2 } } });
    useWorkspace.setState({
      tabs: [{ id: "redis-1", kind: "redis", title: "Redis", connectionId: "r1", database: "2" }], activeTabId: "redis-1",
    });
    expect(control.getTarget?.()).toMatchObject({ id: "r1", database: "DB 2", dialect: "redis", connectedAt: "rt" });
  });

  it("runs read-only Docker tools and confirms container and image mutations", async () => {
    const { control } = setup();
    const id = "a1b2c3d4e5f6a1b2c3d4e5f6";
    vi.mocked(invoke).mockResolvedValueOnce([{ id }]);
    expect(await control.run("ops.docker", {})).toEqual({ containers: [{ id }] });
    expect(invoke).toHaveBeenLastCalledWith("list_docker_containers");

    expect(await control.confirmationFor?.("ops.docker_inspect", { container_id: id })).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce({ id });
    expect(await control.run("ops.docker_inspect", { container_id: id })).toEqual({ id });
    expect(invoke).toHaveBeenLastCalledWith("inspect_docker_container", { containerId: id });

    vi.mocked(invoke).mockResolvedValueOnce("ok");
    await control.run("ops.docker_logs", { container_id: id, tail: 100 });
    expect(invoke).toHaveBeenLastCalledWith("read_docker_logs", { containerId: id, tail: 100 });
    await expect(control.run("ops.docker_inspect", { container_id: "bad" })).rejects.toThrow("container_id");
    await expect(control.run("ops.docker_stats", { container_id: "a1b2c3d4e5f6;rm" })).rejects.toThrow("container_id");

    expect(await control.confirmationFor?.("ops.docker_start", { container_id: id })).toMatchObject({ title: "启动 Docker 容器", confirmText: "启动容器" });
    expect(await control.confirmationFor?.("ops.docker_stop", { container_id: id })).toMatchObject({ title: "停止 Docker 容器", confirmText: "停止容器" });
    expect(await control.confirmationFor?.("ops.docker_restart", { container_id: id })).toMatchObject({ title: "重启 Docker 容器" });
    expect(await control.confirmationFor?.("ops.docker_remove", { container_id: id })).toMatchObject({ title: "删除 Docker 容器", confirmText: "删除容器" });
    expect(await control.confirmationFor?.("ops.docker_pull", { reference: "nginx:latest" })).toMatchObject({ title: "确认拉取 Docker 镜像" });
    expect(await control.confirmationFor?.("ops.docker_remove_image", { image: "nginx:latest" })).toMatchObject({ title: "确认删除 Docker 镜像" });
    expect(await control.confirmationFor?.("ops.docker_build", { context: "C:\\app", tag: "demo:1" })).toMatchObject({ title: "确认构建 Docker 镜像" });

    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    expect(await control.run("ops.docker_stop", { container_id: id })).toEqual({ container_id: id, action: "stop" });
    expect(invoke).toHaveBeenLastCalledWith("docker_container_action", { containerId: id, action: "stop" });

    vi.mocked(invoke).mockResolvedValueOnce({ success: true, output: "x".repeat(5000) });
    const built = await control.run("ops.docker_build", { context: "C:\\app", tag: "demo:1", build_args: ["A=1"], no_cache: true });
    expect(invoke).toHaveBeenLastCalledWith("build_docker_image", {
      request: { context: "C:\\app", dockerfile: undefined, tag: "demo:1", target: undefined, buildArgs: ["A=1"], noCache: true },
    });
    expect(built).toEqual({ success: true, output: "x".repeat(3000) });
  });
});
