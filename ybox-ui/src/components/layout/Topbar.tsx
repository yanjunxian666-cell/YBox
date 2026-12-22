import { ChevronRight, Database, LayoutDashboard, Network, PanelLeft, PanelRight, Search, TerminalSquare } from "lucide-react";
import { useWorkspace } from "@/stores/workspace";
import type { DatabaseType } from "@/types/domain";
import { Button } from "../ui/Button";

export function Topbar({ onSearch, onOverview, onSql, onEr, showInspectorToggle, databaseReady, connectionName, connectionType, database, schema }: {
  onSearch: () => void;
  onOverview: () => void;
  onSql: () => void;
  onEr: () => void;
  showInspectorToggle: boolean;
  databaseReady: boolean;
  connectionName?: string;
  connectionType?: DatabaseType;
  database: string;
  schema: string;
}) {
  const { sidebarOpen, setSidebarOpen, inspectorOpen, setInspectorOpen } = useWorkspace();
  const sidebarLabel = sidebarOpen ? "收起连接树" : "展开连接树";
  const isMongo = connectionType === "mongodb";
  return (
    <header className="@container flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-panel px-2.5 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Button variant="ghost" size="icon-sm" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label={sidebarLabel} title={sidebarLabel} aria-controls="workspace-sidebar" aria-expanded={sidebarOpen}>
          <PanelLeft className="size-4" />
        </Button>
        <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1.5 text-xs" aria-label="当前数据库" title={[connectionName, database, schema].filter(Boolean).join(" / ")}>
          <Database className="size-3.5 shrink-0 text-muted-foreground" />
          {connectionName && <span className="hidden max-w-[16ch] truncate text-muted-foreground @min-[530px]:inline">{connectionName}</span>}
          {connectionName && database && <ChevronRight className="hidden size-3 shrink-0 text-muted-foreground @min-[530px]:block" />}
          <span className="truncate font-semibold">{database || connectionName || "SQL 工作区"}</span>
          {schema && schema !== database && <><ChevronRight className="hidden size-3 shrink-0 text-muted-foreground @min-[640px]:block" /><span className="hidden truncate text-muted-foreground @min-[640px]:inline">{schema}</span></>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="sm" onClick={onOverview} title="数据库概览" aria-label="概览" className="px-1.5 @min-[580px]:px-2">
          <LayoutDashboard className="size-3.5" /><span className="hidden @min-[580px]:inline">概览</span>
        </Button>
        {!isMongo && (
          <Button variant="ghost" size="sm" disabled={!databaseReady} onClick={onEr} title="ER 关系图" aria-label="ER 关系图" className="px-1.5 @min-[640px]:px-2">
            <Network className="size-3.5" /><span className="hidden @min-[640px]:inline">ER 关系图</span>
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onSearch} aria-label="全局搜索" title="搜索表、视图或 SQL（Ctrl+K）"><Search className="size-4" /></Button>
        {showInspectorToggle && (
          <Button variant="ghost" size="icon-sm" onClick={() => setInspectorOpen(!inspectorOpen)} aria-label="切换属性面板" title="切换属性面板" aria-pressed={inspectorOpen}>
            <PanelRight className="size-4" />
          </Button>
        )}
        {!isMongo && (
          <Button variant="default" size="sm" disabled={!databaseReady} onClick={onSql} title="新建 SQL 查询" aria-label="新建 SQL 查询" className="ml-1 gap-1.5">
            <TerminalSquare className="size-3.5" /><span className="hidden @min-[410px]:inline">新建查询</span>
          </Button>
        )}
      </div>
    </header>
  );
}
