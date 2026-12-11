import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseZap, PanelLeftOpen, Plus } from "lucide-react";
import { api, isTauri } from "../../services/tauri";
import { useWorkspace, type WorkspaceTab } from "../../stores/workspace";
import type { SavedConnection, WorkspaceSnapshot } from "../../types/domain";
import { useTheme } from "../../hooks/useTheme";
import { toast } from "sonner";
import { cn } from "../../lib/utils";
import { ConnectionDialog } from "../connections/ConnectionDialog";
import { ErDiagram } from "../er-diagram";
import { TableStructure } from "../database/TableStructure";
import { CreateTableDialog } from "../database/CreateTableDialog";
import { Button } from "../ui/Button";
import { Inspector } from "./Inspector";
import { SearchDialog } from "./SearchDialog";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { Topbar } from "./Topbar";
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
      title: initialSql ? "来自历史的查询" : `查询 ${tabs.filter((tab) => tab.kind === "sql").length + 1}`,
      database,
      schema,
      connectionId: activeConnectionId,
      sqlId,
      initialSql,
    });
    useWorkspace.getState().setActiveTab(id);
  }, [activeConnectionId, database, schema, tabs]);

  const openOverview = useCallback(() => {
    if (!activeConnectionId || !database) return toast.info("请先连接数据库");
    const id = useWorkspace.getState().openTab({ kind: "overview", title: "概览", database, schema, connectionId: activeConnectionId });
    useWorkspace.getState().setActiveTab(id);
  }, [activeConnectionId, database, schema]);

  useEffect(() => {
    if (!activeConnectionId || !database || !activeTab || activeTab.kind === "settings") return;
    if (!activeTab.connectionId || activeTab.connectionId === activeConnectionId) return;
    openOverview();
  }, [activeConnectionId, activeTab, database, openOverview]);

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
          await api.connect(workspace.active_connection_id);
          await queryClient.invalidateQueries({ queryKey: ["sessions"] });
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
        return <SqlWorkspaceTab key={tab.id} connectionId={tab.connectionId} database={tab.database} schema={tab.schema} initialSql={tab.initialSql} />;
      case "settings":
        return <SettingsPage />;
      default:
        return <Welcome onNewConnection={() => openNewConnection()} onOpenSettings={openSettings} />;
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <Topbar connection={connection} onToggleSidebar={() => state.setSidebarOpen(!state.sidebarOpen)} onToggleInspector={() => state.setInspectorOpen(!state.inspectorOpen)} onSearch={() => setSearchOpen(true)} onNewSql={() => openSql()} />
      <div className="flex min-h-0 flex-1">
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
          onOpenSettings={openSettings}
          onOpenSearch={() => setSearchOpen(true)}
        />
        {!state.sidebarOpen && <Button variant="ghost" size="icon-sm" onClick={() => state.setSidebarOpen(true)} className="absolute left-2 top-14 z-20 border border-border bg-panel" title="展开侧栏"><PanelLeftOpen className="h-4 w-4" /></Button>}
        <main className="flex min-w-0 flex-1 flex-col">
          <TabBar onNewTab={openOverview} />
          <div className="relative min-h-0 flex-1">
            {activeTab && (
              <div key={activeTab.id} className="h-full">
                <ErrorBoundary label={activeTab.title}>{renderTab(activeTab)}</ErrorBoundary>
              </div>
            )}
          </div>
        </main>
        <Inspector />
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
    <div className="relative flex h-full items-center justify-center overflow-hidden bg-background p-8">
      <div className="pointer-events-none absolute inset-0 opacity-[0.45]" style={{ backgroundImage: "radial-gradient(var(--grid-dot) 0.7px, transparent 0.7px)", backgroundSize: "20px 20px" }} />
      <div className="relative max-w-[520px] text-center">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#20252e] text-3xl font-bold text-white shadow-lg dark:bg-primary dark:text-primary-foreground">Y</div>
        <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.25em] text-primary">Database Visualization & Management</div>
        <h1 className="text-3xl font-semibold tracking-tight">让数据库结构清晰可见</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-muted-foreground">连接 MySQL、PostgreSQL 或 SQLite，在一个工作区中浏览结构、探索关系、管理数据并执行 SQL。</p>
        <div className="mt-7 flex items-center justify-center gap-2">
          <Button variant="default" size="md" onClick={onNewConnection}><Plus className="h-4 w-4" />新建数据库连接</Button>
          <Button size="md" onClick={onOpenSettings}>打开设置</Button>
        </div>
        <div className="mt-10 grid grid-cols-3 gap-3 text-left">
          {[["结构浏览", "字段、索引、外键与 DDL"], ["ER 关系图", "自动布局、关系高亮与导出"], ["SQL 工作区", "语法高亮、历史与结果导出"]].map(([title, description]) => <div key={title} className="rounded-lg border border-border bg-panel/90 p-3"><DatabaseZap className="mb-2 h-4 w-4 text-primary" /><p className="text-xs font-semibold">{title}</p><p className="mt-1 text-[10px] leading-4 text-muted-foreground">{description}</p></div>)}
        </div>
        <p className={cn("mt-8 text-[11px] text-muted-foreground")}>Visualize Your Data. Simplify Your Work.</p>
      </div>
    </div>
  );
}

