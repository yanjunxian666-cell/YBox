import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Database } from "lucide-react";
import { toast } from "sonner";
import { api, isTauri } from "../../services/tauri";
import type { SavedConnection } from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Spinner } from "../ui/Spinner";
import { ConnectionContextMenu } from "../layout/ConnectionContextMenu";

const databaseLabels: Record<SavedConnection["database_type"], string> = {
  mysql: "MySQL",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
};

export function ConnectionList({
  onEdit,
  onOpen,
  filter = "",
  expanded = true,
  onToggleExpanded,
  onCreateTable,
  activeDetails,
}: {
  onEdit: (connection: SavedConnection) => void;
  onOpen?: () => void;
  filter?: string;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  onCreateTable?: () => void;
  activeDetails?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const activeConnectionId = useWorkspace((state) => state.activeConnectionId);
  const database = useWorkspace((state) => state.database);
  const setConnection = useWorkspace((state) => state.setConnection);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const { data: connections = [], isLoading } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections, enabled: isTauri() });
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 15000, enabled: isTauri() });

  const visibleConnections = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const sorted = [...connections].sort((left, right) => {
      if (left.id === activeConnectionId) return -1;
      if (right.id === activeConnectionId) return 1;
      return left.name.localeCompare(right.name, "zh-CN");
    });
    if (!term) return sorted;
    return sorted.filter((connection) =>
      (!onOpen && connection.id === activeConnectionId) ||
      [connection.name, connection.group_name, connection.host, connection.database, databaseLabels[connection.database_type]]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term)),
    );
  }, [activeConnectionId, connections, filter, onOpen]);

  const connect = async (connection: SavedConnection) => {
    setConnectingId(connection.id);
    try {
      const session = await api.connect(connection.id);
      setConnection(session.connection_id, session.database, "");
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      await queryClient.invalidateQueries({ queryKey: ["databases", connection.id] });
      await queryClient.invalidateQueries({ queryKey: ["schemas", connection.id] });
      onOpen?.();
    } catch (reason) {
      toast.error("连接失败", { description: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setConnectingId(null);
    }
  };

  const disconnect = async (connection: SavedConnection) => {
    try {
      await api.disconnect(connection.id);
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (activeConnectionId === connection.id) setConnection(null);
      toast.success(`已断开 ${connection.name}`);
    } catch (reason) {
      toast.error("断开失败", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const refresh = async (connection: SavedConnection) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["databases", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["tables", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["schemas", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["overview", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", connection.id] }),
    ]);
    toast.success("数据库结构已刷新");
  };

  if (isLoading) return <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />加载连接…</div>;

  return (
    <div className="space-y-1 px-3 py-1">
      {connections.length === 0 ? (
        <p className="px-2.5 py-3 text-[11px] text-muted-foreground">暂无保存的连接</p>
      ) : (
        visibleConnections.map((connection) => {
          const connected = sessions.some((session) => session.connection_id === connection.id);
          const active = activeConnectionId === connection.id;
          const connecting = connectingId === connection.id;
          const address = connection.database_type === "sqlite"
            ? connection.database.split(/[\\/]/).pop() || connection.database
            : [connection.host || "localhost", connection.port].filter(Boolean).join(":");
          return (
            <div key={connection.id}>
              <div className={cn(
                "group flex items-center gap-1 rounded-lg border border-transparent py-2 pr-1.5 pl-1 text-xs transition-colors",
                active ? "border-border bg-muted/70" : "hover:bg-muted/65",
                onOpen && "px-2.5",
              )}>
                {!onOpen && <button
                  type="button"
                  className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => {
                    if (active) onToggleExpanded?.();
                    else void connect(connection);
                  }}
                  aria-label={active && expanded ? "收起数据库树" : "展开数据库树"}
                  aria-expanded={active && expanded}
                >
                  {connecting ? <Spinner className="h-3.5 w-3.5" /> : active && expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </button>}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => {
                    if (!active || !connected) void connect(connection);
                    else if (onOpen) onOpen();
                    else onToggleExpanded?.();
                  }}
                  onDoubleClick={onOpen ? undefined : () => connected && void disconnect(connection)}
                  title={onOpen ? `打开 ${connection.name}` : connected ? "单击展开/收起；双击断开" : "单击连接"}
                >
                  <span className={cn(
                    "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                    connecting && onOpen && "animate-pulse",
                    connected && connection.database_type === "mysql" && "bg-success-soft text-success",
                    connected && connection.database_type === "postgres" && "bg-sky-50 text-sky-600 dark:bg-sky-950 dark:text-sky-400",
                    connected && connection.database_type === "sqlite" && "bg-teal-50 text-teal-600 dark:bg-teal-950 dark:text-teal-400",
                    !connected && "bg-muted text-muted-foreground",
                  )}>
                    <Database className="h-3.5 w-3.5" />
                    {connected && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full border border-panel bg-success" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-medium leading-4">{connection.name}</span>
                      {connection.readonly && <Badge className="shrink-0 border-warning/20 bg-warning-soft px-1 py-0 text-[9px] text-warning">只读</Badge>}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] leading-3 text-muted-foreground">
                      {databaseLabels[connection.database_type]} · {address}
                    </span>
                  </span>
                </button>
                <ConnectionContextMenu
                  connection={connection}
                  connected={connected}
                  active={active}
                  canCreateTable={Boolean(active && database && !connection.readonly)}
                  onConnect={() => connect(connection)}
                  onDisconnect={() => disconnect(connection)}
                  onEdit={() => onEdit(connection)}
                  onRefresh={() => refresh(connection)}
                  onCreateTable={() => onCreateTable?.()}
                  onDeleted={(id) => {
                    if (activeConnectionId === id) setConnection(null);
                  }}
                />
              </div>
              {active && activeDetails}
            </div>
          );
        })
      )}
      {connections.length > 0 && visibleConnections.length === 0 && (
        <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">没有匹配的连接</p>
      )}
    </div>
  );
}

