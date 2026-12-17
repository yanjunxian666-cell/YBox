import { useEffect, useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Database, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { useRedisUi } from "../../stores/redis";
import { cn } from "../../lib/utils";
import { findKeys, redisKey, type RedisInfo, type Session } from "./redis-api";

const DEFAULT_DATABASES = 16;

export function RedisDbTree({ session, info, onOpenKey }: {
  session: Session;
  info?: RedisInfo;
  onOpenKey: (key: string) => void;
}) {
  const queryClient = useQueryClient();
  const { token, profile } = session;
  const selectedDb = profile.database;
  const [expandedDb, setExpandedDb] = useState<number | null>(selectedDb);
  const [switching, setSwitching] = useState(false);
  const setSelectedKey = useRedisUi((state) => state.setSelectedKey);
  const pattern = useRedisUi((state) => state.pattern);
  const keyspace = info?.keyspace ?? {};

  useEffect(() => {
    setExpandedDb(selectedDb);
  }, [selectedDb]);

  const databases = useMemo(() => {
    const highest = Math.max(DEFAULT_DATABASES - 1, ...Object.keys(keyspace).map(Number));
    return Array.from({ length: highest + 1 }, (_, index) => index);
  }, [keyspace]);

  async function select(db: number) {
    if (switching) return;
    if (db === selectedDb) {
      setExpandedDb((current) => current === db ? null : db);
      return;
    }
    setSwitching(true);
    try {
      await invoke<Session>("redis_select", { token, database: db });
      setSelectedKey(null);
      setExpandedDb(db);
      await queryClient.invalidateQueries({ queryKey: redisKey });
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div role="group" aria-label={`${profile.name} 数据库`} className="mt-0.5 ml-3 space-y-px pl-1">
      {databases.map((db) => {
        const selected = db === selectedDb;
        const expanded = selected && expandedDb === db;
        const count = keyspace[db] ?? 0;
        return (
          <div key={db}>
            <div className={cn(
              "flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] transition-colors",
              selected ? "bg-muted/70" : "hover:bg-muted/50",
            )}>
              <button
                type="button"
                onClick={() => void select(db)}
                disabled={switching}
                aria-label={`${expanded ? "收起" : "展开"} DB${db}`}
                aria-expanded={expanded}
                className="grid h-5 w-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted disabled:opacity-50"
              >
                {selected && switching
                  ? <LoaderCircle className="size-3 animate-spin" />
                  : expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              </button>
              <button
                type="button"
                onClick={() => void select(db)}
                disabled={switching}
                aria-current={selected || undefined}
                aria-label={`DB${db}`}
                title={`DB${db} · ${count} 个键`}
                className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded text-left disabled:opacity-60"
              >
                <Database className="size-3.5 shrink-0 text-rose-500" />
                <span className="font-medium text-foreground">DB{db}</span>
                <span className="text-[10px] text-muted-foreground">({count} keys)</span>
              </button>
            </div>
            {expanded && <RedisKeyList token={token} pattern={pattern} onOpenKey={onOpenKey} />}
          </div>
        );
      })}
    </div>
  );
}

function RedisKeyList({ token, pattern, onOpenKey }: {
  token: string;
  pattern: string;
  onOpenKey: (key: string) => void;
}) {
  const selectedKey = useRedisUi((state) => state.selectedKey);
  const effective = pattern.trim() || "*";
  const [pages, setPages] = useState(["0"]);

  useEffect(() => {
    setPages(["0"]);
  }, [token, effective]);

  const results = useQueries({
    queries: pages.map((cursor) => ({
      queryKey: ["redis", token, "keys", effective, cursor],
      queryFn: ({ signal }: { signal: AbortSignal }) => findKeys(token, effective, cursor, signal),
      retry: false,
      gcTime: 0,
      staleTime: 0,
    })),
  });

  const keys = Array.from(new Set(results.flatMap((result) => result.data?.[1] ?? [])));
  const skipped = results.reduce((total, result) => total + Number(result.data?.[2] ?? 0), 0);
  const error = results.find((result) => result.isError)?.error;
  const loading = results.some((result) => result.isFetching);
  const next = results.at(-1)?.data?.[0];

  return (
    <div className="ml-4 border-l border-border/70 pl-1.5">
      {skipped > 0 && <p className="px-2 py-1 text-[10px] text-muted-foreground">本批跳过 {skipped} 个二进制键名</p>}
      {loading && <p role="status" className="flex items-center gap-1.5 px-2 py-1.5 text-[10px] text-muted-foreground"><LoaderCircle className="size-3 animate-spin" />扫描中…</p>}
      {error && <p className="break-all px-2 py-1.5 text-[10px] text-danger">{String(error)}</p>}
      {!loading && !error && results[0]?.data && keys.length === 0 && (
        <p className="px-2 py-1.5 text-[10px] text-muted-foreground">{results[0].data[0] === "0" ? "本批无匹配键" : "本批无匹配键，请继续下一批"}</p>
      )}
      {keys.map((key) => (
        <button
          key={key}
          type="button"
          title={key}
          onClick={() => onOpenKey(key)}
          onDoubleClick={() => onOpenKey(key)}
          aria-current={selectedKey === key || undefined}
          className={cn(
            "block w-full truncate rounded-md px-2 py-1 text-left font-mono text-[11px] transition-colors hover:bg-muted",
            selectedKey === key ? "bg-primary-soft font-semibold text-primary" : "text-foreground",
          )}
        >
          {key || '""'}
        </button>
      ))}
      {next && next !== "0" && !pages.includes(next) && (
        <button
          type="button"
          onClick={() => setPages((current) => [...current, next])}
          className="mt-0.5 w-full rounded-md px-2 py-1 text-left text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          加载更多键
        </button>
      )}
    </div>
  );
}
