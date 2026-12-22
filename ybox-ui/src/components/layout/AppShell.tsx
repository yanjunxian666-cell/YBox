import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { Database } from "lucide-react";
import { api, isTauri } from "@/services/tauri";
import { useWorkspace, type WorkspacePane, type WorkspacePaneWidths, type WorkspaceTab } from "@/stores/workspace";
import { useRedisUi } from "@/stores/redis";
import type { DatabaseType, RecentTable, SavedConnection, SessionInfo, SqlHistoryEntry, WorkspaceSnapshot } from "@/types/domain";
import { useTheme } from "@/hooks/useTheme";
import { toast } from "sonner";
import { ConnectionDialog } from "@/features/connections/ConnectionDialog";
import { databaseMeta } from "@/features/connections/connection-catalog";
import { TableStructure } from "@/features/database/TableStructure";
import { CreateTableDialog } from "@/features/database/CreateTableDialog";
import { Inspector } from "./Inspector";
import { SearchDialog } from "./SearchDialog";
import { Sidebar, type ConnectionSelection } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { Topbar } from "./Topbar";
import { Welcome } from "./Welcome";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { SuiteNavigation, type SuiteSection } from "./SuiteNavigation";
import { redisKey, useRedisPermission, useRedisStatus, type Profile as RedisProfile, type Session as RedisSession, type Status as RedisStatus } from "@/features/redis/redis-api";
import { RedisDialog } from "@/features/redis/RedisDialog";
import type { HomeConnection, WorkbenchTarget } from "@/pages/HomePage";
import type { Profile as ServerProfile } from "@/features/operations/profiles";
import { createAgentControl } from "@/features/assistant/agent-control";
import { cn, quoteIdent, errorMessage } from "@/lib/utils";
import { useSuite } from "@/stores/suite";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { WorkspaceResizeHandle } from "./WorkspaceResizeHandle";
import type { ConnectionTone } from "@/features/connections/ConnectionIcon";

type WorkspaceSection = SuiteSection;

const SqlWorkspaceTab = lazy(async () => ({ default: (await import("./SqlWorkspaceTab")).SqlWorkspaceTab }));
const ErDiagram = lazy(async () => ({ default: (await import("@/features/er-diagram")).ErDiagram }));
const OverviewPage = lazy(async () => ({ default: (await import("@/pages/OverviewPage")).OverviewPage }));
const SettingsPage = lazy(async () => ({ default: (await import("@/pages/SettingsPage")).SettingsPage }));
const DataBrowserPage = lazy(async () => ({ default: (await import("@/pages/DataBrowserPage")).DataBrowserPage }));
const RedisPage = lazy(async () => ({ default: (await import("@/pages/RedisPage")).RedisPage }));
const HomePage = lazy(async () => ({ default: (await import("@/pages/HomePage")).HomePage }));
const OperationsPage = lazy(async () => ({ default: (await import("@/pages/OperationsPage")).OperationsPage }));
const TestingPage = lazy(async () => ({ default: (await import("@/pages/TestingPage")).TestingPage }));
const ToolboxPage = lazy(async () => ({ default: (await import("@/pages/ToolboxPage")).ToolboxPage }));
const DockerPage = lazy(async () => ({ default: (await import("@/pages/DockerPage")).DockerPage }));
const AssistantPanel = lazy(async () => ({ default: (await import("@/features/assistant")).AssistantPanel }));

const paneLayouts = {
  sidebar: { id: "workspace-sidebar", label: "调整连接侧栏宽度", initial: 232, min: 196, max: 460 },
  inspector: { id: "workspace-inspector", label: "调整属性面板宽度", initial: 260, min: 164, max: 540 },
  assistant: { id: "workspace-assistant", label: "调整 AI 面板宽度", initial: 380, min: 248, max: 860 },
};

function measurePanes(frameWidth: number, visible: WorkspacePane[], preferred: WorkspacePaneWidths) {
  const budget = Math.max(0, frameWidth - Math.min(320, Math.round(frameWidth * 0.34)) - visible.length * 6);
  const minimumTotal = visible.reduce((total, pane) => total + paneLayouts[pane].min, 0);
  const minimumRatio = minimumTotal > budget ? budget / minimumTotal : 1;
  const panes = visible.map((pane) => {
    const config = paneLayouts[pane];
    const min = Math.floor(config.min * minimumRatio);
    const preferredWidth = preferred[pane];
    const width = typeof preferredWidth === "number" && Number.isFinite(preferredWidth) ? preferredWidth : config.initial;
    const desired = Math.min(config.max, Math.max(min, width));
    return { pane, min, desired };
  });
  const minimumUsed = panes.reduce((total, entry) => total + entry.min, 0);
  const desiredExtra = panes.reduce((total, entry) => total + entry.desired - entry.min, 0);
  const ratio = desiredExtra ? Math.min(1, (budget - minimumUsed) / desiredExtra) : 0;
  const sizes = panes.map((entry) => ({ ...entry, width: Math.floor(entry.min + (entry.desired - entry.min) * ratio) }));
  return { sizes, spare: budget - sizes.reduce((total, entry) => total + entry.width, 0) };
}

function getActiveDatabase(session?: SessionInfo) {
  return session?.active_database ?? session?.database ?? "";
}

function isWorkspaceTab(tab?: WorkspaceTab) {
  return Boolean(tab && (tab.kind === "redis" || (tab.connectionId && tab.database)));
}

function sqlAddress(connection: SavedConnection) {
  if (connection.database_type === "sqlite") {
    return connection.database.split(/[\\/]/).pop() || connection.database || "SQLite";
  }
  return `${connection.host || "localhost"}:${connection.port ?? ""}`;
}

