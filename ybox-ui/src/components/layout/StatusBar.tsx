import { useQuery } from "@tanstack/react-query";
import { Circle, Command, Database, ShieldCheck } from "lucide-react";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";

export function StatusBar() {
  const connectionId = useWorkspace((state) => state.activeConnectionId);
  const database = useWorkspace((state) => state.database);
  const schema = useWorkspace((state) => state.schema);
  const tabs = useWorkspace((state) => state.tabs);
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 15000 });
  const connected = sessions.some((session) => session.connection_id === connectionId);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);

  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-panel px-3 text-[10px] text-muted-foreground">
      <span className="flex items-center gap-1.5"><Circle className={`h-2 w-2 ${connected ? "fill-success text-success" : "fill-muted-foreground text-muted-foreground"}`} />{connected ? "已连接" : "未连接"}</span>
      <span className="flex items-center gap-1"><Database className="h-2.5 w-2.5" />{database || "无数据库"}</span>
      {schema && <span>Schema: {schema}</span>}
      {activeTab?.table && <span className="max-w-[180px] truncate">表: {activeTab.table}</span>}
      <span className="flex-1" />
      <span className="flex items-center gap-1"><ShieldCheck className="h-2.5 w-2.5" />凭据由系统保护</span>
      <span className="hidden items-center gap-1 lg:flex"><Command className="h-2.5 w-2.5" />YBox 0.1.0</span>
    </footer>
  );
}

