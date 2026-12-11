import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { BarChart3, Code2, Network, Plus, Table2, X } from "lucide-react";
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

  return (
    <div className="flex h-10 shrink-0 items-stretch border-b border-border bg-panel-subtle">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = icons[tab.kind] ?? Table2;
          const active = activeTabId === tab.id;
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
                  <Icon className={cn("h-3.5 w-3.5 shrink-0", active && "text-primary")} />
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

