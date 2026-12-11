import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Clock3,
  Database,
  Eye,
  FolderTree,
  History,
  KeyRound,
  Network,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { RecentTable, SavedConnection, TableSummary } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { ConnectionList } from "../connections/ConnectionList";

export function Sidebar({
  connectionId,
  database,
  schema,
  connection,
  onNewConnection,
  onCreateTable,
  onEditConnection,
  onOpenTable,
  onOpenData,
  onOpenEr,
  onOpenSql,
  onOpenSettings,
  onOpenSearch,
}: {
  connectionId: string | null;
  database: string;
  schema: string;
  connection?: SavedConnection;
  onNewConnection: () => void;
  onCreateTable: () => void;
  onEditConnection: (connection: SavedConnection) => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenEr: () => void;
  onOpenSql: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
}) {
  const queryClient = useQueryClient();
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);
  const setSidebarOpen = useWorkspace((state) => state.setSidebarOpen);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ root: true, tables: true, views: true });
  const [refreshing, setRefreshing] = useState(false);
  const setSchema = useWorkspace((state) => state.setSchema);

  const { data: schemas = [] } = useQuery({
    queryKey: ["schemas", connectionId],
    queryFn: () => api.listSchemas(connectionId!),
    enabled: Boolean(connectionId),
  });
  const { data: tables = [], isLoading: tablesLoading, isFetching: tablesFetching } = useQuery({
    queryKey: ["tables", connectionId, database, schema],
    queryFn: () => api.listTables(connectionId!, database, schema || undefined),
    enabled: Boolean(connectionId && database),
  });
  const { data: recentTables = [] } = useQuery({
    queryKey: ["recentTables"],
    queryFn: api.listRecentTables,
  });
  const { data: history = [] } = useQuery({
    queryKey: ["sqlHistory", "sidebar"],
    queryFn: () => api.listSqlHistory(8),
  });

  useEffect(() => {
    setExpanded((current) => ({ ...current, root: true, tables: true, views: true }));
  }, [connectionId, database, schema]);

  useEffect(() => {
    if (!schema && schemas.length === 1) setSchema(schemas[0].name);
  }, [schema, schemas, setSchema]);

  const filtered = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return term ? tables.filter((table) => table.name.toLowerCase().includes(term)) : tables;
  }, [tables, filter]);

  const tableObjects = filtered.filter((table) => table.kind.toLowerCase() === "table" || !table.kind);
  const viewObjects = filtered.filter((table) => table.kind.toLowerCase() === "view");
  const toggle = (key: string) => setExpanded((current) => ({ ...current, [key]: !current[key] }));

  const refresh = async () => {
    if (!connectionId) return;
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tables", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["overview", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["er", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["tableMetadata", connectionId] }),
      ]);
      toast.success("数据库结构已刷新");
    } finally {
      setRefreshing(false);
    }
  };

  const openObject = (table: TableSummary) => {
    if (table.kind.toLowerCase() === "view") onOpenTable(table.name, table.schema || schema);
    else onOpenTable(table.name, table.schema || schema);
  };

  const renderObject = (table: TableSummary) => (
    <div
      key={`${table.schema ?? ""}.${table.name}`}
      className="group mx-1 flex items-center rounded px-1.5 py-[5px] text-xs hover:bg-muted"
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        onClick={() => openObject(table)}
        onDoubleClick={() => onOpenData(table.name, table.schema || schema)}
        title={`${table.name} · 单击结构 / 双击数据`}
      >
        {table.kind.toLowerCase() === "view" ? <Eye className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <Table2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
        <span className="truncate">{table.name}</span>
        {table.estimated_rows !== undefined && <span className="ml-auto pr-1 text-[10px] tabular-nums text-muted-foreground">{compactNumber(table.estimated_rows)}</span>}
      </button>
      <button onClick={() => onOpenData(table.name, table.schema || schema)} className="hidden rounded p-0.5 text-muted-foreground hover:text-foreground group-hover:block" title="浏览数据">
        <Braces className="h-3 w-3" />
      </button>
    </div>
  );

  const renderCategory = (key: "tables" | "views", label: string, objects: TableSummary[], icon: typeof Table2) => {
    const Icon = icon;
    const isOpen = expanded[key];
    return (
      <div>
        <button onClick={() => toggle(key)} className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
          {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          <Icon className="h-3.5 w-3.5" />
          <span>{label}</span>
          <span className="ml-auto text-[10px] tabular-nums">{objects.length}</span>
        </button>
        {isOpen && <div className="space-y-px">{objects.length ? objects.map(renderObject) : <p className="px-7 py-1.5 text-[11px] text-muted-foreground">{tablesLoading ? "加载中…" : "无对象"}</p>}</div>}
      </div>
    );
  };

  return (
    <aside className={cn("flex h-full shrink-0 flex-col border-r border-border bg-panel transition-[width] duration-150", sidebarOpen ? "w-[252px]" : "w-0 overflow-hidden border-r-0")}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#20252e] text-sm font-bold text-white dark:bg-primary dark:text-primary-foreground">Y</div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold tracking-tight">YBox</div>
          <div className="truncate text-[9px] uppercase tracking-[0.12em] text-muted-foreground">Database Workspace</div>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={() => setSidebarOpen(false)} title="收起侧栏"><PanelLeftClose className="h-4 w-4" /></Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        <ConnectionList onNew={onNewConnection} onEdit={onEditConnection} />

        {connectionId && database && (
          <div className="mt-3 border-t border-border pt-2">
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">数据库对象</span>
              <div className="flex items-center">
                <Button variant="ghost" size="icon-sm" onClick={onCreateTable} disabled={connection?.readonly} title="创建数据表"><Plus className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={refreshing} title="刷新结构"><RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} /></Button>
              </div>
            </div>
            <div className="mx-2 mb-2 rounded-md border border-border bg-panel-subtle p-2">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <Database className="h-3.5 w-3.5 text-primary" />
                <span className="truncate">{database}</span>
              </div>
              {connection && <div className="mt-1 flex items-center gap-1.5 pl-5 text-[10px] text-muted-foreground"><span className="h-1.5 w-1.5 rounded-full bg-success" />{connection.name} · {connection.database_type}</div>}
              {schemas.length > 1 && (
                <select
                  value={schema || schemas[0]?.name || ""}
                  onChange={(event) => {
                    const nextSchema = event.target.value;
                    setSchema(nextSchema);
                  }}
                  className="mt-2 h-7 w-full rounded border border-border bg-panel px-1.5 text-[11px]"
                  aria-label="选择 Schema"
                >
                  {schemas.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                </select>
              )}
            </div>
            <div className="relative mx-2 mb-1">
              <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选表和视图…" className="h-7 w-full rounded-md border border-border bg-panel pl-7 pr-2 text-[11px] outline-none focus:border-primary" />
            </div>
            {tablesLoading || tablesFetching ? (
              <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />读取结构…</div>
            ) : (
              <div className="space-y-px">
                <button onClick={() => toggle("root")} className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium hover:bg-muted">
                  {expanded.root ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  <FolderTree className="h-3.5 w-3.5 text-muted-foreground" />
                  {schema || "数据库"}
                  <span className="ml-auto text-[10px] text-muted-foreground">{filtered.length}</span>
                </button>
                {expanded.root && (
                  <div className="ml-1 border-l border-border pl-1">
                    {renderCategory("tables", "数据表", tableObjects, Table2)}
                    {renderCategory("views", "视图", viewObjects, Eye)}
                    <button onClick={() => toggle("indexes")} className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                      {expanded.indexes ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      <KeyRound className="h-3.5 w-3.5" />索引
                      <span className="ml-auto text-[10px]">按表查看</span>
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="mt-2 grid grid-cols-2 gap-1 px-2">
              <Button variant="ghost" size="sm" onClick={onOpenEr} className="justify-start"><Network className="h-3.5 w-3.5" />ER 关系图</Button>
              <Button variant="ghost" size="sm" onClick={onOpenSql} className="justify-start"><TerminalSquare className="h-3.5 w-3.5" />SQL 工作区</Button>
            </div>
          </div>
        )}

        {recentTables.length > 0 && (
          <div className="mt-3 border-t border-border px-2 pt-2">
            <div className="flex items-center gap-1.5 px-1 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"><Clock3 className="h-3 w-3" />最近访问</div>
            {recentTables.filter((recent) => recent.connection_id === connectionId).slice(0, 5).map((recent: RecentTable) => (
              <button
                key={`${recent.connection_id}.${recent.database}.${recent.schema}.${recent.table}.${recent.visited_at}`}
                onClick={() => onOpenTable(recent.table, recent.schema)}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                title={`${recent.connection_name} / ${recent.database}`}
              >
                <Table2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{recent.table}</span>
                <span className="ml-auto max-w-20 truncate text-[10px] text-muted-foreground">{recent.connection_name}</span>
              </button>
            ))}
          </div>
        )}

        {history.length > 0 && (
          <div className="mt-3 border-t border-border px-2 pt-2">
            <div className="flex items-center gap-1.5 px-1 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"><History className="h-3 w-3" />最近查询</div>
            {history.slice(0, 4).map((item) => (
              <button key={item.id} onClick={onOpenSql} className="w-full truncate rounded px-2 py-1.5 text-left font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground" title={item.sql}>
                {item.sql.replace(/\s+/g, " ").slice(0, 70)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 border-t border-border p-2">
        <Button variant="ghost" size="icon" onClick={onOpenSearch} title="全局搜索 Ctrl+K"><Search className="h-4 w-4" /></Button>
        <Button variant="ghost" size="icon" onClick={onOpenSql} title="新建查询"><Plus className="h-4 w-4" /></Button>
        <div className="flex-1" />
        <Badge className="mr-1 hidden sm:inline-flex">v0.1.0</Badge>
        <Button variant="ghost" size="icon" onClick={onOpenSettings} title="设置"><Settings2 className="h-4 w-4" /></Button>
      </div>
    </aside>
  );
}

function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

