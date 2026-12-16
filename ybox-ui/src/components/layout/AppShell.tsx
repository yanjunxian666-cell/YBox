import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Layers3 } from "lucide-react";
import { api, isTauri } from "../../services/tauri";
import { useWorkspace, type WorkspacePane, type WorkspacePaneWidths, type WorkspaceTab } from "../../stores/workspace";
import type { DatabaseType, RecentTable, SavedConnection, SessionInfo, SqlHistoryEntry, WorkspaceSnapshot } from "../../types/domain";
import { useTheme } from "../../hooks/useTheme";
import { toast } from "sonner";
import { ConnectionDialog } from "../connections/ConnectionDialog";
import { TableStructure } from "../database/TableStructure";
import { CreateTableDialog } from "../database/CreateTableDialog";
import { Inspector } from "./Inspector";
import { SearchDialog } from "./SearchDialog";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { Topbar } from "./Topbar";
import { Welcome } from "./Welcome";
import { OverviewPage } from "../../pages/OverviewPage";
import { SettingsPage } from "../../pages/SettingsPage";
import { DataBrowserPage } from "../../pages/DataBrowserPage";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { SuiteNavigation, type SuiteSection } from "./SuiteNavigation";
import { useRedisStatus, useRedisPermission } from "../redis/redis-api";
import { RedisPage } from "../../pages/RedisPage";
import { HomePage } from "../../pages/HomePage";
import { OperationsPage } from "../../pages/OperationsPage";
import { TestingPage } from "../../pages/TestingPage";
import { ServicesPage } from "../../pages/ServicesPage";
import { ToolboxPage } from "../../pages/ToolboxPage";
import { AssistantPanel } from "../assistant";
import { cn, quoteIdent } from "../../lib/utils";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { WorkspaceResizeHandle } from "./WorkspaceResizeHandle";

type DatabaseView = "sql" | "redis";
type WorkspaceSection = Exclude<SuiteSection, "database"> | DatabaseView;

const SqlWorkspaceTab = lazy(async () => ({ default: (await import("./SqlWorkspaceTab")).SqlWorkspaceTab }));
const ErDiagram = lazy(async () => ({ default: (await import("../er-diagram")).ErDiagram }));

