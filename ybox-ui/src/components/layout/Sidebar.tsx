import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock3,
  History,
  Network,
  Plus,
  RefreshCw,
  Search,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { SavedConnection } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { ConnectionList } from "../connections/ConnectionList";
import { DatabaseTree } from "./DatabaseTree";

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
  onOpenSql: (initialSql?: string) => void;
}) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [showRecents, setShowRecents] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);

  const { data: recentTables = [] } = useQuery({
    queryKey: ["recentTables"],
    queryFn: api.listRecentTables,
  });
  const { data: history = [] } = useQuery({
    queryKey: ["sqlHistory", "sidebar"],
    queryFn: () => api.listSqlHistory(8),
  });

  const visibleRecents = useMemo(
    () => recentTables
      .filter((recent) => recent.connection_id === connectionId && (!database || recent.database === database))
      .slice(0, 5),
    [connectionId, database, recentTables],
  );
  const visibleHistory = useMemo(
    () => history.filter((entry) => !connectionId || entry.connection_id === connectionId).slice(0, 3),
    [connectionId, history],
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
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-border bg-panel transition-[width] duration-150",
        sidebarOpen ? "w-[252px]" : "w-0 overflow-hidden border-r-0",
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="搜索连接"
            className="h-7 w-full rounded-md border border-transparent bg-muted/60 pl-7 pr-2 text-[11px] outline-none placeholder:text-muted-foreground focus:border-border-strong focus:bg-panel"
            aria-label="搜索连接、数据库或表"
          />
        </div>
        <Button variant="ghost" size="icon-sm" onClick={() => void refreshAll()} disabled={!connectionId || refreshing} title="刷新连接与数据库">
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </Button>
        <Button variant="ghost" size="sm" onClick={onNewConnection} title="新建连接" className="gap-1 px-2 text-foreground">
          <Plus className="h-4 w-4" />新建
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ConnectionList
          onNew={onNewConnection}
          onEdit={onEditConnection}
          filter={filter}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((value) => !value)}
          onCreateTable={onCreateTable}
        />

        {connectionId && connection && expanded && (
          <DatabaseTree
            connectionId={connectionId}
            database={database}
            schema={schema}
            connection={connection}
            filter={filter}
            onOpenTable={onOpenTable}
            onOpenData={onOpenData}
          />
        )}

        {connectionId && !connection && (
          <div className="mx-2 mt-2 rounded-md border border-border bg-panel-subtle px-3 py-3 text-[11px] leading-5 text-muted-foreground">
            正在读取连接信息…
          </div>
        )}

        {visibleRecents.length > 0 && (
          <div className="mt-2 border-t border-border px-1.5 pt-1">
            <button
              type="button"
              onClick={() => setShowRecents((value) => !value)}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
            >
              <Clock3 className="h-3 w-3" />最近访问
              <span className="ml-auto text-[9px] font-normal">{showRecents ? "−" : "+"}</span>
            </button>
            {showRecents && visibleRecents.map((recent) => (
              <button
                key={`${recent.database}.${recent.schema}.${recent.table}`}
                type="button"
                onClick={() => onOpenTable(recent.table, recent.schema)}
                className="flex w-full items-center gap-1.5 rounded px-3 py-1.5 text-left text-[11px] hover:bg-muted"
                title={`${recent.database} / ${recent.table}`}
              >
                <Table2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{recent.table}</span>
                <span className="ml-auto max-w-24 truncate text-[9px] text-muted-foreground">{recent.database}</span>
              </button>
            ))}
          </div>
        )}

        {visibleHistory.length > 0 && (
          <div className="mt-2 border-t border-border px-1.5 pt-1">
            <div className="flex items-center gap-1.5 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <History className="h-3 w-3" />最近查询
            </div>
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
          </div>
        )}
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-1 border-t border-border bg-panel p-1.5">
        <Button variant="ghost" size="sm" onClick={onOpenEr} disabled={!connectionId || !database} className="justify-start px-2 text-[11px]">
          <Network className="h-3.5 w-3.5" />ER 图
        </Button>
        <Button variant="ghost" size="sm" onClick={() => onOpenSql()} disabled={!connectionId || !database} className="justify-start px-2 text-[11px]">
          <TerminalSquare className="h-3.5 w-3.5" />SQL
        </Button>
      </div>
    </aside>
  );
}
