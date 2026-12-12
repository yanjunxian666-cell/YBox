import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, Code2, Database, Network, Plus, Table2, X } from "lucide-react";
import { api } from "../../services/tauri";
import type { DatabaseType } from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { cn } from "../../lib/utils";

const icons = {
  overview: BarChart3,
  structure: Table2,
  data: Table2,
  er: Network,
  sql: Code2,
  settings: Table2,
};

export function TabBar({ onNewTab }: { onNewTab: () => void }) {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const setActiveTab = useWorkspace((state) => state.setActiveTab);
  const closeTab = useWorkspace((state) => state.closeTab);
  const closeOtherTabs = useWorkspace((state) => state.closeOtherTabs);
  const { data: connections = [] } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections });

  return (
    <div className="flex h-10 shrink-0 items-stretch border-b border-border bg-panel-subtle">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = icons[tab.kind] ?? Table2;
          const active = activeTabId === tab.id;
          const connectionType = connections.find((connection) => connection.id === tab.connectionId)?.database_type;
          return (
            <Dropdown.Root key={tab.id}>
              <div
                className={cn(
                  "group relative flex min-w-[130px] max-w-[220px] items-center gap-2 border-r border-border px-3 text-xs",
                  active ? "bg-panel text-foreground" : "text-muted-foreground hover:bg-muted/60",
                )}
              >
                {active && <div className="absolute inset-x-0 top-0 h-0.5 bg-primary" />}
                <button onClick={() => setActiveTab(tab.id)} className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left">
                  {tab.kind === "sql" && connectionType ? (
                    <ConnectionTypeIcon type={connectionType} />
                  ) : (
                    <Icon className={cn("h-3.5 w-3.5 shrink-0", active && "text-primary")} />
                  )}
                  <span className="truncate">{tab.title}</span>
                </button>
                <button onClick={() => closeTab(tab.id)} className="rounded p-0.5 opacity-0 hover:bg-muted group-hover:opacity-100" aria-label={`关闭 ${tab.title}`}><X className="h-3 w-3" /></button>
                <Dropdown.Trigger asChild><button className="absolute bottom-0 right-0 top-0 w-4" aria-label={`${tab.title} 标签菜单`} /></Dropdown.Trigger>
              </div>
              <Dropdown.Portal>
                <Dropdown.Content align="start" sideOffset={4} className="z-[80] min-w-40 rounded-lg border border-border bg-panel p-1 shadow-xl">
                  <Dropdown.Item onSelect={() => closeTab(tab.id)} className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted">关闭标签</Dropdown.Item>
                  <Dropdown.Item onSelect={() => closeOtherTabs(tab.id)} className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted">关闭其他标签</Dropdown.Item>
                </Dropdown.Content>
              </Dropdown.Portal>
            </Dropdown.Root>
          );
        })}
      </div>
      <button onClick={onNewTab} className="flex w-10 shrink-0 items-center justify-center border-l border-border text-muted-foreground hover:bg-muted hover:text-foreground" title="新建概览标签"><Plus className="h-4 w-4" /></button>
    </div>
  );
}

function ConnectionTypeIcon({ type }: { type: DatabaseType }) {
  const styles: Record<DatabaseType, string> = {
    mysql: "bg-success-soft text-success",
    postgres: "bg-sky-50 text-sky-600 dark:bg-sky-950 dark:text-sky-400",
    sqlite: "bg-teal-50 text-teal-600 dark:bg-teal-950 dark:text-teal-400",
  };
  return (
    <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded", styles[type])}>
      <Database className="h-2.5 w-2.5" />
    </span>
  );
}

