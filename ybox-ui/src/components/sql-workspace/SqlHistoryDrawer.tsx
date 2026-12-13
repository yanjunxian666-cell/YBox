import { useMemo, useState } from "react";
import { Clock3, History, LoaderCircle, RefreshCw, Search, Star, Trash2, X } from "lucide-react";
import type { SqlHistoryEntry } from "../../types/domain";
import { cn, formatDuration } from "../../lib/utils";

export function SqlHistoryDrawer({
  entries,
  loading,
  fetching,
  error,
  onClose,
  onRefresh,
  onRestore,
  onToggleFavorite,
  onDelete,
}: {
  entries: SqlHistoryEntry[];
  loading: boolean;
  fetching: boolean;
  error?: Error | null;
  onClose: () => void;
  onRefresh: () => void;
  onRestore: (entry: SqlHistoryEntry) => void;
  onToggleFavorite: (entry: SqlHistoryEntry) => void;
  onDelete: (entry: SqlHistoryEntry) => void;
}) {
  const [search, setSearch] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (onlyFavorites && !entry.favorite) return false;
      return !term || `${entry.sql} ${entry.connection_name ?? ""} ${entry.database}`.toLowerCase().includes(term);
    });
  }, [entries, onlyFavorites, search]);

  return (
    <aside className="absolute inset-y-0 right-0 z-30 flex w-full max-w-[365px] flex-col overflow-hidden rounded-xl border border-border bg-panel shadow-lg" aria-label="查询记录">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-panel-subtle px-3">
        <History className="size-4 text-primary" />
        <h2 className="text-sm font-semibold">查询记录</h2>
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">{entries.length}</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="刷新历史"
          aria-label="刷新历史"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", fetching && "animate-spin")} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="关闭查询记录"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="shrink-0 space-y-2 border-b border-border p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索 SQL、连接或数据库…"
            className="h-8 w-full rounded-lg border border-border bg-panel pl-8 pr-2 text-xs outline-none focus:border-primary"
            aria-label="搜索查询记录"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyFavorites}
            onChange={(event) => setOnlyFavorites(event.target.checked)}
            className="accent-[var(--primary)]"
          />
          仅显示收藏
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" />加载查询记录…
          </div>
        )}
        {error && <p className="p-4 text-xs text-danger">{error.message}</p>}
        {!loading && !error && filtered.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center text-muted-foreground">
            <Clock3 className="h-7 w-7 opacity-40" />
            <p className="text-xs">{entries.length ? "没有匹配的查询记录" : "执行 SQL 后，记录会显示在这里"}</p>
          </div>
        )}
        {filtered.map((entry) => (
          <article key={entry.id} className="border-b border-border px-3 py-3 hover:bg-panel-subtle">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                  entry.status === "success"
                    ? "bg-success-soft text-success"
                    : "bg-danger-soft text-danger",
                )}
              >
                {entry.status === "success" ? "成功" : "失败"}
              </span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{formatDuration(entry.duration_ms)}</span>
              <div className="ml-auto flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onToggleFavorite(entry)}
                  className={cn(
                    "rounded p-1 text-muted-foreground hover:bg-muted hover:text-warning",
                    entry.favorite && "text-warning",
                  )}
                  title={entry.favorite ? "取消收藏" : "收藏"}
                >
                  <Star className={cn("h-3 w-3", entry.favorite && "fill-current")} />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry)}
                  className="rounded p-1 text-muted-foreground hover:bg-danger-soft hover:text-danger"
                  title="删除记录"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onRestore(entry)}
              className="mt-2 block w-full rounded-md bg-panel-subtle px-2 py-1.5 text-left font-mono text-xs leading-5 text-foreground hover:text-primary"
              title="点击恢复到编辑器"
            >
              <span className="line-clamp-3 whitespace-pre-wrap break-all">{entry.sql}</span>
            </button>
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span className="truncate">{entry.connection_name ?? entry.database}</span>
              <time dateTime={entry.executed_at} className="shrink-0">
                {new Date(entry.executed_at).toLocaleString("zh-CN", {
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            </div>
            {entry.error && (
              <p className="mt-1.5 line-clamp-2 break-words rounded bg-danger-soft px-2 py-1 text-[10px] text-danger">
                {entry.error}
              </p>
            )}
          </article>
        ))}
      </div>
    </aside>
  );
}

