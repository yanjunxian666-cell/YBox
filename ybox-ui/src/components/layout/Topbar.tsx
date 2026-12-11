import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Circle,
  Database,
  Menu,
  Moon,
  PanelRight,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { SavedConnection } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

export function Topbar({
  connection,
  onToggleSidebar,
  onToggleInspector,
  onSearch,
  onNewSql,
}: {
  connection?: SavedConnection;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
  onSearch: () => void;
  onNewSql: () => void;
}) {
  const queryClient = useQueryClient();
  const database = useWorkspace((state) => state.database);
  const schema = useWorkspace((state) => state.schema);
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  const setSidebarOpen = useWorkspace((state) => state.setSidebarOpen);
  const inspectorOpen = useWorkspace((state) => state.inspectorOpen);
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 15000 });
  const connected = connection ? sessions.some((session) => session.connection_id === connection.id) : false;

  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-panel px-3">
      <Button variant="ghost" size="icon-sm" onClick={onToggleSidebar} title="切换侧栏"><Menu className="h-4 w-4" /></Button>
      <div className="mx-1 h-5 w-px bg-border" />
      <button
        onClick={() => {
          setSidebarOpen(true);
          document.querySelector<HTMLButtonElement>('[title="新建连接"]')?.focus();
        }}
        className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted"
        title="当前数据库连接"
      >
        <span className={cn("h-2 w-2 shrink-0 rounded-full", connected ? "bg-success" : "bg-muted-foreground/40")} />
        <Database className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-[180px] truncate font-medium">{connection?.name || "未连接数据库"}</span>
        {connection && <Badge className="hidden uppercase md:inline-flex">{connection.database_type}</Badge>}
        {connected && database && <><span className="text-muted-foreground">/</span><span className="max-w-[180px] truncate text-muted-foreground">{database}</span>{schema && <><span className="text-muted-foreground">/</span><span className="max-w-[120px] truncate text-muted-foreground">{schema}</span></>}</>}
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </button>
      <div className="flex-1" />
      <button
        onClick={onSearch}
        className="flex h-7 w-[220px] items-center gap-2 rounded-md border border-border bg-panel-subtle px-2.5 text-[11px] text-muted-foreground hover:border-border-strong hover:bg-muted"
      >
        <Search className="h-3.5 w-3.5" />
        <span className="flex-1 text-left">搜索表、字段、SQL…</span>
        <kbd className="rounded border border-border bg-panel px-1 py-0.5 font-sans text-[9px]">Ctrl K</kbd>
      </button>
      <Button variant="ghost" size="icon-sm" onClick={onNewSql} disabled={!connection} title="新建 SQL 查询"><Plus className="h-4 w-4" /></Button>
      <div className="mx-1 h-5 w-px bg-border" />
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
      >
        {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </Button>
      <Button variant="ghost" size="icon-sm" onClick={onToggleInspector} title="切换属性面板" className={inspectorOpen ? "bg-muted" : ""}><PanelRight className="h-4 w-4" /></Button>
      <div className="ml-1 hidden items-center gap-1.5 rounded-full border border-border px-2 py-1 text-[10px] text-muted-foreground lg:flex">
        <Circle className="h-2.5 w-2.5 fill-success text-success" />本地模式
      </div>
      <button className="ml-1 hidden h-6 w-6 items-center justify-center rounded-full bg-primary-soft text-[10px] font-semibold text-primary sm:flex" title="本地工作区" onClick={() => queryClient.invalidateQueries()}>Y</button>
    </header>
  );
}

