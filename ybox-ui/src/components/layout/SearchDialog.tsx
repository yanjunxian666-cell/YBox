import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Command, History, Search, Table2 } from "lucide-react";
import { api } from "../../services/tauri";
import type { TableSummary } from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";

export function SearchDialog({
  open,
  onOpenChange,
  onOpenData,
  onOpenSql,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: (sql?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const connectionId = useWorkspace((state) => state.activeConnectionId);
  const database = useWorkspace((state) => state.database);
  const schema = useWorkspace((state) => state.schema);
  const tables = useQuery({ queryKey: ["tables", connectionId, database, schema], queryFn: () => api.listTables(connectionId!, database, schema || undefined), enabled: Boolean(open && connectionId && database) });
  const history = useQuery({ queryKey: ["sqlHistory", "search"], queryFn: () => api.listSqlHistory(100), enabled: open && Boolean(connectionId) });
  const term = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!connectionId) return [];
    const tableResults = (tables.data ?? []).filter((table) => !term || table.name.toLowerCase().includes(term) || table.comment?.toLowerCase().includes(term)).slice(0, 20).map((table) => ({ type: "table" as const, table }));
    const historyResults = term ? (history.data ?? []).filter((entry) => entry.sql.toLowerCase().includes(term)).slice(0, 8).map((entry) => ({ type: "history" as const, entry })) : [];
    return [...tableResults, ...historyResults];
  }, [connectionId, tables.data, history.data, term]);

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="全局搜索" description="搜索当前数据库的表、视图和 SQL 执行历史。" className="max-w-[640px]">
      <div className="relative">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索表、视图和 SQL" placeholder="输入表名、注释或 SQL…" className="h-10 pl-9 text-sm" autoFocus onKeyDown={(event) => {
          if (event.key === "Enter" && results[0]) {
            const result = results[0];
            if (result.type === "table") onOpenData(result.table.name, result.table.schema || schema);
            else onOpenSql(result.entry.sql);
            onOpenChange(false);
          }
        }} />
      </div>
      <div className="mt-3 max-h-[400px] overflow-y-auto">
        {!connectionId && <p className="py-6 text-center text-xs text-muted-foreground">请先连接数据库。</p>}
        {connectionId && tables.isLoading && <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />加载对象…</div>}
        {connectionId && tables.isError && <p role="alert">表加载失败：{tables.error.message}</p>}
        {connectionId && history.isError && <p role="alert">历史加载失败：{history.error.message}</p>}
        {connectionId && !tables.isError && !history.isError && !tables.isLoading && !history.isLoading && results.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">没有匹配的结果</p>}
        {results.map((result, index) => {
          if (result.type === "table") {
            const table: TableSummary = result.table;
            return <button key={`table-${table.schema}-${table.name}`} onClick={() => { onOpenData(table.name, table.schema || schema); onOpenChange(false); }} className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left hover:bg-muted"><Table2 className="h-4 w-4 text-muted-foreground" /><div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{table.name}</p>{table.comment && <p className="truncate text-[10px] text-muted-foreground">{table.comment}</p>}</div>{index === 0 && <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />}</button>;
          }
          return <button key={`history-${result.entry.id}`} onClick={() => { onOpenSql(result.entry.sql); onOpenChange(false); }} className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left hover:bg-muted"><History className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /><div className="min-w-0 flex-1"><p className="truncate font-mono text-[11px]">{result.entry.sql.replace(/\s+/g, " ")}</p><p className="mt-0.5 text-[10px] text-muted-foreground">{result.entry.database} · {result.entry.duration_ms} ms</p></div></button>;
        })}
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-[10px] text-muted-foreground"><span className="flex items-center gap-1"><Command className="h-3 w-3" />Enter 打开第一个结果 · Esc 关闭</span><span>{results.length} 个结果</span></div>
    </Modal>
  );
}

