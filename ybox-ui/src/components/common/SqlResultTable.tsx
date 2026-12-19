import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, Copy, Search } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { toast } from "sonner";
import type { SqlResult } from "../../types/domain";
import { cn, displayCell } from "../../lib/utils";

interface SqlResultTableProps {
  result: SqlResult;
}

type SortState = { column: string; direction: "asc" | "desc" } | null;

export const SqlResultTable = memo(function SqlResultTable({ result }: SqlResultTableProps) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortState>(null);
  const [page, setPage] = useState(0);
  const [copiedCell, setCopiedCell] = useState<string | null>(null);
  const pageSize = 100;

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = term
      ? result.rows.filter((row) =>
          result.columns.some((column) => displayCell(row[column]).toLowerCase().includes(term)),
        )
      : result.rows;
    if (!sort) return rows;
    return [...rows].sort((left, right) => {
      const leftValue = left[sort.column];
      const rightValue = right[sort.column];
      if (leftValue === rightValue) return 0;
      if (leftValue === null || leftValue === undefined) return 1;
      if (rightValue === null || rightValue === undefined) return -1;
      const comparison =
        typeof leftValue === "number" && typeof rightValue === "number"
          ? leftValue - rightValue
          : String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true });
      return sort.direction === "asc" ? comparison : -comparison;
    });
  }, [result.columns, result.rows, search, sort]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleRows = filteredRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  const copyCell = async (value: unknown, key: string) => {
    const text = value === null || value === undefined ? "NULL" : displayCell(value);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCell(key);
      setTimeout(() => setCopiedCell(null), 1200);
    } catch {
      toast.error("无法复制单元格内容");
    }
  };

  if (result.columns.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-sm text-muted-foreground">
        语句执行成功，没有返回结果集
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-2.5 py-1">
        <div className="relative min-w-0 max-w-64 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
            placeholder="筛选当前结果…"
            aria-label="筛选当前结果"
            className="h-7 w-full rounded-md border border-border bg-panel pl-8 pr-3 text-xs outline-none transition-colors placeholder:text-muted-foreground/80 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-primary/10"
          />
        </div>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {search.trim() && filteredRows.length !== result.rows.length
            ? `${filteredRows.length.toLocaleString()} / ${result.rows.length.toLocaleString()} 行`
            : `${result.rows.length.toLocaleString()} 行`}
          {result.truncated ? " · 已达结果上限" : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="db-table w-full border-separate border-spacing-0 text-left">
          <thead className="sticky top-0 z-10 bg-panel-subtle">
            <tr>
              <th className="w-12 border-b border-r border-border/80 px-2 py-2 text-right font-normal text-muted-foreground">
                #
              </th>
              {result.columns.map((column) => (
                <th key={column} aria-sort={sort?.column === column ? (sort.direction === "asc" ? "ascending" : "descending") : undefined} className="min-w-32 border-b border-r border-border/80 px-3 py-2 last:border-r-0">
                  <button
                    type="button"
                    className={cn("flex items-center gap-1.5 font-semibold hover:text-primary", sort?.column === column && "text-primary")}
                    onClick={() =>
                      setSort((current) =>
                        current?.column === column
                          ? { column, direction: current.direction === "asc" ? "desc" : "asc" }
                          : { column, direction: "asc" },
                      )
                    }
                  >
                    <span className="max-w-64 truncate" title={column}>
                      {column}
                    </span>
                    {sort?.column === column ? (
                      sort.direction === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
                    ) : (
                      <ArrowUpDown className="size-3 text-muted-foreground/65" />
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rowIndex) => (
              <tr key={currentPage * pageSize + rowIndex} className="group even:bg-panel-subtle/60 hover:bg-primary-soft/55">
                <td className="border-b border-r border-border/80 px-2 py-1.5 db-meta text-right text-muted-foreground">
                  {currentPage * pageSize + rowIndex + 1}
                </td>
                {result.columns.map((column) => {
                  const value = row[column];
                  const key = `${currentPage}-${rowIndex}-${column}`;
                  const isNull = value === null || value === undefined;
                  return (
                    <td
                      key={column}
                      className="max-w-md border-b border-r border-border/80 px-3 py-1.5 last:border-r-0"
                      title={displayCell(value)}
                    >
                      <button
                        type="button"
                        onClick={() => void copyCell(value, key)}
                        className={cn(
                          "db-cell flex w-full items-center gap-2 truncate",
                          typeof value === "number" ? "justify-end text-right" : "text-left",
                          isNull && "db-null",
                          !isNull && typeof value === "object" && "db-code",
                        )}
                      >
                        <span className="truncate">{displayCell(value)}</span>
                        {copiedCell === key ? (
                          <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            {visibleRows.length === 0 && (
              <tr>
                <td colSpan={result.columns.length + 1} className="px-4 py-10 text-center text-muted-foreground">
                  没有匹配的记录
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
        <button
          type="button"
          className="grid size-7 place-items-center rounded-md border border-border bg-panel hover:bg-muted hover:text-foreground disabled:opacity-40"
          disabled={currentPage === 0}
          onClick={() => setPage(currentPage - 1)}
          aria-label="上一页"
        >
          <ChevronLeft className="size-3.5" />
        </button>
        <span className="min-w-10 text-center tabular-nums">
          {currentPage + 1} / {pageCount}
        </span>
        <button
          type="button"
          className="grid size-7 place-items-center rounded-md border border-border bg-panel hover:bg-muted hover:text-foreground disabled:opacity-40"
          disabled={currentPage >= pageCount - 1}
          onClick={() => setPage(currentPage + 1)}
          aria-label="下一页"
        >
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    </div>
  );
});
