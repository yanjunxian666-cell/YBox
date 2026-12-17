import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { BarChart3, Code2, List, MoreHorizontal, Network, Settings2, Table2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { api, isTauri } from "../../services/tauri";
import { useWorkspace, type WorkspaceTab } from "../../stores/workspace";
import { useRedisUi } from "../../stores/redis";
import { cn } from "../../lib/utils";
import { ConnectionIcon, type ConnectionTone } from "../connections/ConnectionIcon";
import { redisKey, useRedisStatus } from "../redis/redis-api";

const icons = {
  overview: BarChart3,
  structure: Table2,
  data: Table2,
  er: Network,
  sql: Code2,
  redis: Table2,
  settings: Settings2,
};

export function TabBar({ onActivate }: { onActivate?: () => void } = {}) {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const setActiveTab = useWorkspace((state) => state.setActiveTab);
  const closeTab = useWorkspace((state) => state.closeTab);
  const closeOtherTabs = useWorkspace((state) => state.closeOtherTabs);
  const activeButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const redis = useRedisStatus();
  const { data: connections = [] } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections, enabled: isTauri() });

  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const close = async (tab: WorkspaceTab) => {
    if (tab.kind === "redis") {
      const session = redis.data?.session;
      if (session && session.profile.id === tab.connectionId) {
        try {
          await invoke("redis_disconnect", { token: session.token });
        } catch {
          // 会话已断开时直接关闭标签
        }
        await queryClient.invalidateQueries({ queryKey: redisKey });
      }
      useRedisUi.getState().setSelectedKey(null);
    }
    closeTab(tab.id);
  };

  return (
    <nav aria-label="打开的页面" className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border bg-panel-subtle pr-2 pl-1.5">
      <div className="flex h-full min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const Icon = icons[tab.kind] ?? Table2;
          const active = activeTabId === tab.id;
          const connection = connections.find((item) => item.id === tab.connectionId);
          const context = [connection?.name, tab.database, tab.schema !== tab.database && tab.schema].filter(Boolean).join(" / ");
          return (
            <Dropdown.Root key={tab.id}>
              <div
                className={cn(
                  "group relative flex max-w-[210px] shrink-0 items-center gap-0.5 border-b-2 px-1.5 text-xs transition-colors",
                  active
                    ? "border-primary bg-panel text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <button
                  ref={active ? activeButton : undefined}
                  type="button"
                  onClick={() => { setActiveTab(tab.id); onActivate?.(); }}
                  aria-current={active ? "page" : undefined}
                  aria-label={tab.title}
                  title={[tab.title, context].filter(Boolean).join(" — ")}
                  className={cn("flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-2 text-left", active && "font-semibold")}
                >
                  {tab.kind === "redis" ? (
                    <ConnectionIcon type="redis" size="sm" />
                  ) : tab.kind === "sql" && connection ? (
                    <ConnectionIcon type={connection.database_type as ConnectionTone} size="sm" />
                  ) : (
                    <Icon className={cn("h-3.5 w-3.5 shrink-0", active && "text-primary")} />
                  )}
                  <span className="truncate">{tab.title}</span>
                </button>
                <Dropdown.Trigger asChild>
                  <button type="button" className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" aria-label={`${tab.title} 标签菜单`}>
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </Dropdown.Trigger>
                <button type="button" onClick={() => void close(tab)} className={cn("rounded-md p-1 text-muted-foreground transition-opacity hover:bg-muted focus-visible:opacity-100", !active && "opacity-0 group-hover:opacity-100")} aria-label={`关闭 ${tab.title}`}><X className="h-3 w-3" /></button>
              </div>
              <Dropdown.Portal>
                <Dropdown.Content align="start" sideOffset={4} className="z-[80] min-w-40 rounded-lg border border-border bg-panel p-1 shadow-xl">
                  <Dropdown.Item onSelect={() => void close(tab)} className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted">关闭标签</Dropdown.Item>
                  <Dropdown.Item onSelect={() => closeOtherTabs(tab.id)} className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted">关闭其他标签</Dropdown.Item>
                </Dropdown.Content>
              </Dropdown.Portal>
            </Dropdown.Root>
          );
        })}
      </div>
      {tabs.length > 1 && (
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button type="button" aria-label="所有打开的标签" title="所有打开的标签" className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
              <List className="size-4" />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content align="end" sideOffset={5} className="z-[80] max-h-[55vh] min-w-56 max-w-80 overflow-auto rounded-lg border border-border bg-panel p-1 shadow-lg">
              {tabs.map((tab) => {
                const context = [connections.find((item) => item.id === tab.connectionId)?.name, tab.database].filter(Boolean).join(" / ");
                return <Dropdown.Item key={tab.id} onSelect={() => { setActiveTab(tab.id); onActivate?.(); }} className={cn(
                  "flex cursor-pointer flex-col rounded-md px-2.5 py-1.5 text-xs outline-none focus:bg-muted",
                  tab.id === activeTabId && "bg-primary-soft font-semibold",
                )}><span className="truncate">{tab.title}</span>{context && <span className="truncate text-[10px] text-muted-foreground">{context}</span>}</Dropdown.Item>;
              })}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
    </nav>
  );
}


