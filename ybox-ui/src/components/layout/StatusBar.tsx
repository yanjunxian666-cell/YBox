import { useQuery } from "@tanstack/react-query";
import { Database } from "lucide-react";
import { api, isTauri } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import { cn } from "@/lib/utils";

export function StatusBar() {
  const { activeConnectionId, database, schema } = useWorkspace();
  const { data: sessions = [] } = useQuery({
    queryKey: ["sessions"],
    queryFn: api.listSessions,
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
    enabled: isTauri(),
  });
  const session = sessions.find((item) => item.connection_id === activeConnectionId);

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-panel-subtle px-4 text-caption text-muted-foreground">
      <span className="flex shrink-0 items-center gap-1.5">
        <span className={cn("h-1.5 w-1.5 rounded-full", session ? "bg-success" : "bg-muted-foreground/70")} aria-hidden="true" />
        {session ? "已连接" : "未连接"}
      </span>
      {session && database && (
        <span className="flex min-w-0 items-center gap-1.5 border-l border-border pl-3">
          <Database className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{database}{schema ? ` / ${schema}` : ""}</span>
        </span>
      )}
      {session && <span className="ml-auto shrink-0 uppercase">{session.database_type}</span>}
    </footer>
  );
}
