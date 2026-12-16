import { useQuery } from "@tanstack/react-query";
import {
  FlaskConical,
  History,
  Monitor,
  Table2,
  TerminalSquare,
  Wrench,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { api, isTauri } from "../../services/tauri";
import type { RecentTable, SqlHistoryEntry } from "../../types/domain";

function relativeTime(value: string): string {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return new Date(time).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

const quickActions = [
  { id: "query", label: "新建查询", description: "打开 SQL 编辑器", icon: TerminalSquare },
  { id: "testing", label: "API 请求", description: "调试并保存 HTTP 用例", icon: FlaskConical },
  { id: "operations", label: "服务器运维", description: "SSH、文件与 Docker", icon: Monitor },
  { id: "toolbox", label: "工具箱", description: "二维码生成与 Wi-Fi 测速", icon: Wrench },
] as const;

export function HomeDashboard({
  onOpenRecentTable,
  onOpenSqlEntry,
  onNewQuery,
  onOpenTesting,
  onOpenOperations,
  onOpenToolbox,
}: {
  onOpenRecentTable: (recent: RecentTable) => void;
  onOpenSqlEntry: (entry: SqlHistoryEntry) => void;
  onNewQuery: () => void;
  onOpenTesting: () => void;
  onOpenOperations: () => void;
  onOpenToolbox: () => void;
}) {
  const recentTables = useQuery({ queryKey: ["recentTables"], queryFn: api.listRecentTables, enabled: isTauri() });
  const sqlHistory = useQuery({ queryKey: ["sqlHistory", "home"], queryFn: () => api.listSqlHistory(8), enabled: isTauri() });
  const tables = recentTables.data?.slice(0, 5) ?? [];
  const queries = sqlHistory.data?.slice(0, 5) ?? [];

  const actions = {
    query: onNewQuery,
    testing: onOpenTesting,
    operations: onOpenOperations,
    toolbox: onOpenToolbox,
  } as const;

  return (
    <div className="@container mx-auto flex w-full max-w-[1000px] flex-col gap-6">
      <section aria-labelledby="home-continue" className="flex flex-col gap-3">
        <header>
          <h2 id="home-continue" className="text-[13px] font-semibold">继续工作</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">从上次离开的地方继续</p>
        </header>
        <div className="grid gap-3 @min-[720px]:grid-cols-2">
          <article className="min-w-0 overflow-hidden rounded-xl border border-border bg-panel shadow-xs">
            <header className="flex items-center gap-2 border-b border-border px-4 py-3">
              <Table2 className="size-3.5 text-muted-foreground" />
              <h3 className="text-xs font-semibold">最近打开的表</h3>
            </header>
            <div className="p-1.5">
              {tables.length ? tables.map((recent) => (
                <button
                  key={`${recent.connection_id}-${recent.database}-${recent.schema ?? ""}-${recent.table}`}
                  type="button"
                  onClick={() => onOpenRecentTable(recent)}
                  className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-panel-subtle"
                >
                  <Table2 className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">{recent.table}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {[recent.connection_name, recent.database, recent.schema].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{relativeTime(recent.visited_at)}</span>
                </button>
              )) : (
                <p className="px-3 py-4 text-[11px] text-muted-foreground">
                  {recentTables.isLoading ? "正在读取浏览记录…" : "还没有浏览过任何表"}
                </p>
              )}
            </div>
          </article>

          <article className="min-w-0 overflow-hidden rounded-xl border border-border bg-panel shadow-xs">
            <header className="flex items-center gap-2 border-b border-border px-4 py-3">
              <History className="size-3.5 text-muted-foreground" />
              <h3 className="text-xs font-semibold">最近查询</h3>
            </header>
            <div className="p-1.5">
              {queries.length ? queries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => onOpenSqlEntry(entry)}
                  className="group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-panel-subtle"
                >
                  <TerminalSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[11px] leading-4">{entry.sql.replace(/\s+/g, " ")}</span>
                    <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className={cn("shrink-0", entry.status === "success" ? "text-success" : "text-danger")}>
                        {entry.status === "success" ? "成功" : "失败"}
                      </span>
                      <span aria-hidden className="text-border-strong">·</span>
                      <span className="truncate">{entry.connection_name ?? entry.database}</span>
                      <span className="ml-auto shrink-0 tabular-nums">{relativeTime(entry.executed_at)}</span>
                    </span>
                  </span>
                </button>
              )) : (
                <p className="px-3 py-4 text-[11px] text-muted-foreground">
                  {sqlHistory.isLoading ? "正在读取查询记录…" : "还没有执行过查询"}
                </p>
              )}
            </div>
          </article>
        </div>
      </section>

      <section aria-labelledby="home-quick-start" className="flex flex-col gap-3">
        <header>
          <h2 id="home-quick-start" className="text-[13px] font-semibold">快速开始</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">常用功能一键直达</p>
        </header>
        <div className="grid gap-2.5 @min-[520px]:grid-cols-2 @min-[860px]:grid-cols-4">
          {quickActions.map(({ id, label, description, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={actions[id]}
              className="group flex min-w-0 items-start gap-3 rounded-xl border border-border bg-panel p-3.5 text-left shadow-xs transition-colors hover:border-border-strong hover:bg-panel-subtle"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary-soft group-hover:text-primary">
                <Icon className="size-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold">{label}</span>
                <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{description}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
