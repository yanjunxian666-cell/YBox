import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Play, Plus } from "lucide-react";
import { api, isTauri } from "../../services/tauri";
import { useWorkspace, type WorkspaceTab } from "../../stores/workspace";
import type { SavedConnection, WorkspaceSnapshot } from "../../types/domain";
import { useTheme } from "../../hooks/useTheme";
import { toast } from "sonner";
import { ConnectionDialog } from "../connections/ConnectionDialog";
import { ErDiagram } from "../er-diagram";
import { TableStructure } from "../database/TableStructure";
import { CreateTableDialog } from "../database/CreateTableDialog";
import { Button } from "../ui/Button";
import { ActivityRail } from "./ActivityRail";
import { Inspector } from "./Inspector";
import { SearchDialog } from "./SearchDialog";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { OverviewPage } from "../../pages/OverviewPage";
import { SettingsPage } from "../../pages/SettingsPage";
import { SqlWorkspaceTab } from "./SqlWorkspaceTab";
import { DataBrowserPage } from "../../pages/DataBrowserPage";
import { ErrorBoundary } from "../common/ErrorBoundary";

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
  const [connectionGroup, setConnectionGroup] = useState<string | undefined>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);

  const { data: connections = [] } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections });
  const connection = connections.find((item) => item.id === activeConnectionId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];

  const openNewConnection = useCallback((group?: string) => {
    setEditingConnection(null);
    setConnectionGroup(group);
    setConnectionDialog(true);
  }, []);

  const openTable = useCallback((table: string, targetSchema?: string) => {
    if (!activeConnectionId || !database) {
      toast.info("请先连接数据库");
      return;
    }
    const id = useWorkspace.getState().openTab({
      kind: "structure",
      title: table,
      table,
      schema: targetSchema ?? schema,
      database,
      connectionId: activeConnectionId,
    });
    useWorkspace.getState().setActiveTab(id);
    void api.addRecentTable({
      connection_id: activeConnectionId,
      connection_name: connection?.name ?? database,
      database,
      schema: targetSchema ?? schema,
      table,
      visited_at: new Date().toISOString(),
    }).then(() => queryClient.invalidateQueries({ queryKey: ["recentTables"] })).catch(() => undefined);
  }, [activeConnectionId, connection?.name, database, queryClient, schema]);

  const openData = useCallback((table: string, targetSchema?: string) => {
    if (!activeConnectionId || !database) {
      toast.info("请先连接数据库");
      return;
    }
    const id = useWorkspace.getState().openTab({
      kind: "data",
      title: `${table} · 数据`,
      table,
      schema: targetSchema ?? schema,
      database,
      connectionId: activeConnectionId,
    });
    useWorkspace.getState().setActiveTab(id);
    void api.addRecentTable({
      connection_id: activeConnectionId,
      connection_name: connection?.name ?? database,
      database,
      schema: targetSchema ?? schema,
      table,
      visited_at: new Date().toISOString(),
    }).then(() => queryClient.invalidateQueries({ queryKey: ["recentTables"] })).catch(() => undefined);
  }, [activeConnectionId, connection?.name, database, queryClient, schema]);

  const openEr = useCallback(() => {
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    const id = useWorkspace.getState().openTab({ kind: "er", title: "ER 关系图", database, schema, connectionId: activeConnectionId });
    useWorkspace.getState().setActiveTab(id);
  }, [activeConnectionId, database, schema]);

  const openSql = useCallback((initialSql?: string) => {
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    const sqlId = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const id = useWorkspace.getState().openTab({
      kind: "sql",
      title: connection?.name ?? (initialSql ? "来自历史的查询" : `查询 ${tabs.filter((tab) => tab.kind === "sql").length + 1}`),
      database,
      schema,
      connectionId: activeConnectionId,
      sqlId,
      initialSql,
    });
    useWorkspace.getState().setActiveTab(id);
    const workspace = useWorkspace.getState();
    const placeholder = workspace.tabs.find((tab) => tab.id === "welcome" && !tab.connectionId);
    if (placeholder && placeholder.id !== id) workspace.closeTab(placeholder.id);
  }, [activeConnectionId, connection?.name, database, schema, tabs]);

  const changeSqlDatabase = useCallback(async (targetDatabase: string) => {
    if (!activeConnectionId || targetDatabase === database) return;
    try {
      await api.selectDatabase(activeConnectionId, targetDatabase);
      state.setDatabase(targetDatabase, "");
      const currentTab = useWorkspace.getState().tabs.find((tab) => tab.id === useWorkspace.getState().activeTabId);
      if (currentTab?.kind === "sql") {
        useWorkspace.getState().updateTab(currentTab.id, { database: targetDatabase, schema: "" });
      }
      await queryClient.invalidateQueries({ queryKey: ["tables", activeConnectionId] });
      await queryClient.invalidateQueries({ queryKey: ["overview", activeConnectionId] });
      await queryClient.invalidateQueries({ queryKey: ["er", activeConnectionId] });
      await queryClient.invalidateQueries({ queryKey: ["sql-model", activeConnectionId] });
      toast.success(`已切换数据库：${targetDatabase}`);
    } catch (reason) {
      toast.error("切换数据库失败", { description: reason instanceof Error ? reason.message : String(reason) });
      throw reason;
    }
  }, [activeConnectionId, database, queryClient, state]);

  const openOverview = useCallback(() => {
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    const id = useWorkspace.getState().openTab({ kind: "overview", title: "概览", database, schema, connectionId: activeConnectionId });
    useWorkspace.getState().setActiveTab(id);
  }, [activeConnectionId, database, schema]);

  useEffect(() => {
    if (!activeConnectionId || !database || !activeTab || activeTab.kind === "settings") return;
    if (activeTab.connectionId === activeConnectionId) return;
    openSql();
  }, [activeConnectionId, activeTab, database, openSql]);

  const openSettings = useCallback(() => {
    const id = useWorkspace.getState().openTab({ kind: "settings", title: "设置" });
    useWorkspace.getState().setActiveTab(id);
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    void api.getWorkspace().then(async (workspace) => {
      if (!workspace) return;
      if (workspace.active_connection_id) {
        try {
          const session = await api.connect(workspace.active_connection_id);
          if (workspace.database && workspace.database !== session.database) {
            await api.selectDatabase(workspace.active_connection_id, workspace.database);
          }
          await queryClient.invalidateQueries({ queryKey: ["sessions"] });
          await queryClient.invalidateQueries({ queryKey: ["databases", workspace.active_connection_id] });
          await queryClient.invalidateQueries({ queryKey: ["schemas", workspace.active_connection_id] });
        } catch {
          toast.info("工作区已恢复，请重新连接数据库");
        }
      }
      const restoredTabs: WorkspaceTab[] = workspace.tabs.map((tab, index) => ({
        ...tab,
        schema: tab.schema ?? workspace.schema,
        database: tab.database ?? workspace.database,
        connectionId: tab.connection_id ?? workspace.active_connection_id,
        sqlId: tab.kind === "sql" ? `restored-sql-${index}` : undefined,
      }));
      const validTabs = restoredTabs.filter((tab) => tab.kind === "settings" || (tab.connectionId && tab.database));
      if (validTabs.length) {
        useWorkspace.setState({
          activeConnectionId: workspace.active_connection_id ?? null,
          database: workspace.database ?? "",
          schema: workspace.schema ?? "",
          tabs: validTabs,
          activeTabId: validTabs.some((tab) => tab.id === workspace.active_tab_id) ? workspace.active_tab_id! : validTabs[0].id,
        });
        toast.success("已恢复上次工作区");
      }
    }).catch(() => undefined).finally(() => setWorkspaceReady(true));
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

  const renderTab = (tab: WorkspaceTab) => {
    if (!tab.connectionId || !tab.database) {
      if (tab.kind === "settings") return <SettingsPage />;
      return <Welcome onNewConnection={() => openNewConnection()} onOpenSettings={openSettings} />;
    }
    switch (tab.kind) {
      case "overview":
        return <OverviewPage connectionId={tab.connectionId} database={tab.database} schema={tab.schema} connection={connections.find((item) => item.id === tab.connectionId)} onOpenTable={openTable} onOpenData={openData} onOpenEr={openEr} onOpenSql={openSql} />;
      case "structure":
        return <TableStructure connectionId={tab.connectionId} database={tab.database} table={tab.table!} schema={tab.schema} connection={connections.find((item) => item.id === tab.connectionId)} onOpenData={() => openData(tab.table!, tab.schema)} onOpenEr={openEr} onOpenSql={openSql} />;
      case "data":
        return <DataBrowserPage connectionId={tab.connectionId} database={tab.database} table={tab.table!} schema={tab.schema} connection={connections.find((item) => item.id === tab.connectionId)} onOpenStructure={() => openTable(tab.table!, tab.schema)} />;
      case "er":
        return <ErDiagram connectionId={tab.connectionId} database={tab.database} schema={tab.schema} onOpenTable={(table) => openData(table.name, table.schema)} />;
      case "sql":
        return (
          <SqlWorkspaceTab
            key={tab.id}
            connectionId={tab.connectionId}
            database={tab.database}
            schema={tab.schema}
            initialSql={tab.initialSql}
            connectionName={connections.find((item) => item.id === tab.connectionId)?.name}
            connectionType={connections.find((item) => item.id === tab.connectionId)?.database_type}
            onDatabaseChange={changeSqlDatabase}
            onNewQuery={() => openSql()}
          />
        );
      case "settings":
        return <SettingsPage />;
      default:
        return <Welcome onNewConnection={() => openNewConnection()} onOpenSettings={openSettings} />;
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 flex-1">
        <ActivityRail
          theme={state.theme}
          sidebarOpen={state.sidebarOpen}
          onToggleSidebar={() => state.setSidebarOpen(!state.sidebarOpen)}
          onOverview={openOverview}
          onSql={() => openSql()}
          onEr={openEr}
          onSettings={openSettings}
          onSearch={() => setSearchOpen(true)}
          onToggleTheme={() => state.setTheme(state.theme === "dark" ? "light" : "dark")}
          onToggleInspector={() => state.setInspectorOpen(!state.inspectorOpen)}
          activeSection={activeTab?.kind}
        />
        <Sidebar
          connectionId={activeConnectionId}
          database={database}
          schema={schema}
          connection={connection}
          onNewConnection={() => openNewConnection()}
          onCreateTable={() => setCreateTableOpen(true)}
          onEditConnection={(item) => { setEditingConnection(item); setConnectionDialog(true); }}
          onOpenTable={openTable}
          onOpenData={openData}
          onOpenEr={openEr}
          onOpenSql={openSql}
        />
        <main className="flex min-w-0 flex-1 flex-col">
          {(activeConnectionId || activeTab?.kind !== "overview") && <TabBar onNewTab={openOverview} />}
          <div className="relative min-h-0 flex-1">
            {activeTab && (
              <div key={activeTab.id} className="h-full">
                <ErrorBoundary label={activeTab.title}>{renderTab(activeTab)}</ErrorBoundary>
              </div>
            )}
          </div>
        </main>
        {state.inspectorOpen && (activeTab?.kind === "structure" || activeTab?.kind === "data") && <Inspector />}
      </div>
      <StatusBar />
      <ConnectionDialog open={connectionDialog} onOpenChange={setConnectionDialog} connection={editingConnection} defaultGroupName={connectionGroup} />
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} onOpenTable={openTable} onOpenSql={openSql} />
      {activeConnectionId && database && <CreateTableDialog open={createTableOpen} onOpenChange={setCreateTableOpen} connectionId={activeConnectionId} database={database} schema={schema} connection={connection} onCreated={(table) => {
        openTable(table, schema);
        void queryClient.invalidateQueries({ queryKey: ["tables", activeConnectionId] });
      }} />}
    </div>
  );
}

function Welcome({ onNewConnection, onOpenSettings }: { onNewConnection: () => void; onOpenSettings: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center gap-1 overflow-hidden border-b border-border bg-panel px-2 whitespace-nowrap">
        <span className="flex h-8 min-w-36 items-center gap-2 rounded-md border border-border px-2.5 text-xs text-muted-foreground">
          <Database className="h-3.5 w-3.5 text-warning" />选择数据库
          <span className="ml-auto text-[9px]">▾</span>
        </span>
        <button disabled className="flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background opacity-60"><Play className="h-3.5 w-3.5 fill-current" />执行</button>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50"><span className="h-3 w-3 rounded-sm border border-current" />停止</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50"><Plus className="h-3.5 w-3.5" />新建查询</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50"><Play className="h-3.5 w-3.5" />执行计划</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50">≡ 格式化</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50">▤ 查询记录</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50">↻ 刷新</span>
        <span className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground opacity-50">⌫ 清空</span>
      </div>
      <div className="flex min-h-0 flex-[.55] flex-col border-b border-border bg-panel p-3">
        <div className="mb-1 text-[10px] text-muted-foreground">SQL / 自然语言</div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border">
          <p className="text-xs text-muted-foreground">点击左侧连接，开始编辑 SQL</p>
          <div className="flex gap-2">
            <Button variant="default" onClick={onNewConnection}><Plus className="h-4 w-4" />新建连接</Button>
            <Button onClick={onOpenSettings}>设置</Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col bg-panel-subtle p-3">
        <div className="flex h-7 items-center justify-between text-xs"><span className="font-medium">结果</span><span className="text-[10px] text-muted-foreground opacity-60">导出</span></div>
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-dashed border-border text-[11px] text-muted-foreground">暂无查询结果</div>
      </div>
    </div>
  );
}