export function AppShell() {
  useTheme();
  const queryClient = useQueryClient();
  const state = useWorkspace();
  const activeConnectionId = state.activeConnectionId;
  const database = state.database;
  const schema = state.schema;
  const tabs = state.tabs;
  const activeTabId = state.activeTabId;
  const [connectionDialog, setConnectionDialog] = useState(false);
  const [editingConnection, setEditingConnection] = useState<SavedConnection | null>(null);
  const [editingRedis, setEditingRedis] = useState<RedisProfile | null>(null);
  const [initialConnectionType, setInitialConnectionType] = useState<DatabaseType>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const section = useSuite((state) => state.section);
  const toolboxTool = useSuite((state) => state.toolboxTool);
  const qrConfig = useSuite((state) => state.qrConfig);
  const speedCommand = useSuite((state) => state.speedCommand);
  const testingView = useSuite((state) => state.testingView);
  const operationsTab = useSuite((state) => state.operationsTab);
  const operationsServerCommand = useSuite((state) => state.operationsServerCommand);
  const operationsCreateCommand = useSuite((state) => state.operationsCreateCommand);
  const dockerView = useSuite((state) => state.dockerView);
  const settingsCategory = useSuite((state) => state.settingsCategory);
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const viewsRef = useRef({ toolbox: toolboxTool, testing: testingView, operations: operationsTab, docker: dockerView, settings: settingsCategory });
  viewsRef.current = { toolbox: toolboxTool, testing: testingView, operations: operationsTab, docker: dockerView, settings: settingsCategory };
  const [selectedConnection, setSelectedConnection] = useState<ConnectionSelection | null>(null);
  const [workbenchFocus, setWorkbenchFocus] = useState(false);
  const [connectingTarget, setConnectingTarget] = useState<string | null>(null);
  const databaseVisible = section === "home" || section === "database";
  const redisQuery = useRedisStatus(databaseVisible);
  const redisSession = redisQuery.data?.session;
  const redisProfiles = redisQuery.data?.profiles ?? [];
  const redisAllowed = useRedisPermission(section === "database").data === true;
  const [visited, setVisited] = useState<ReadonlySet<WorkspaceSection>>(() => new Set(["home"]));
  useEffect(() => {
    setVisited((current) => current.has(section) ? current : new Set([...current, section]));
  }, [section]);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantLoaded, setAssistantLoaded] = useState(false);
  const workspaceFrame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(1180);
  const [switchingScope, setSwitchingScope] = useState(false);
  const previousConnection = useRef<string | null>(null);

  const { data: connections = [] } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections, enabled: isTauri() });
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, enabled: isTauri() });
  const connection = connections.find((item) => item.id === activeConnectionId);
  const agentSession = sessions.find((item) => item.connection_id === activeConnectionId && item.connected_databases.includes(database));
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  const redisSessionIdRef = useRef(redisSession?.profile.id);
  redisSessionIdRef.current = redisSession?.profile.id;
  const hasWorkspaceTabs = tabs.some(isWorkspaceTab);
  const workbenchShown = section === "home" || !hasWorkspaceTabs || workbenchFocus;
  const { data: recentTables = [] } = useQuery({
    queryKey: ["recentTables"],
    queryFn: api.listRecentTables,
    enabled: isTauri() && workbenchShown,
    staleTime: 15_000,
  });
  const { data: recentSql = [] } = useQuery({
    queryKey: ["sqlHistory", "home"],
    queryFn: () => api.listSqlHistory(6),
    enabled: isTauri() && workbenchShown,
    staleTime: 15_000,
  });
  const databaseActive = section === "database" && hasWorkspaceTabs && !workbenchFocus;
  const databaseReady = Boolean(database && sessions.some((session) =>
    session.connection_id === activeConnectionId && session.connected_databases.includes(database),
  ));
  const activeTabDatabase = activeTab?.database;
  const activeTabDatabaseConnected = Boolean(activeTabDatabase && sessions.some((session) =>
    session.connection_id === activeTab.connectionId && session.connected_databases.includes(activeTabDatabase),
  ));
  const isInScope = (tab: WorkspaceTab) => !tab.connectionId || (databaseReady && tab.connectionId === activeConnectionId && tab.database === database);
  const canUseInspector = Boolean(activeTab && activeTab.kind !== "redis" && isInScope(activeTab) && (activeTab.kind === "structure" || activeTab.kind === "data"));
  const inspectorOpen = Boolean(state.inspectorOpen && canUseInspector && section === "database");
  const frameVisible = databaseVisible || assistantOpen;
  const visiblePanes: WorkspacePane[] = [];
  if (databaseVisible && state.sidebarOpen) visiblePanes.push("sidebar");
  if (inspectorOpen) visiblePanes.push("inspector");
  if (assistantOpen) visiblePanes.push("assistant");
  const { sizes: paneSizes, spare: paneSpare } = measurePanes(frameWidth, visiblePanes, state.paneWidths);
  const paneWidth = (pane: WorkspacePane) => paneSizes.find((entry) => entry.pane === pane)?.width ?? paneLayouts[pane].initial;

  useEffect(() => {
    const frame = workspaceFrame.current;
    if (!frame) return;
    setFrameWidth(frame.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setFrameWidth(Math.floor(entry.contentRect.width)));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const renderResizeHandle = (pane: WorkspacePane) => {
    const sizing = paneSizes.find((entry) => entry.pane === pane);
    if (!sizing) return null;
    const config = paneLayouts[pane];
    return <WorkspaceResizeHandle
      controls={config.id}
      label={config.label}
      width={sizing.width}
      min={sizing.min}
      max={Math.min(config.max, sizing.width + paneSpare)}
      initial={config.initial}
      right={pane !== "sidebar"}
      onResize={(width) => {
        const widths: WorkspacePaneWidths = { ...state.paneWidths };
        // Use the displayed widths when the window has already constrained the saved layout.
        for (const visible of paneSizes) widths[visible.pane] = visible.width;
        widths[pane] = width;
        state.setPaneWidths(widths);
      }}
    />;
  };

  const selectSection = useCallback((next: WorkspaceSection) => {
    setVisited((current) => current.has(next) ? current : new Set([...current, next]));
    useSuite.getState().selectSection(next);
    if (next === "database") setWorkbenchFocus(false);
  }, []);

  const navigate = useCallback((next: string, view?: string) => {
    selectSection(next as WorkspaceSection);
    useSuite.getState().applyView(next, view);
  }, [selectSection]);

  const openSqlWorkspace = useCallback(() => {
    selectSection("database");
    setWorkbenchFocus(false);
  }, [selectSection]);

  const editConnection = useCallback((item: SavedConnection) => {
    setEditingConnection(item);
    setInitialConnectionType(undefined);
    setConnectionDialog(true);
  }, []);

  const openNewConnection = useCallback((type?: DatabaseType) => {
    setEditingConnection(null);
    setInitialConnectionType(type);
    setConnectionDialog(true);
  }, []);

  const openObject = useCallback((kind: "data" | "structure", table: string, targetSchema?: string) => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId: connectionId, database: activeDatabase, schema: activeSchema } = workspace;
    if (!connectionId || !activeDatabase) {
      toast.info("请先连接数据库");
      return;
    }
    workspace.openTab({
      kind,
      title: kind === "data" ? `${table} · 数据` : table,
      table,
      schema: targetSchema ?? activeSchema,
      database: activeDatabase,
      connectionId,
    });
    const connectionName = queryClient.getQueryData<SavedConnection[]>(["connections"])?.find((item) => item.id === connectionId)?.name;
    void api.addRecentTable({
      connection_id: connectionId,
      connection_name: connectionName ?? activeDatabase,
      database: activeDatabase,
      schema: targetSchema ?? activeSchema,
      table,
      visited_at: new Date().toISOString(),
    }).then(() => queryClient.invalidateQueries({ queryKey: ["recentTables"] })).catch(() => undefined);
  }, [queryClient]);

  const openTable = useCallback((table: string, targetSchema?: string) => openObject("structure", table, targetSchema), [openObject]);
  const openData = useCallback((table: string, targetSchema?: string) => openObject("data", table, targetSchema), [openObject]);

  const openEr = useCallback(() => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId: connectionId, database: activeDatabase, schema: activeSchema } = workspace;
    if (!connectionId || !activeDatabase) return toast.info("请先连接数据库");
    if (connectionsRef.current.find((item) => item.id === connectionId)?.database_type === "mongodb") {
      return toast.info("MongoDB 没有表关系图");
    }
    workspace.openTab({ kind: "er", title: "ER 关系图", database: activeDatabase, schema: activeSchema, connectionId });
  }, []);

  const openSql = useCallback((initialSql?: string) => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId: connectionId, database: activeDatabase, schema: activeSchema } = workspace;
    if (!connectionId || !activeDatabase) return toast.info("请先连接数据库");
    if (connectionsRef.current.find((item) => item.id === connectionId)?.database_type === "mongodb") {
      const existing = workspace.tabs.find(
        (tab) => tab.kind === "overview" && tab.connectionId === connectionId && tab.database === activeDatabase,
      );
      if (existing) {
        workspace.setActiveTab(existing.id);
      } else {
        const id = workspace.openTab({
          kind: "overview",
          title: "概览",
          database: activeDatabase,
          schema: activeSchema,
          connectionId,
        });
        workspace.setActiveTab(id);
      }
      setWorkbenchFocus(false);
      return;
    }
    const sqlId = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const queryNumbers = workspace.tabs
      .filter((tab) => tab.kind === "sql")
      .map((tab) => Number(/^查询 (\d+)$/.exec(tab.title)?.[1] ?? 0));
    const id = workspace.openTab({
      kind: "sql",
      title: `查询 ${Math.max(0, ...queryNumbers) + 1}`,
      database: activeDatabase,
      schema: activeSchema,
      connectionId,
      sqlId,
      initialSql,
    });
    workspace.setActiveTab(id);
    const placeholder = workspace.tabs.find((tab) => tab.id === "welcome" && !tab.connectionId);
    if (placeholder && placeholder.id !== id) workspace.closeTab(placeholder.id);
  }, []);

  const rememberSession = useCallback(async (session: SessionInfo) => {
    await queryClient.cancelQueries({ queryKey: ["sessions"], exact: true });
    queryClient.setQueryData<SessionInfo[]>(["sessions"], (current = []) => [
      ...current.filter((item) => item.connection_id !== session.connection_id),
      session,
    ]);
  }, [queryClient]);

  const openDatabaseSession = useCallback(async (connectionId: string, targetDatabase?: string) => {
    const liveSessions = await api.listSessions();
    let session = liveSessions.find((item) => item.connection_id === connectionId) ?? await api.connect(connectionId, false);
    await rememberSession(session);
    const target = targetDatabase && session.database_type === "sqlite" ? "main" : targetDatabase;
    if (target && (getActiveDatabase(session) !== target || !session.connected_databases.includes(target))) {
      const reconnecting = !session.connected_databases.includes(target);
      session = await api.selectDatabase(connectionId, target);
      await rememberSession(session);
      if (reconnecting) {
        const queryKeys = ["tables", "overview", "sql-model", "schemas", "object-counts", "tableMetadata"]
          .map((key) => [key, connectionId, target]);
        void Promise.all([
          ...queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
          queryClient.invalidateQueries({ queryKey: ["table-data", { connection_id: connectionId, database: target }] }),
        ]);
      }
    }
    return session;
  }, [queryClient, rememberSession]);

  const openSqlConnection = useCallback(async (item: SavedConnection) => {
    try {
      const liveSessions = await api.listSessions();
      let session = liveSessions.find((entry) => entry.connection_id === item.id);
      if (!session) {
        session = await api.connect(item.id);
        await rememberSession(session);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["sessions"] }),
          queryClient.invalidateQueries({ queryKey: ["databases", item.id] }),
          queryClient.invalidateQueries({ queryKey: ["schemas", item.id] }),
        ]);
      }
      const selectedDatabase = getActiveDatabase(session);
      const workspace = useWorkspace.getState();
      workspace.setConnection(item.id, selectedDatabase, "");
      setSelectedConnection({ kind: "sql", id: item.id });
      setWorkbenchFocus(false);
      selectSection("database");
      if (selectedDatabase) {
        const current = useWorkspace.getState();
        const existing = current.tabs.find((tab) => tab.kind !== "redis" && tab.connectionId === item.id && tab.database === selectedDatabase);
        if (existing) current.setActiveTab(existing.id);
        else openSql();
      }
    } catch (reason) {
      toast.error("连接失败", { description: errorMessage(reason) });
      throw reason;
    }
  }, [openSql, queryClient, rememberSession, selectSection]);

  const openRecentTable = useCallback(async (recent: RecentTable) => {
    const item = connections.find((entry) => entry.id === recent.connection_id);
    if (!item) {
      toast.error("最近访问的连接已不存在");
      return;
    }
    try {
      const session = await openDatabaseSession(item.id, recent.database);
      const workspace = useWorkspace.getState();
      workspace.setConnection(item.id, getActiveDatabase(session), recent.schema ?? "");
      setSelectedConnection({ kind: "sql", id: item.id });
      setWorkbenchFocus(false);
      selectSection("database");
      openData(recent.table, recent.schema);
    } catch (reason) {
      toast.error("无法打开最近访问的表", { description: errorMessage(reason) });
    }
  }, [connections, openData, openDatabaseSession, selectSection]);

  const openRecentSql = useCallback(async (entry: SqlHistoryEntry) => {
    const item = connections.find((candidate) => candidate.id === entry.connection_id);
    if (!item) {
      toast.error("该 SQL 对应的连接已不存在");
      return;
    }
    try {
      const session = await openDatabaseSession(item.id, entry.database);
      const workspace = useWorkspace.getState();
      workspace.setConnection(item.id, getActiveDatabase(session), "");
      setSelectedConnection({ kind: "sql", id: item.id });
      setWorkbenchFocus(false);
      selectSection("database");
      openSql(entry.sql);
    } catch (reason) {
      toast.error("无法打开历史 SQL", { description: errorMessage(reason) });
    }
  }, [connections, openDatabaseSession, openSql, selectSection]);

  const selectSqlDatabase = useCallback(async (connectionId: string, targetDatabase: string) => {
    const session = await openDatabaseSession(connectionId, targetDatabase);
    const selectedDatabase = getActiveDatabase(session);
    const workspace = useWorkspace.getState();
    workspace.setConnection(connectionId, selectedDatabase, "");
    setSelectedConnection({ kind: "sql", id: connectionId });
    setWorkbenchFocus(false);
    selectSection("database");
    const current = useWorkspace.getState();
    const existing = current.tabs.find((tab) => tab.kind !== "redis" && tab.connectionId === connectionId && tab.database === selectedDatabase);
    if (existing) current.setActiveTab(existing.id);
    else openSql();
  }, [openDatabaseSession, openSql, selectSection]);

  const disconnectSqlConnection = useCallback(async (connectionId: string) => {
    await api.disconnect(connectionId);
    await queryClient.cancelQueries({ queryKey: ["sessions"], exact: true });
    queryClient.setQueryData<SessionInfo[]>(["sessions"], (current = []) => current.filter((session) => session.connection_id !== connectionId));
    const workspace = useWorkspace.getState();
    if (workspace.activeConnectionId === connectionId) workspace.setConnection(null);
    await queryClient.invalidateQueries({ queryKey: ["sessions"] });
  }, [queryClient]);

  const openRedisSession = useCallback(async (session: RedisSession) => {
    const cached = queryClient.getQueryData<RedisStatus>(redisKey);
    queryClient.setQueryData<RedisStatus>(redisKey, { profiles: cached?.profiles ?? [session.profile], session });
    await queryClient.invalidateQueries({ queryKey: redisKey });
    const workspace = useWorkspace.getState();
    const title = session.profile.name || "Redis";
    const existing = workspace.tabs.find((tab) => tab.kind === "redis" && tab.connectionId === session.profile.id);
    if (existing) {
      workspace.updateTab(existing.id, { title, database: String(session.profile.database) });
      workspace.setActiveTab(existing.id);
    } else {
      workspace.openTab({
        kind: "redis",
        title,
        connectionId: session.profile.id,
        database: String(session.profile.database),
      });
    }
    setSelectedConnection({ kind: "redis", id: session.profile.id });
    setWorkbenchFocus(false);
    selectSection("database");
  }, [queryClient, selectSection]);

  const connectRedis = useCallback(async (profile: RedisProfile) => {
    const live = queryClient.getQueryData<RedisStatus>(redisKey)?.session;
    if (live && live.profile.id === profile.id) {
      await openRedisSession(live);
      return;
    }
    try {
      const session = await invoke<RedisSession | null>("redis_open", { profile, password: null, clear: false, test: false });
      if (session) await openRedisSession(session);
    } catch (reason) {
      toast.error("Redis 连接失败", { description: errorMessage(reason) });
      throw reason;
    }
  }, [openRedisSession, queryClient]);

  const disconnectRedis = useCallback(async (profile: RedisProfile) => {
    const live = queryClient.getQueryData<RedisStatus>(redisKey)?.session;
    try {
      if (live && live.profile.id === profile.id) {
        await invoke("redis_disconnect", { token: live.token });
      }
      queryClient.setQueryData<RedisStatus>(redisKey, (current) => current ? { ...current, session: null } : current);
      await queryClient.invalidateQueries({ queryKey: redisKey });
      useRedisUi.getState().setSelectedKey(null);
      const workspace = useWorkspace.getState();
      const tab = workspace.tabs.find((entry) => entry.kind === "redis" && entry.connectionId === profile.id);
      if (tab) workspace.closeTab(tab.id);
      toast.success(`已断开 ${profile.name}`);
    } catch (reason) {
      toast.error("断开失败", { description: errorMessage(reason) });
    }
  }, [queryClient]);

  const redisRemoved = useCallback((id: string) => {
    useRedisUi.getState().setSelectedKey(null);
    const workspace = useWorkspace.getState();
    const tab = workspace.tabs.find((entry) => entry.kind === "redis" && entry.connectionId === id);
    if (tab) workspace.closeTab(tab.id);
  }, []);

  const openRedisKey = useCallback((key: string) => {
    useRedisUi.getState().setSelectedKey(key);
    const live = queryClient.getQueryData<RedisStatus>(redisKey)?.session;
    if (live) void openRedisSession(live);
  }, [openRedisSession, queryClient]);

  const openServerFromSidebar = useCallback((server: ServerProfile, action: "select" | "terminal") => {
    setVisited((current) => current.has("operations") ? current : new Set([...current, "operations"]));
    useSuite.getState().openServer(server.id, action);
  }, []);

  const manageServers = useCallback(() => {
    selectSection("operations");
    useSuite.getState().setOperationsTab("servers");
  }, [selectSection]);

  useEffect(() => {
    if (activeConnectionId && connections.some((item) => item.id === activeConnectionId)) {
      setSelectedConnection({ kind: "sql", id: activeConnectionId });
    }
  }, [activeConnectionId, connections]);

  useEffect(() => {
    if (redisSession) setSelectedConnection({ kind: "redis", id: redisSession.profile.id });
  }, [redisSession?.profile.id]);

  useEffect(() => {
    setWorkbenchFocus(false);
  }, [activeTabId]);

  useEffect(() => {
    const workspaceTabs = useWorkspace.getState().tabs;
    const tab = workspaceTabs.find((entry) => entry.id === activeTabId) ?? workspaceTabs[0];
    if (!tab) return;
    if (tab.kind === "redis") {
      const profileId = redisSessionIdRef.current;
      if (profileId && tab.connectionId === profileId) {
        setSelectedConnection({ kind: "redis", id: profileId });
      }
      return;
    }
    if (tab.connectionId && connectionsRef.current.some((item) => item.id === tab.connectionId)) {
      setSelectedConnection({ kind: "sql", id: tab.connectionId });
    }
    // 仅在活动标签变化时同步选中项，避免覆盖用户刚点击的未连接项。
  }, [activeTabId]);

  useEffect(() => {
    if (!redisSession) return;
    const workspace = useWorkspace.getState();
    const tab = workspace.tabs.find((entry) => entry.kind === "redis" && entry.connectionId === redisSession.profile.id);
    if (!tab) return;
    const title = redisSession.profile.name || "Redis";
    const tabDatabase = String(redisSession.profile.database);
    if (tab.database !== tabDatabase || tab.title !== title) {
      workspace.updateTab(tab.id, { database: tabDatabase, title });
    }
  }, [redisSession]);

  const changeSqlDatabase = useCallback(async (tab: WorkspaceTab, targetDatabase: string) => {
    const connectionId = tab.connectionId;
    if (!connectionId || targetDatabase === tab.database) return;
    try {
      const session = await api.selectDatabase(connectionId, targetDatabase);
      const selectedDatabase = getActiveDatabase(session);
      await rememberSession(session);
      const workspace = useWorkspace.getState();
      useWorkspace.setState({
        ...(workspace.activeConnectionId === connectionId ? { database: selectedDatabase, schema: "" } : {}),
        tabs: workspace.tabs.map((entry) => entry.id === tab.id ? { ...entry, database: selectedDatabase, schema: "" } : entry),
      });
      await Promise.all(["tables", "overview", "er", "sql-model", "schemas"].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key, connectionId, selectedDatabase] }),
      ));
      toast.success(`已切换数据库：${selectedDatabase}`);
    } catch (reason) {
      toast.error("切换数据库失败", { description: errorMessage(reason) });
      throw reason;
    }
  }, [queryClient, rememberSession]);

  const activateTabScope = async (tab: WorkspaceTab) => {
    if (switchingScope || !tab.connectionId || !tab.database) return;
    setSwitchingScope(true);
    const connectionId = tab.connectionId;
    const before = useWorkspace.getState();
    try {
      const session = await openDatabaseSession(connectionId, tab.database);
      const selectedDatabase = getActiveDatabase(session);
      const current = useWorkspace.getState();
      if (current.activeConnectionId === before.activeConnectionId && current.database === before.database && current.activeTabId === before.activeTabId) {
        previousConnection.current = `${connectionId}:${selectedDatabase}`;
        if (tab.database !== selectedDatabase) current.updateTab(tab.id, { database: selectedDatabase });
        current.setConnection(connectionId, selectedDatabase, tab.schema);
      }
    } catch (reason) {
      toast.error("无法打开标签所在的数据库", { description: errorMessage(reason) });
    } finally {
      setSwitchingScope(false);
    }
  };

  const openOverview = useCallback(() => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId: connectionId, database: activeDatabase, schema: activeSchema } = workspace;
    if (!connectionId || !activeDatabase) {
      workspace.openTab({ id: "welcome", kind: "overview", title: "概览" });
      return;
    }
    workspace.openTab({ kind: "overview", title: "概览", database: activeDatabase, schema: activeSchema, connectionId });
  }, []);

  useEffect(() => {
    if (!activeConnectionId) {
      previousConnection.current = null;
      return;
    }
    const scopeKey = `${activeConnectionId}:${database}`;
    if (!databaseReady || previousConnection.current === scopeKey) return;
    previousConnection.current = scopeKey;
    if (activeTab?.connectionId === activeConnectionId && activeTab.database === database) return;
    const existing = tabs.find((tab) => tab.kind !== "redis" && tab.connectionId === activeConnectionId && tab.database === database);
    if (existing) useWorkspace.getState().setActiveTab(existing.id);
    else openSql();
  }, [activeConnectionId, activeTab, database, databaseReady, openSql, tabs]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSqlWorkspace();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [openSqlWorkspace]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const initialWorkspace = useWorkspace.getState();
    if (initialWorkspace.activeConnectionId || initialWorkspace.activeTabId !== "welcome") {
      setWorkspaceReady(true);
      return;
    }
    const canRestore = () => {
      const current = useWorkspace.getState();
      return !cancelled && current.activeConnectionId === initialWorkspace.activeConnectionId
        && current.database === initialWorkspace.database && current.tabs === initialWorkspace.tabs
        && current.activeTabId === initialWorkspace.activeTabId;
    };
    void api.getWorkspace().then((workspace) => {
      if (!workspace || !canRestore()) return;
      // Restore tabs only. Nothing is dialed until the user clicks a connection.
      const savedConnectionId = workspace.active_connection_id;
      const types = new Map((queryClient.getQueryData<SavedConnection[]>(["connections"]) ?? [])
        .map((item) => [item.id, item.database_type]));
      const restoredTabs: WorkspaceTab[] = workspace.tabs.map((tab, index) => {
        const connectionId = tab.connection_id ?? savedConnectionId;
        const tabDatabase = tab.database ?? workspace.database;
        const connectionType = connectionId ? types.get(connectionId) : undefined;
        return {
          ...tab,
          schema: tab.schema ?? workspace.schema,
          database: tabDatabase && connectionType === "sqlite" ? "main" : tabDatabase,
          connectionId,
          sqlId: tab.kind === "sql" ? `restored-sql-${index}` : undefined,
        };
      });
      const validTabs = restoredTabs.filter((tab) => tab.kind !== "settings" && tab.connectionId && tab.database);
      if (!validTabs.length) return;
      useWorkspace.setState({
        tabs: validTabs,
        activeTabId: validTabs.find((tab) => tab.id === workspace.active_tab_id)?.id ?? validTabs[0].id,
      });
      toast.success("已恢复上次工作区", { description: "连接保持断开，点击左侧连接后继续" });
    }).catch(() => undefined).finally(() => {
      if (!cancelled) setWorkspaceReady(true);
    });
    return () => { cancelled = true; };
  }, [queryClient]);

  useEffect(() => {
    if (!isTauri() || !workspaceReady || !tabs.length) return;
    const timeout = window.setTimeout(() => {
      const snapshot: WorkspaceSnapshot = {
        active_connection_id: activeConnectionId ?? undefined,
        database,
        schema,
        tabs: tabs.map(({ id, kind, title, table, schema: tabSchema, database: tabDatabase, connectionId: tabConnectionId }) => ({ id, kind, title, table, schema: tabSchema, database: tabDatabase, connection_id: tabConnectionId })),
        active_tab_id: activeTabId ?? undefined,
      };
      void api.saveWorkspace(snapshot).catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(timeout);
  }, [activeConnectionId, activeTabId, database, schema, tabs, workspaceReady]);

  const selection = (() => {
    if (selectedConnection) {
      if (selectedConnection.kind === "sql" && connections.some((item) => item.id === selectedConnection.id)) return selectedConnection;
      if (selectedConnection.kind === "redis" && redisProfiles.some((item) => item.id === selectedConnection.id)) return selectedConnection;
    }
    if (activeConnectionId && connections.some((item) => item.id === activeConnectionId)) return { kind: "sql" as const, id: activeConnectionId };
    if (redisSession && redisProfiles.some((item) => item.id === redisSession.profile.id)) return { kind: "redis" as const, id: redisSession.profile.id };
    if (connections[0]) return { kind: "sql" as const, id: connections[0].id };
    if (redisProfiles[0]) return { kind: "redis" as const, id: redisProfiles[0].id };
    return null;
  })();

  const workbenchTarget: WorkbenchTarget | undefined = (() => {
    if (!selection) return undefined;
    if (selection.kind === "sql") {
      const item = connections.find((entry) => entry.id === selection.id);
      if (!item) return undefined;
      return {
        kind: "sql",
        id: item.id,
        name: item.name,
        address: sqlAddress(item),
        tone: item.database_type as ConnectionTone,
        connected: sessions.some((session) => session.connection_id === item.id),
      };
    }
    const profile = redisProfiles.find((entry) => entry.id === selection.id);
    if (!profile) return undefined;
    return {
      kind: "redis",
      id: profile.id,
      name: profile.name,
      address: `${profile.host}:${profile.port}`,
      tone: "redis",
      connected: redisSession?.profile.id === profile.id,
    };
  })();

  const homeConnections: HomeConnection[] = [
    ...connections.map((item) => ({
      kind: "sql" as const,
      id: item.id,
      name: item.name,
      address: sqlAddress(item),
      tone: item.database_type as ConnectionTone,
      connected: sessions.some((session) => session.connection_id === item.id),
      engine: databaseMeta[item.database_type].label,
      readonly: item.readonly,
      database: item.database_type !== "sqlite" && item.database ? `库 ${item.database}` : undefined,
    })),
    ...redisProfiles.map((profile) => ({
      kind: "redis" as const,
      id: profile.id,
      name: profile.name,
      address: `${profile.host}:${profile.port}`,
      tone: "redis" as const,
      connected: redisSession?.profile.id === profile.id,
      engine: "Redis",
      readonly: profile.readonly,
      database: `DB ${profile.database}`,
    })),
  ];

  const selectConnection = useCallback((next: ConnectionSelection) => {
    setSelectedConnection(next);
    if (section === "database") setWorkbenchFocus(true);
  }, [section]);

  const connectWorkbench = useCallback(async (target: WorkbenchTarget) => {
    const key = `${target.kind}:${target.id}`;
    setConnectingTarget(key);
    try {
      if (target.kind === "sql") {
        const item = connections.find((entry) => entry.id === target.id);
        if (item) await openSqlConnection(item);
      } else {
        const profile = redisProfiles.find((entry) => entry.id === target.id);
        if (profile) await connectRedis(profile);
      }
    } catch {
      // 连接函数已提示具体错误。
    } finally {
      setConnectingTarget(null);
    }
  }, [connectRedis, connections, openSqlConnection, redisProfiles]);

  const editWorkbench = useCallback((target: WorkbenchTarget) => {
    if (target.kind === "sql") {
      const item = connections.find((entry) => entry.id === target.id);
      if (item) editConnection(item);
    } else {
      const profile = redisProfiles.find((entry) => entry.id === target.id);
      if (profile) setEditingRedis(profile);
    }
  }, [connections, editConnection, redisProfiles]);

  const agentControl = useMemo(() => createAgentControl({
    queryClient,
    section: () => sectionRef.current,
    views: () => viewsRef.current,
    navigate,
    openSqlConnection,
    selectSqlDatabase,
    disconnectSqlConnection,
    connectRedisProfile: connectRedis,
    disconnectRedisProfile: disconnectRedis,
    openOverview,
    openEr,
    openSql,
    openTable,
    openData,
    openRedisKey,
    updateQrConfig: useSuite.getState().updateQrConfig,
    commandSpeed: useSuite.getState().commandSpeed,
  }), [queryClient, navigate, openSqlConnection, selectSqlDatabase, disconnectSqlConnection, connectRedis, disconnectRedis, openOverview, openEr, openSql, openTable, openData, openRedisKey]);

  const assistantTarget = activeTab?.kind === "redis"
    ? (redisSession && redisAllowed ? {
      id: redisSession.profile.id, name: redisSession.profile.name, database: "DB " + redisSession.profile.database,
      schema: "", dialect: "redis", connectedAt: redisSession.token,
    } : undefined)
    : agentSession && connection ? {
      id: connection.id, name: connection.name, database, schema,
      dialect: agentSession.database_type, connectedAt: agentSession.connected_at,
    } : undefined;

  const renderTab = (tab: WorkspaceTab, active: boolean) => {
    if (!tab.connectionId || !tab.database) {
      if (tab.kind === "settings") return <SettingsPage />;
      return <Welcome onNewConnection={openNewConnection} />;
    }
    if (tab.kind === "redis") return <RedisPage profileId={tab.connectionId} />;
    const tabConnection = connections.find((item) => item.id === tab.connectionId);
    switch (tab.kind) {
      case "overview":
        return <OverviewPage connectionId={tab.connectionId} database={tab.database} schema={tab.schema} connection={tabConnection} onOpenTable={openTable} onOpenData={openData} onOpenEr={openEr} onOpenSql={openSql} />;
      case "structure":
        return <TableStructure connectionId={tab.connectionId} database={tab.database} table={tab.table!} schema={tab.schema} connection={tabConnection} onOpenData={() => openData(tab.table!, tab.schema)} onOpenEr={openEr} onOpenSql={openSql} />;
      case "data":
        return <DataBrowserPage connectionId={tab.connectionId} database={tab.database} table={tab.table!} schema={tab.schema} connection={tabConnection} onOpenStructure={() => openTable(tab.table!, tab.schema)} onOpenQuery={() => {
          const type = tabConnection?.database_type;
          const qualifier = type === "mysql" ? tab.database : type === "postgres" ? tab.schema || "public" : tab.schema;
          const target = [qualifier, tab.table].filter((part): part is string => Boolean(part)).map((part) => quoteIdent(part, type)).join(".");
          openSql(`SELECT * FROM ${target} LIMIT 100;`);
        }} />;
      case "er":
        return <ErDiagram connectionId={tab.connectionId} database={tab.database} schema={tab.schema} onOpenTable={(table) => openData(table.name, table.schema)} />;
      case "sql":
        return (
          <SqlWorkspaceTab
            workspaceTabId={tab.id}
            active={active}
            connectionId={tab.connectionId}
            database={tab.database}
            schema={tab.schema}
            initialSql={tab.initialSql}
            connectionName={tabConnection?.name}
            connectionType={tabConnection?.database_type}
            onDatabaseChange={(target) => changeSqlDatabase(tab, target)}
          />
        );
      case "settings":
        return <SettingsPage />;
      default:
        return <Welcome onNewConnection={openNewConnection} />;
    }
  };

  const workbench = (
    <Suspense fallback={<div role="status" className="grid h-full place-items-center text-xs text-muted-foreground">正在加载工作台…</div>}>
      <HomePage
      onNavigate={section === "home" ? navigate : undefined}
      resumeTitle={isWorkspaceTab(activeTab) ? activeTab?.title : undefined}
      target={workbenchTarget}
      connections={homeConnections}
      connecting={Boolean(workbenchTarget && connectingTarget === `${workbenchTarget.kind}:${workbenchTarget.id}`)}
      connectingId={connectingTarget}
      recentTables={recentTables}
      recentSql={recentSql}
      onConnect={connectWorkbench}
      onEdit={editWorkbench}
      onNewConnection={openNewConnection}
      onSelect={(next) => selectConnection({ kind: next.kind, id: next.id })}
      onOpenRecentTable={openRecentTable}
      onOpenRecentSql={openRecentSql}
      onOpenAssistant={() => { setAssistantLoaded(true); setAssistantOpen(true); }}
    />
    </Suspense>
  );

  const activeIsRedis = activeTab?.kind === "redis";

  return (
    <div className={cn("flex h-full min-h-0 overflow-hidden bg-background text-foreground", state.navigationPosition === "top" && "flex-col")}>
      <SuiteNavigation
        position={state.navigationPosition}
        section={section}
        onChange={selectSection}
        assistantOpen={assistantOpen}
        onToggleAssistant={() => {
          if (!assistantOpen) setAssistantLoaded(true);
          setAssistantOpen((open) => !open);
        }}
        collapsed={state.navigationCollapsed}
        onToggleCollapsed={() => state.setNavigationCollapsed(!state.navigationCollapsed)}
      />
      <div className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", frameVisible && "p-3 min-[1260px]:px-4")}>
        <div ref={workspaceFrame} className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", frameVisible && "rounded-xl border border-border bg-panel shadow-sm")}>
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
            {(visited.has("home") || visited.has("database")) && (
              <SuitePane visible={databaseVisible} framed={false} label="数据库工作台">
                <div className="flex min-h-0 flex-1">
                  {state.sidebarOpen && (
                    <Sidebar
                      width={paneWidth("sidebar")}
                      selected={selection}
                      onSelect={selectConnection}
                      onNewConnection={() => openNewConnection()}
                      onOpenSqlConnection={openSqlConnection}
                      onOpenRedisConnection={connectRedis}
                      onEditSql={editConnection}
                      onEditRedis={(profile) => setEditingRedis(profile)}
                      onDisconnectRedis={disconnectRedis}
                      onRedisRemoved={redisRemoved}
                      onOpenRedisKey={openRedisKey}
                      onCreateTable={() => setCreateTableOpen(true)}
                      onOpenTable={openTable}
                      onOpenData={openData}
                      onOpenSql={openSql}
                      onOverview={openOverview}
                      onOpenEr={openEr}
                      onOpenServer={openServerFromSidebar}
                      onManageServers={manageServers}
                    />
                  )}
                  {databaseVisible && state.sidebarOpen && renderResizeHandle("sidebar")}
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {section === "database" && !workbenchShown && !activeIsRedis && (
                      <Topbar
                        databaseReady={databaseReady}
                        connectionName={connection?.name}
                        connectionType={connection?.database_type}
                        database={database}
                        schema={schema}
                        onSearch={() => setSearchOpen(true)}
                        onOverview={openOverview}
                        onSql={() => openSql()}
                        onEr={openEr}
                        showInspectorToggle={canUseInspector}
                      />
                    )}
                    {section === "database" && hasWorkspaceTabs && <TabBar onActivate={() => setWorkbenchFocus(false)} />}
                    {hasWorkspaceTabs && (
                      <div className={cn("flex min-h-0 flex-1 flex-col", (section === "home" || workbenchShown) && "hidden")}>
                        <div className="relative min-h-0 flex-1">
                          <div className={cn("h-full min-h-0", activeIsRedis && "hidden")}>
                            {tabs.map((tab) => tab.kind !== "redis" && (tab.connectionId === activeConnectionId || isInScope(tab)) && (
                              <DatabaseTabPanel key={tab.id} visible={databaseActive && tab.id === activeTab?.id && isInScope(tab)} title={tab.title}>
                                {renderTab(tab, databaseActive && tab.id === activeTab?.id && isInScope(tab))}
                              </DatabaseTabPanel>
                            ))}
                            {!activeIsRedis && activeTab && !isInScope(activeTab) && (
                              <EmptyState
                                icon={Database}
                                title={activeTabDatabaseConnected ? "此标签属于另一个数据库" : "此标签的数据库已断开"}
                                description={[connections.find((item) => item.id === activeTab.connectionId)?.name, activeTab.database, activeTab.schema].filter(Boolean).join(" / ")}
                                action={activeTabDatabase && (
                                  <Button variant="default" onClick={() => void activateTabScope(activeTab)} disabled={switchingScope}>
                                    {switchingScope ? "正在打开…" : activeTabDatabaseConnected ? "切换到此数据库" : "连接此数据库"}
                                  </Button>
                                )}
                              />
                            )}
                          </div>
                          {tabs.filter((tab) => tab.kind === "redis").map((tab) => (
                            <DatabaseTabPanel key={tab.id} visible={databaseActive && tab.id === activeTab?.id} title={tab.title}>
                              {renderTab(tab, databaseActive && tab.id === activeTab?.id)}
                            </DatabaseTabPanel>
                          ))}
                        </div>
                        {!activeIsRedis && activeTab?.kind !== "data" && <StatusBar />}
                      </div>
                    )}
                    {workbenchShown && workbench}
                  </div>
                  {inspectorOpen && <>
                    {section === "database" && renderResizeHandle("inspector")}
                    <Inspector width={paneWidth("inspector")} />
                  </>}
                </div>
              </SuitePane>
            )}
            {visited.has("operations") && <SuitePane visible={section === "operations"} framed={!frameVisible} label="运维">
              <OperationsPage tab={operationsTab} onTabChange={useSuite.getState().setOperationsTab} visible={section === "operations"} serverCommand={operationsServerCommand} createCommand={operationsCreateCommand} />
            </SuitePane>}
            {visited.has("testing") && <SuitePane visible={section === "testing"} framed={!frameVisible} label="测试">
              <TestingPage visible={section === "testing"} view={testingView} onViewChange={useSuite.getState().setTestingView} />
            </SuitePane>}
            {visited.has("docker") && <SuitePane visible={section === "docker"} framed={!frameVisible} label="Docker容器管理">
              <DockerPage visible={section === "docker"} view={dockerView} onViewChange={useSuite.getState().setDockerView} />
            </SuitePane>}
            {visited.has("toolbox") && <SuitePane visible={section === "toolbox"} framed={!frameVisible} label="工具箱">
              <ToolboxPage
                tool={toolboxTool}
                onToolChange={useSuite.getState().setToolboxTool}
                qrConfig={qrConfig}
                onQrConfigChange={useSuite.getState().updateQrConfig}
                speedCommand={speedCommand}
              />
            </SuitePane>}
            {visited.has("settings") && <SuitePane visible={section === "settings"} framed={false} label="设置">
              <SettingsPage category={settingsCategory} onCategoryChange={useSuite.getState().setSettingsCategory} />
            </SuitePane>}
          </main>
          {renderResizeHandle("assistant")}
          <aside
            id="workspace-assistant"
            aria-label="AI 助手"
            hidden={!assistantOpen}
            style={{ width: `var(--preview-width, ${paneWidth("assistant")}px)` }}
            className="min-h-0 shrink-0 overflow-hidden bg-panel"
          >
            <Suspense fallback={(
              <div role="status" className="grid h-full place-items-center text-xs text-muted-foreground">
                正在加载 AI 助手…
              </div>
            )}>
              {assistantLoaded && (
                <AssistantPanel
                  target={assistantTarget}
                  control={agentControl}
                  active={assistantOpen}
                  onConfigure={() => selectSection("settings")}
                  onClose={() => setAssistantOpen(false)}
                />
              )}
            </Suspense>
          </aside>
        </div>
      </div>
      <ConnectionDialog
        open={connectionDialog}
        onOpenChange={setConnectionDialog}
        connection={editingConnection}
        initialType={initialConnectionType}
        onRedis={(session) => { if (session) void openRedisSession(session); }}
        onConnected={openSqlWorkspace}
      />
      {editingRedis && (
        <RedisDialog
          initial={editingRedis}
          close={() => setEditingRedis(null)}
          connected={(session) => { if (session) void openRedisSession(session); }}
        />
      )}
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} onOpenData={openData} onOpenSql={openSql} />
      {activeConnectionId && databaseReady && connection?.database_type !== "mongodb" && <CreateTableDialog open={createTableOpen} onOpenChange={setCreateTableOpen} connectionId={activeConnectionId} database={database} schema={schema} connection={connection} onCreated={(table) => {
        openData(table, schema);
        void queryClient.invalidateQueries({ queryKey: ["tables", activeConnectionId] });
      }} />}
    </div>
  );
}

function DatabaseTabPanel({ visible, title, children }: { visible: boolean; title: string; children: ReactNode }) {
  const [opened, setOpened] = useState(visible);
  useEffect(() => {
    if (visible) setOpened(true);
  }, [visible]);
  if (!visible && !opened) return null;
  return <div className={cn("h-full", !visible && "hidden")}>
    <ErrorBoundary label={title}>
      <Suspense fallback={<div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">{title}…</div>}>
        {children}
      </Suspense>
    </ErrorBoundary>
  </div>;
}

function SuitePane({ visible, label, framed = true, children }: {
  visible: boolean;
  label: string;
  framed?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className={cn("h-full min-w-0 flex-col overflow-hidden", visible ? "flex" : "hidden", framed && "p-3 min-[1260px]:px-4")}>
      <div className={cn("relative flex min-h-0 flex-1 flex-col overflow-hidden bg-panel", framed && "rounded-xl border border-border shadow-sm")}>
        <ErrorBoundary label={label}>
          <Suspense fallback={<div role="status" className="grid h-full place-items-center text-xs text-muted-foreground">正在加载{label}…</div>}>
            {children}
          </Suspense>
        </ErrorBoundary>
      </div>
    </section>
  );
}
