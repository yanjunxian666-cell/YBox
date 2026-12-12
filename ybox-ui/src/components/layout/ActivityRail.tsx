import { Database, Home, Moon, Network, PanelLeft, PanelRight, Search, Settings, Sun, TerminalSquare, Zap } from "lucide-react";
import { cn } from "../../lib/utils";

export function ActivityRail({
  theme,
  sidebarOpen,
  onToggleSidebar,
  onOverview,
  onSql,
  onEr,
  onSettings,
  onSearch,
  onToggleTheme,
  onToggleInspector,
  activeSection,
}: {
  theme: "light" | "dark" | "system";
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOverview: () => void;
  onSql: () => void;
  onEr: () => void;
  onSettings: () => void;
  onSearch: () => void;
  onToggleTheme: () => void;
  onToggleInspector: () => void;
  activeSection?: "overview" | "structure" | "data" | "er" | "sql" | "settings";
}) {
  const items = [
    { icon: Home, label: "概览", action: onOverview, key: "overview" },
    { icon: Database, label: "数据库连接", action: onToggleSidebar },
    { icon: TerminalSquare, label: "SQL 工作区", action: onSql, key: "sql" },
    { icon: Network, label: "ER 关系图", action: onEr, key: "er" },
  ];
  return (
    <nav className="flex w-12 shrink-0 flex-col items-center border-r border-border bg-panel py-2" aria-label="活动导航">
      <button
        type="button"
        onClick={onToggleSidebar}
        className={cn(
          "mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-[#20252e] text-white transition-opacity hover:opacity-85 dark:bg-primary dark:text-primary-foreground",
          !sidebarOpen && "ring-2 ring-primary/30",
        )}
        title={sidebarOpen ? "收起侧栏" : "展开侧栏"}
        aria-label={sidebarOpen ? "收起侧栏" : "展开侧栏"}
      >
        <Zap className="h-4.5 w-4.5 fill-current" />
      </button>
      <div className="flex flex-1 flex-col items-center gap-1">
        {items.map(({ icon: Icon, label, action, key }) => (
          <button
            key={label}
            type="button"
            onClick={action}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              activeSection === key && "bg-primary-soft text-primary",
            )}
            title={label}
            aria-label={label}
          >
            <Icon className="h-4 w-4" />
          </button>
        ))}
      </div>
      <div className="flex flex-col items-center gap-1">
        <button type="button" onClick={onSearch} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title="全局搜索 Ctrl+K" aria-label="全局搜索">
          <Search className="h-4 w-4" />
        </button>
        <button type="button" onClick={onToggleTheme} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title="切换主题" aria-label="切换主题">
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <button type="button" onClick={onToggleInspector} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title="切换属性面板" aria-label="切换属性面板">
          <PanelRight className="h-4 w-4" />
        </button>
        <button type="button" onClick={onSettings} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title="设置" aria-label="设置">
          <Settings className="h-4 w-4" />
        </button>
        <button type="button" onClick={onToggleSidebar} className="mt-1 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title="切换侧栏" aria-label="切换侧栏">
          <PanelLeft className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}

