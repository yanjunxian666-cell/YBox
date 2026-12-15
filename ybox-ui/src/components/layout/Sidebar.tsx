import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock3,
  Columns3,
  Database,
  History,
  Plus,
  RefreshCw,
  Search,
  Table2,
  X,
} from "lucide-react";
import { api, isTauri } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { SavedConnection } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { ConnectionList } from "../connections/ConnectionList";
import { DatabaseTree } from "./DatabaseTree";

export function Sidebar({
  width,
  connectionId,
  database,
  schema,
  connection,
  onNewConnection,
  onCreateTable,
  onEditConnection,
  onOpenTable,
  onOpenData,
  onOpenSql,
  onOverview,
  onOpenEr,
}: {
  width: number;
  connectionId: string | null;
  database: string;
  schema: string;
  connection?: SavedConnection;
  onNewConnection: () => void;
  onCreateTable: () => void;
  onEditConnection: (connection: SavedConnection) => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: (initialSql?: string) => void;
  onOverview: () => void;
  onOpenEr: () => void;
}) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [view, setView] = useState<"objects" | "recent">("objects");
  const [refreshing, setRefreshing] = useState(false);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);

  const { data: recentTables = [] } = useQuery({
    queryKey: ["recentTables"],
    queryFn: api.listRecentTables,
    enabled: isTauri(),
  });
  const { data: history = [] } = useQuery({
    queryKey: ["sqlHistory", "sidebar"],
    queryFn: () => api.listSqlHistory(8),
    enabled: isTauri(),
  });

  const visibleRecents = useMemo(
    () => recentTables
      .filter((recent) => recent.connection_id === connectionId && (!database || recent.database === database))
      .slice(0, 5),
    [connectionId, database, recentTables],
  );
  const visibleHistory = useMemo(
    () => history.filter((entry) => entry.connection_id === connectionId && entry.database === database).slice(0, 5),
    [connectionId, database, history],
  );

  const refreshAll = async () => {
    if (!connectionId) return;
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["connections"] }),
        queryClient.invalidateQueries({ queryKey: ["databases", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["tables", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["object-counts", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["sql-history", "object-counts", connectionId] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <aside
      id="workspace-sidebar"
      hidden={!sidebarOpen}
      style={{ width: `var(--preview-width, ${width}px)` }}
      className={cn("h-full shrink-0 flex-col bg-panel", sidebarOpen ? "flex" : "hidden")}
    >
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-1 px-2.5 py-1.5">
        <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold"><Database className="size-3.5 shrink-0 text-muted-foreground" />数据库资源</h2>
        <div className="flex shrink-0 items-center">
          <Button variant="ghost" size="icon-sm" onClick={() => void refreshAll()} disabled={!connectionId || refreshing} title="刷新连接与数据库" aria-label="刷新连接与数据库">
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={onNewConnection} aria-label="新建数据库连接" title="新建数据库连接"><Plus className="size-4" /></Button>
        </div>
      </div>
      <div role="group" aria-label="数据库资源视图" className="mx-2.5 grid shrink-0 grid-cols-2 gap-0.5 rounded-lg bg-muted p-[3px]">
        <button type="button" aria-pressed={view === "objects"} onClick={() => setView("objects")} className={cn("rounded-md px-1 py-1 text-[11px] transition-colors", view === "objects" ? "bg-panel font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground")}>对象</button>
        <button type="button" aria-pressed={view === "recent"} onClick={() => setView("recent")} className={cn("rounded-md px-1 py-1 text-[11px] transition-colors", view === "recent" ? "bg-panel font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground")}>最近</button>
      </div>
      <div className={cn("shrink-0 border-b border-border px-2.5 py-2", view !== "objects" && "hidden")}>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="筛选连接、库或表"
            className="h-8 w-full rounded-lg border border-border bg-panel pr-7 pl-8 text-[11px] placeholder:text-muted-foreground hover:border-border-strong"
            aria-label="搜索连接、数据库或表"
          />
          {filter && <button type="button" onClick={() => setFilter("")} aria-label="清空对象筛选" className="absolute top-1 right-1 grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted"><X className="size-3.5" /></button>}
        </div>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-y-auto pt-1", view !== "objects" && "hidden")}>
        <ConnectionList
          onEdit={onEditConnection}
          filter={filter}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((value) => !value)}
          onCreateTable={onCreateTable}
          activeDetails={connectionId && connection ? (
            <div hidden={!expanded}>
              <DatabaseTree
                key={connectionId}
                connectionId={connectionId}
                database={database}
                schema={schema}
                connection={connection}
                filter={filter}
                onOpenTable={onOpenTable}
                onOpenData={onOpenData}
                onOpenSql={onOpenSql}
                onOverview={onOverview}
                onOpenEr={onOpenEr}
              />
            </div>
          ) : undefined}
        />

        {connectionId && !connection && (
          <div className="mx-2 mt-2 rounded-md border border-border bg-panel-subtle px-3 py-3 text-[11px] leading-5 text-muted-foreground">
            正在读取连接信息…
          </div>
        )}
      </div>
      {view === "recent" && (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
          <section aria-label="最近访问的表">
            <h3 className="mb-1 flex items-center gap-1.5 px-1.5 text-[11px] font-semibold text-muted-foreground"><Clock3 className="size-3.5" />最近访问的表</h3>
            {visibleRecents.length ? visibleRecents.map((recent) => (
              <div key={`${recent.database}.${recent.schema}.${recent.table}`} className="group flex min-w-0 items-center rounded-md hover:bg-muted">
                <button type="button" onClick={() => onOpenData(recent.table, recent.schema)} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-2 text-left text-xs" title="浏览数据">
                  <Table2 className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{recent.table}</span>
                </button>
                <Button variant="ghost" size="icon-sm" onClick={() => onOpenTable(recent.table, recent.schema)} aria-label={`查看 ${recent.table} 表结构`} title="查看表结构"><Columns3 className="size-3.5" /></Button>
              </div>
            )) : <p className="px-1.5 py-2 text-[11px] text-muted-foreground">当前数据库暂无最近访问。</p>}
          </section>
          <section aria-label="最近执行的 SQL">
            <h3 className="mb-1 flex items-center gap-1.5 px-1.5 text-[11px] font-semibold text-muted-foreground"><History className="size-3.5" />最近执行的 SQL</h3>
            {!visibleHistory.length && <p className="px-1.5 py-2 text-[11px] text-muted-foreground">当前数据库暂无查询记录。</p>}
            {visibleHistory.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => onOpenSql(entry.sql)}
                className="w-full truncate rounded px-3 py-1.5 text-left font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                title={entry.sql}
              >
                {entry.sql.replace(/\s+/g, " ").slice(0, 70)}
              </button>
            ))}
          </section>
        </div>
      )}

    </aside>
  );
}
