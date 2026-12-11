import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, CirclePlus, Database, Folder, Plus, Unplug } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import type { SavedConnection } from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { ConnectionMenu } from "./ConnectionMenu";

export function ConnectionList({
  onNew,
  onEdit,
}: {
  onNew: () => void;
  onEdit: (connection: SavedConnection) => void;
}) {
  const queryClient = useQueryClient();
  const activeConnectionId = useWorkspace((state) => state.activeConnectionId);
  const setConnection = useWorkspace((state) => state.setConnection);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { data: connections = [], isLoading } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections });
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 15000 });

  const groups = useMemo(() => {
    const map = new Map<string, SavedConnection[]>();
    for (const connection of connections) {
      const group = connection.group_name || "未分组";
      map.set(group, [...(map.get(group) ?? []), connection]);
    }
    return [...map.entries()];
  }, [connections]);

  const toggleGroup = (group: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };

  const connect = async (connection: SavedConnection) => {
    try {
      const session = await api.connect(connection.id);
      setConnection(session.connection_id, session.database, "");
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      await queryClient.invalidateQueries({ queryKey: ["databases", connection.id] });
    } catch (reason) {
      toast.error("连接失败", { description: reason instanceof Error ? reason.message : String(reason) });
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

  if (isLoading) return <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />加载连接…</div>;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-3 pt-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">数据库连接</span>
        <Button variant="ghost" size="icon-sm" onClick={onNew} title="新建连接"><Plus className="h-3.5 w-3.5" /></Button>
      </div>
      {groups.length === 0 ? (
        <button onClick={onNew} className="mx-2 flex w-[calc(100%-16px)] flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong px-3 py-5 text-muted-foreground hover:border-primary/50 hover:bg-primary-soft hover:text-primary">
          <CirclePlus className="h-5 w-5" />
          <span className="text-xs">创建第一个数据库连接</span>
        </button>
      ) : (
        groups.map(([group, items]) => (
          <div key={group}>
            <button onClick={() => toggleGroup(group)} className="flex w-full items-center gap-1.5 px-3 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
              {collapsed.has(group) ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              <Folder className="h-3 w-3" />
              {group}
              <span className="ml-auto font-normal">{items.length}</span>
            </button>
            {!collapsed.has(group) && (
              <div className="mt-0.5 space-y-0.5">
                {items.map((connection) => {
                  const connected = sessions.some((session) => session.connection_id === connection.id);
                  const active = activeConnectionId === connection.id;
                  return (
                    <div
                      key={connection.id}
                      className={cn(
                        "group mx-2 flex items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-xs transition-colors",
                        active ? "border-primary/20 bg-primary-soft text-primary" : "hover:bg-muted",
                      )}
                    >
                      <button
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => connect(connection)}
                        onDoubleClick={() => connected && disconnect(connection)}
                        title={connected ? "单击切换；双击断开" : "单击连接"}
                      >
                        <Database className={cn("h-3.5 w-3.5 shrink-0", connected ? "text-success" : "text-muted-foreground")} />
                        <span className="truncate font-medium">{connection.name}</span>
                        {connection.readonly && <Badge className="border-warning/20 bg-warning-soft text-warning">只读</Badge>}
                      </button>
                      {connected ? (
                        <button onClick={() => disconnect(connection)} className="hidden h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground group-hover:flex" title="断开连接">
                          <Unplug className="h-3 w-3" />
                        </button>
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-border-strong group-hover:hidden" />
                      )}
                      <ConnectionMenu connection={connection} onEdit={onEdit} onDeleted={(id) => {
                        if (activeConnectionId === id) setConnection(null);
                      }} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