const paneLayouts = {
  sidebar: { id: "workspace-sidebar", label: "调整数据库资源栏宽度", initial: 245, min: 172, max: 560 },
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
  const [initialConnectionType, setInitialConnectionType] = useState<DatabaseType>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [section, setSection] = useState<WorkspaceSection>("home");
  const [databaseView, setDatabaseView] = useState<DatabaseView>("sql");
  const redis = useRedisStatus(section === "redis").data?.session;
  const redisAllowed = useRedisPermission(section === "redis").data === true;
  const [visited, setVisited] = useState<ReadonlySet<WorkspaceSection>>(() => new Set(["home"]));
  const [assistantOpen, setAssistantOpen] = useState(false);
  const workspaceFrame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(1180);
  const [dockerNavigation, setDockerNavigation] = useState(0);
  const [switchingScope, setSwitchingScope] = useState(false);
  const previousConnection = useRef<string | null>(null);

  const { data: connections = [] } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections, enabled: isTauri() });
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, enabled: isTauri() });
  const connection = connections.find((item) => item.id === activeConnectionId);
  const agentSession = sessions.find(s => s.connection_id === activeConnectionId && s.connected_databases.includes(database));
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const databaseReady = Boolean(database && sessions.some((session) =>
    session.connection_id === activeConnectionId && session.connected_databases.includes(database),
  ));
  const activeTabDatabase = activeTab?.database;
  const activeTabDatabaseConnected = Boolean(activeTabDatabase && sessions.some((session) =>
    session.connection_id === activeTab.connectionId && session.connected_databases.includes(activeTabDatabase),
  ));
  const isInScope = (tab: WorkspaceTab) => !tab.connectionId || (databaseReady && tab.connectionId === activeConnectionId && tab.database === database);
  const canUseInspector = activeTab && isInScope(activeTab) && (activeTab.kind === "structure" || activeTab.kind === "data");
  const sqlOpen = section === "sql";
  const inspectorOpen = Boolean(state.inspectorOpen && canUseInspector);
  const databaseOpen = sqlOpen || section === "redis";
  const frameVisible = databaseOpen || assistantOpen;
  const visiblePanes: WorkspacePane[] = [];
  if (sqlOpen && state.sidebarOpen) visiblePanes.push("sidebar");
  if (sqlOpen && inspectorOpen) visiblePanes.push("inspector");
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
    if (next === "sql" || next === "redis") setDatabaseView(next);
    setVisited((current) => current.has(next) ? current : new Set([...current, next]));
    setSection(next);
  }, []);

  const openSqlWorkspace = useCallback(() => {
    selectSection("sql");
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
    const { activeConnectionId: connectionId, database, schema } = workspace;
    if (!connectionId || !database) {
      toast.info("请先连接数据库");
      return;
    }
    workspace.openTab({
      kind,
      title: kind === "data" ? `${table} · 数据` : table,
      table,
      schema: targetSchema ?? schema,
      database,
      connectionId,
    });
    const connectionName = queryClient.getQueryData<SavedConnection[]>(["connections"])?.find((item) => item.id === connectionId)?.name;
    void api.addRecentTable({
      connection_id: connectionId,
      connection_name: connectionName ?? database,
      database,
      schema: targetSchema ?? schema,
      table,
      visited_at: new Date().toISOString(),
    }).then(() => queryClient.invalidateQueries({ queryKey: ["recentTables"] })).catch(() => undefined);
  }, [queryClient]);

  const openTable = useCallback((table: string, targetSchema?: string) => openObject("structure", table, targetSchema), [openObject]);
  const openData = useCallback((table: string, targetSchema?: string) => openObject("data", table, targetSchema), [openObject]);

  const openEr = useCallback(() => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId, database, schema } = workspace;
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    workspace.openTab({ kind: "er", title: "ER 关系图", database, schema, connectionId: activeConnectionId });
  }, []);

  const openSql = useCallback((initialSql?: string) => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId, database, schema } = workspace;
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    const sqlId = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const queryNumbers = workspace.tabs
      .filter((tab) => tab.kind === "sql")
      .map((tab) => Number(/^查询 (\d+)$/.exec(tab.title)?.[1] ?? 0));
    const id = workspace.openTab({
      kind: "sql",
      title: `查询 ${Math.max(0, ...queryNumbers) + 1}`,
      database,
      schema,
      connectionId: activeConnectionId,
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

  const ensureSession = useCallback(async (connectionId: string, targetDatabase: string) => {
    const session = await openDatabaseSession(connectionId, targetDatabase);
    const selectedDatabase = getActiveDatabase(session);
    useWorkspace.getState().setConnection(connectionId, selectedDatabase, "");
    selectSection("sql");
    return selectedDatabase;
  }, [openDatabaseSession, selectSection]);

  const openRecentTable = useCallback(async (recent: RecentTable) => {
    try {
      const selectedDatabase = await ensureSession(recent.connection_id, recent.database);
      const workspace = useWorkspace.getState();
      const id = workspace.openTab({
        kind: "data",
        title: `${recent.table} · 数据`,
        table: recent.table,
        schema: recent.schema,
        database: selectedDatabase,
        connectionId: recent.connection_id,
      });
      workspace.setActiveTab(id);
      void api.addRecentTable({ ...recent, database: selectedDatabase, visited_at: new Date().toISOString() })
        .then(() => queryClient.invalidateQueries({ queryKey: ["recentTables"] }))
        .catch(() => undefined);
    } catch (reason) {
      toast.error("无法打开最近使用的表", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [ensureSession, queryClient]);

  const openSqlEntry = useCallback(async (entry: SqlHistoryEntry) => {
    try {
      const selectedDatabase = await ensureSession(entry.connection_id, entry.database);
      const workspace = useWorkspace.getState();
      const queryNumbers = workspace.tabs
        .filter((tab) => tab.kind === "sql")
        .map((tab) => Number(/^查询 (\d+)$/.exec(tab.title)?.[1] ?? 0));
      const id = workspace.openTab({
        kind: "sql",
        title: `查询 ${Math.max(0, ...queryNumbers) + 1}`,
        database: selectedDatabase,
        schema: "",
        connectionId: entry.connection_id,
        sqlId: `history-${entry.id}-${Date.now()}`,
        initialSql: entry.sql,
      });
      workspace.setActiveTab(id);
      const placeholder = workspace.tabs.find((tab) => tab.id === "welcome" && !tab.connectionId);
      if (placeholder && placeholder.id !== id) workspace.closeTab(placeholder.id);
    } catch (reason) {
      toast.error("无法打开历史查询", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [ensureSession]);

  const openNewQuery = useCallback(() => {
    if (!activeConnectionId) {
      openNewConnection();
      return;
    }
    if (!databaseReady) {
      selectSection("sql");
      toast.info("请在左侧连接要查询的数据库");
      return;
    }
    openSql();
    selectSection("sql");
  }, [activeConnectionId, databaseReady, openNewConnection, openSql, selectSection]);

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
      toast.error("切换数据库失败", { description: reason instanceof Error ? reason.message : String(reason) });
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
        previousConnection.current = connectionId;
        if (tab.database !== selectedDatabase) current.updateTab(tab.id, { database: selectedDatabase });
        current.setConnection(connectionId, selectedDatabase, tab.schema);
      }
    } catch (reason) {
      toast.error("无法打开标签所在的数据库", { description: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setSwitchingScope(false);
    }
  };

  const openOverview = useCallback(() => {
    const workspace = useWorkspace.getState();
    const { activeConnectionId, database, schema } = workspace;
    if (!activeConnectionId || !database) {
      workspace.openTab({ id: "welcome", kind: "overview", title: "概览" });
      return;
    }
    workspace.openTab({ kind: "overview", title: "概览", database, schema, connectionId: activeConnectionId });
  }, []);

  useEffect(() => {
    if (!activeConnectionId) {
      previousConnection.current = null;
      return;
    }
    if (!databaseReady || previousConnection.current === activeConnectionId) return;
    previousConnection.current = activeConnectionId;
    if (activeTab?.connectionId === activeConnectionId && activeTab.database === database) return;
    const existing = tabs.find((tab) => tab.connectionId === activeConnectionId && tab.database === database);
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

  const renderTab = (tab: WorkspaceTab, active: boolean) => {
    if (!tab.connectionId || !tab.database) {
      if (tab.kind === "settings") return <SettingsPage />;
      return <Welcome onNewConnection={openNewConnection} />;
    }
    const tabConnection = connections.find((item) => item.id === tab.connectionId);
    switch (tab.kind) {
      case "overview":
        return <OverviewPage connectionId={tab.connectionId} database={tab.database} schema={tab.schema} connection={connections.find((item) => item.id === tab.connectionId)} onOpenTable={openTable} onOpenData={openData} onOpenEr={openEr} onOpenSql={openSql} />;
      case "structure":
        return <TableStructure connectionId={tab.connectionId} database={tab.database} table={tab.table!} schema={tab.schema} connection={connections.find((item) => item.id === tab.connectionId)} onOpenData={() => openData(tab.table!, tab.schema)} onOpenEr={openEr} onOpenSql={openSql} />;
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
            active={active && section === "sql"}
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

  return (
    <div className={cn("flex h-full min-h-0 overflow-hidden bg-background text-foreground", state.navigationPosition === "top" && "flex-col")}>
      <SuiteNavigation
        position={state.navigationPosition}
        section={section === "sql" || section === "redis" ? "database" : section}
        onChange={next => selectSection(next === "database" ? databaseView : next)}
        assistantOpen={assistantOpen}
        onToggleAssistant={() => setAssistantOpen((open) => !open)}
        collapsed={state.navigationCollapsed}
        onToggleCollapsed={() => state.setNavigationCollapsed(!state.navigationCollapsed)}
      />
      <div className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", frameVisible && "p-3 min-[1260px]:px-4")}>
        <div ref={workspaceFrame} className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", frameVisible && "rounded-xl border border-border bg-panel shadow-sm")}>
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <SuitePane visible={section === "home"} framed={false} label="首页">
              <HomePage
                onNewConnection={() => openNewConnection()}
                onEditConnection={editConnection}
                onOpenConnection={openSqlWorkspace}
                onOpenRecentTable={(recent) => void openRecentTable(recent)}
                onOpenSqlEntry={(entry) => void openSqlEntry(entry)}
                onNewQuery={openNewQuery}
                onOpenTesting={() => selectSection("testing")}
                onOpenOperations={() => selectSection("operations")}
                onOpenToolbox={() => selectSection("toolbox")}
              />
            </SuitePane>
            {(visited.has("sql") || visited.has("redis")) && <SuitePane visible={databaseOpen} framed={false} label="数据库">
              <header className="flex h-10 shrink-0 items-center border-b border-border bg-panel-subtle/50 px-2">
                <nav aria-label="数据库工作区" className="flex h-full items-center gap-0.5">
                  {([["sql", "SQL", Database], ["redis", "Redis", Layers3]] as const).map(([id, label, Icon]) => {
                    const selected = section === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={selected}
                        title={id === "sql" ? "SQL 工作区" : "Redis 工作区"}
                        onClick={() => selectSection(id)}
                        className={cn(
                          "relative flex h-full items-center gap-2 rounded-t-md px-3 text-xs font-medium transition-colors",
                          selected ? "text-primary" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon className="size-3.5" />{label}
                        {selected && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </nav>
              </header>
              <div className="min-h-0 flex-1">
                {visited.has("sql") && <SuitePane visible={sqlOpen} framed={false} label="SQL">
                  <div className="flex min-h-0 flex-1">
                    <Sidebar
                      width={paneWidth("sidebar")}
                      connectionId={activeConnectionId}
                      database={database}
                      schema={schema}
                      connection={connection}
                      onNewConnection={() => openNewConnection()}
                      onCreateTable={() => setCreateTableOpen(true)}
                      onEditConnection={editConnection}
                      onOpenTable={openTable}
                      onOpenData={openData}
                      onOpenSql={openSql}
                      onOverview={openOverview}
                      onOpenEr={openEr}
                    />
                    {sqlOpen && renderResizeHandle("sidebar")}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <Topbar
                        databaseReady={databaseReady}
                        connectionName={connection?.name}
                        database={database}
                        schema={schema}
                        onSearch={() => setSearchOpen(true)}
                        onOverview={openOverview}
                        onSql={() => openSql()}
                        onEr={openEr}
                        showInspectorToggle={canUseInspector}
                      />
                      {(activeConnectionId || activeTab?.connectionId || tabs.length > 1 || activeTab?.kind !== "overview") && <TabBar />}
                      <div className="relative min-h-0 flex-1">
                        {tabs.map((tab) => isInScope(tab) && (
                          <DatabaseTabPanel key={tab.id} visible={tab.id === activeTab?.id} title={tab.title}>
                            {renderTab(tab, tab.id === activeTab?.id)}
                          </DatabaseTabPanel>
                        ))}
                        {activeTab && !isInScope(activeTab) && (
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
                    </div>
                    {inspectorOpen && <>
                      {sqlOpen && renderResizeHandle("inspector")}
                      <Inspector width={paneWidth("inspector")} />
                    </>}
                  </div>
                  {activeTab?.kind !== "data" && <StatusBar />}
                </SuitePane>}
                {visited.has("redis") && <SuitePane visible={section === "redis"} framed={false} label="Redis"><RedisPage /></SuitePane>}
              </div>
            </SuitePane>}
            {visited.has("operations") && <SuitePane visible={section === "operations"} framed={!frameVisible} label="运维">
              <OperationsPage key={dockerNavigation} initialTab={dockerNavigation ? "docker" : undefined} visible={section === "operations"} />
            </SuitePane>}
            {visited.has("testing") && <SuitePane visible={section === "testing"} framed={!frameVisible} label="测试"><TestingPage visible={section === "testing"} /></SuitePane>}
            {visited.has("services") && <SuitePane visible={section === "services"} framed={!frameVisible} label="软件服务">
              <ServicesPage onOpenDocker={() => {
                setDockerNavigation((current) => current + 1);
                selectSection("operations");
              }} />
            </SuitePane>}
            {visited.has("toolbox") && <SuitePane visible={section === "toolbox"} framed={!frameVisible} label="工具箱"><ToolboxPage /></SuitePane>}
            {visited.has("settings") && <SuitePane visible={section === "settings"} framed={false} label="设置"><SettingsPage /></SuitePane>}
          </main>
          {renderResizeHandle("assistant")}
          <aside
            id="workspace-assistant"
            aria-label="AI 助手"
            hidden={!assistantOpen}
            style={{ width: `var(--preview-width, ${paneWidth("assistant")}px)` }}
            className="min-h-0 shrink-0 overflow-hidden bg-panel"
          >
            <AssistantPanel
              target={section === "redis" ? (redis && redisAllowed ? {
                id: redis.profile.id, name: redis.profile.name, database: "DB " + redis.profile.database,
                schema: "", dialect: "redis", connectedAt: redis.token,
              } : undefined) : agentSession && connection ? {
                id: connection.id, name: connection.name, database, schema,
                dialect: agentSession.database_type, connectedAt: agentSession.connected_at,
              } : undefined}
              onConfigure={() => selectSection("settings")}
              onClose={() => setAssistantOpen(false)}
            />
          </aside>
        </div>
      </div>
      <ConnectionDialog open={connectionDialog} onOpenChange={setConnectionDialog} connection={editingConnection} initialType={initialConnectionType} onRedis={() => selectSection("redis")} onConnected={openSqlWorkspace} />
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} onOpenData={openData} onOpenSql={openSql} />
      {activeConnectionId && databaseReady && <CreateTableDialog open={createTableOpen} onOpenChange={setCreateTableOpen} connectionId={activeConnectionId} database={database} schema={schema} connection={connection} onCreated={(table) => {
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
        <ErrorBoundary label={label}>{children}</ErrorBoundary>
      </div>
    </section>
  );
}
