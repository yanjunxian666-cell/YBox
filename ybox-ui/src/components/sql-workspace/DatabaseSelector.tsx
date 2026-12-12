import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Database, LoaderCircle, Search } from "lucide-react";
import { api } from "../../services/tauri";
import { cn } from "../../lib/utils";

const SYSTEM_DATABASES = new Set([
  "information_schema",
  "mysql",
  "performance_schema",
  "sys",
  "pg_catalog",
  "pg_toast",
]);

export function DatabaseSelector({
  connectionId,
  value,
  onChange,
  disabled,
}: {
  connectionId: string;
  value: string;
  onChange: (database: string) => void | Promise<void>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const databasesQuery = useQuery({
    queryKey: ["databases", connectionId],
    queryFn: () => api.listDatabases(connectionId),
    enabled: Boolean(connectionId),
    staleTime: 15_000,
  });

  const databases = databasesQuery.data ?? [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    const sorted = [...databases].sort((left, right) => {
      const leftSystem = SYSTEM_DATABASES.has(left.name.toLowerCase());
      const rightSystem = SYSTEM_DATABASES.has(right.name.toLowerCase());
      if (leftSystem !== rightSystem) return leftSystem ? 1 : -1;
      return left.name.localeCompare(right.name, undefined, { numeric: true });
    });
    return term
      ? sorted.filter((database) => database.name.toLowerCase().includes(term))
      : sorted;
  }, [databases, search]);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    const timeout = window.setTimeout(() => searchRef.current?.focus(), 20);
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "flex h-8 min-w-40 max-w-64 items-center gap-2 rounded-md border border-border bg-panel px-2.5 text-xs outline-none transition-colors hover:bg-muted disabled:opacity-50",
          open && "border-primary/50",
        )}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={value || "选择数据库"}
      >
        <Database className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="truncate font-medium">{value || "选择数据库"}</span>
        {databasesQuery.isFetching ? (
          <LoaderCircle className="ml-auto h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div className="absolute left-0 top-10 z-50 w-72 overflow-hidden rounded-lg border border-border bg-panel shadow-xl">
          <div className="relative border-b border-border p-2">
            <Search className="pointer-events-none absolute left-4 top-4 h-3.5 w-3.5 text-muted-foreground" />
            <input
              ref={searchRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索数据库…"
              className="h-8 w-full rounded-md border border-border bg-background pl-7 pr-2 text-xs outline-none focus:border-primary"
            />
          </div>
          <div className="max-h-72 overflow-y-auto p-1" role="listbox" aria-label="数据库">
            {databasesQuery.isLoading && (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />读取数据库…
              </div>
            )}
            {databasesQuery.isError && (
              <p className="px-3 py-5 text-center text-xs text-danger">
                {databasesQuery.error instanceof Error ? databasesQuery.error.message : "无法读取数据库列表"}
              </p>
            )}
            {!databasesQuery.isLoading && !databasesQuery.isError && filtered.length === 0 && (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">没有匹配的数据库</p>
            )}
            {filtered.map((database) => {
              const selected = database.name === value;
              const system = SYSTEM_DATABASES.has(database.name.toLowerCase());
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  key={database.name}
                  onClick={() => {
                    void onChange(database.name);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs hover:bg-muted",
                    selected && "bg-primary-soft text-primary",
                    system && !selected && "text-muted-foreground",
                  )}
                >
                  <Database className={cn("h-3.5 w-3.5 shrink-0", system ? "opacity-50" : "text-amber-500")} />
                  <span className="truncate font-mono">{database.name}</span>
                  {system && <span className="ml-auto text-[9px] uppercase tracking-wide opacity-60">system</span>}
                  {selected && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

