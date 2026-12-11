import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  ExternalLink,
  FileJson,
  Filter,
  KeyRound,
  LoaderCircle,
  Maximize2,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  ShieldAlert,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type {
  ColumnInfo,
  DataFilter,
  SortSpec,
  TableDataRequest,
} from "../../types/domain";
import { cn, downloadFile, formatDuration, formatNumber } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { CellDetailDialog } from "./CellDetailDialog";
import { ColumnMenu } from "./ColumnMenu";
import { FilterBuilder } from "./FilterBuilder";
import { RowEditorDialog, type RowEditorTarget } from "./RowEditorDialog";
import {
  displayCellValue,
  isJsonColumn,
  primaryKeyColumns,
  rowIdentity,
  rowKeyValues,
} from "./data-browser-utils";

export interface DataBrowserProps {
  connectionId: string;
  database: string;
  schema?: string;
  table: string;
  readonly?: boolean;
  onOpenStructure?: () => void;
}

const PAGE_SIZES = [25, 50, 100, 200, 500, 1000];

function requestFor(
  props: DataBrowserProps,
  page: number,
  pageSize: number,
  filters: DataFilter[],
  search: string,
  sort: SortSpec | null,
): TableDataRequest {
  return {
    connection_id: props.connectionId,
    database: props.database,
    schema: props.schema,
    table: props.table,
    page,
    page_size: pageSize,
    filters,
    search: search.trim() || undefined,
    sort: sort ?? undefined,
  };
}

export function DataBrowser(props: DataBrowserProps) {
  const preferredPageSize = useWorkspace((state) => state.pageSize);
  const { connectionId, database, schema, table } = props;
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(preferredPageSize);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<DataFilter[]>([]);
  const [sort, setSort] = useState<SortSpec | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<RowEditorTarget | null>(null);
  const [cellDetail, setCellDetail] = useState<{ column: ColumnInfo; value: unknown } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const tableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPage(1);
    setSearchInput("");
    setSearch("");
    setFilters([]);
    setSort(null);
    setSelected(new Set());
    setHiddenColumns(new Set());
    setColumnWidths({});
    setEditing(null);
    setCellDetail(null);
    setConfirmDelete(false);
  }, [connectionId, database, schema, table]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  const metadataQuery = useQuery({
    queryKey: ["table-metadata", connectionId, database, schema, table],
    queryFn: () => api.getTableMetadata(connectionId, database, table, schema),
    staleTime: 30_000,
  });
  const metadata = metadataQuery.data;
  const columns = metadata?.columns ?? [];
  const keyColumns = useMemo(() => primaryKeyColumns(columns), [columns]);
  const isReadonly = props.readonly === true;
  const canEdit = keyColumns.length > 0 && !isReadonly && metadata?.capabilities.update !== false;
  const canInsert = metadata?.capabilities.insert !== false;
  const canDelete = metadata?.capabilities.delete !== false;
  const canWrite = !isReadonly;

  const dataRequest = requestFor(props, page, pageSize, filters, search, sort);
  const dataQuery = useQuery({
    queryKey: ["table-data", dataRequest, refreshKey],
    queryFn: () => api.getTableData(dataRequest),
    enabled: !!metadata,
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
  });
  const data = dataQuery.data;
  const rows = data?.rows ?? [];
  const total = data?.total;
  const pageCount = total === undefined ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const visibleColumns = columns.filter((column) => !hiddenColumns.has(column.name));
  const selectedRows = useMemo(
    () => rows.filter((row) => selected.has(rowIdentity(row, keyColumns))),
    [keyColumns, rows, selected],
  );
  const allVisibleSelected = rows.length > 0 && rows.every((row) => selected.has(rowIdentity(row, keyColumns)));
  const someVisibleSelected = rows.some((row) => selected.has(rowIdentity(row, keyColumns)));

  useEffect(() => {
    setSelected(new Set());
  }, [filters, page, pageSize, search, sort]);

  const refresh = useCallback(() => {
    setRefreshKey((value) => value + 1);
    void queryClient.invalidateQueries({ queryKey: ["table-metadata", connectionId, database, schema, table] });
  }, [connectionId, database, queryClient, schema, table]);

  const changeSort = (column: ColumnInfo) => {
    setSort((current) =>
      current?.column === column.name
        ? current.direction === "asc"
          ? { column: column.name, direction: "desc" }
          : null
        : { column: column.name, direction: "asc" },
    );
    setPage(1);
  };

  const toggleRow = (row: (typeof rows)[number]) => {
    if (!canEdit) return;
    const id = rowIdentity(row, keyColumns);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (!canEdit) return;
    setSelected((current) => {
      const next = new Set(current);
      for (const row of rows) {
        const id = rowIdentity(row, keyColumns);
        if (allVisibleSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const startResize = (columnName: string, event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = columnWidths[columnName] ?? 160;
    const handleMove = (moveEvent: PointerEvent) => {
      const width = Math.max(80, Math.min(640, startWidth + moveEvent.clientX - startX));
      setColumnWidths((current) => ({ ...current, [columnName]: width }));
    };
    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  };

  const handleMutation = async (
    values: Record<string, string | null>,
    mode: "insert" | "update",
    keys?: Record<string, string | null>,
  ) => {
    const common = {
      connection_id: connectionId,
      database,
      schema,
      table,
    };
    let affected: number;
    if (mode === "insert") {
      affected = await api.insertRow({ ...common, values });
    } else {
      if (!keys) throw new Error("缺少完整主键，无法更新记录");
      affected = await api.updateRow({ ...common, values, key_values: keys });
    }
    toast.success(mode === "insert" ? `已新增 ${affected} 条记录` : `已更新 ${affected} 条记录`);
    if (mode === "insert") {
      const latestTotal = total ?? 0;
      const lastPage = Math.max(1, Math.ceil((latestTotal + 1) / pageSize));
      setPage(lastPage);
    } else {
      setSelected(new Set());
    }
    refresh();
  };

  const deleteSelected = async () => {
    if (!canDelete || selectedRows.length === 0) return;
    setDeleting(true);
    try {
      const affected = await api.deleteRows({
        connection_id: connectionId,
        database,
        schema,
        table,
        key_values: selectedRows.map((row) => rowKeyValues(row, keyColumns)),
      });
      toast.success(`已删除 ${affected} 条记录`);
      setSelected(new Set());
      if (rows.length === selectedRows.length && page > 1) setPage((current) => current - 1);
      refresh();
    } catch (error) {
      toast.error("删除失败", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const exportRows = async (format: "csv" | "json") => {
    setExporting(true);
    try {
      const exported = await api.exportData({ ...dataRequest, page: 1, page_size: pageSize, format });
      downloadFile(exported.filename, exported.content, exported.mime_type);
      toast.success(`已导出全部筛选结果 · ${exported.filename}`);
      setExportOpen(false);
    } catch (error) {
      toast.error("导出失败", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setExporting(false);
    }
  };

  if (metadataQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" /> 正在读取表结构…
      </div>
    );
  }

  if (metadataQuery.isError || !metadata) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <ShieldAlert className="h-8 w-8 text-danger" />
        <div>
          <h3 className="text-sm font-semibold">无法打开数据表</h3>
          <p className="mt-1 max-w-md text-xs text-muted-foreground">
            {metadataQuery.error instanceof Error ? metadataQuery.error.message : String(metadataQuery.error ?? "未知错误")}
          </p>
        </div>
        <Button onClick={() => void metadataQuery.refetch()}><RefreshCw className="h-3.5 w-3.5" /> 重试</Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Table2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-semibold" title={table}>{table}</span>
          {schema && <Badge>{schema}</Badge>}
          <Badge className="border-success/20 bg-success-soft text-success">
            <Check className="h-2.5 w-2.5" /> 已连接
          </Badge>
          {metadata.kind && metadata.kind !== "table" && <Badge>{metadata.kind}</Badge>}
          {!canEdit && (
            <Badge className="border-warning/30 bg-warning-soft text-warning" title="该表没有声明主键，无法安全修改和删除记录">
              <KeyRound className="h-2.5 w-2.5" /> {isReadonly ? "只读连接" : "无主键 · 禁止改删"}
            </Badge>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={refresh} disabled={dataQuery.isFetching}>
            <RefreshCw className={cn("h-3.5 w-3.5", dataQuery.isFetching && "animate-spin")} /> 刷新
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setEditing({ mode: "insert" })} disabled={!canWrite || !canInsert || !metadata.capabilities.insert}>
            <Plus className="h-3.5 w-3.5" /> 新增
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDelete(true)}
            disabled={!canWrite || !canDelete || selectedRows.length === 0}
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" /> 删除{selectedRows.length > 0 ? ` (${selectedRows.length})` : ""}
          </Button>
          {props.onOpenStructure && (
            <Button variant="ghost" size="sm" onClick={props.onOpenStructure}>
              <ExternalLink className="h-3.5 w-3.5" /> 表结构
            </Button>
          )}
          <div className="relative">
            <Button onClick={() => setExportOpen((value) => !value)} disabled={exporting}>
              {exporting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} 导出
            </Button>
            {exportOpen && (
              <>
                <button className="fixed inset-0 z-20 cursor-default" aria-label="关闭导出菜单" onClick={() => setExportOpen(false)} />
                <div className="absolute right-0 top-9 z-30 w-64 rounded-lg border border-border bg-panel p-2 shadow-xl">
                  <div className="px-2 py-1.5 text-[10px] leading-4 text-muted-foreground">
                    导出全部筛选结果（最多 100,000 行），不是仅当前页。
                  </div>
                  <button className="flex w-full items-center gap-2 rounded px-2 py-2 text-xs hover:bg-muted" onClick={() => void exportRows("csv")}>
                    <FileJson className="h-3.5 w-3.5 text-success" /> CSV 表格文件
                  </button>
                  <button className="flex w-full items-center gap-2 rounded px-2 py-2 text-xs hover:bg-muted" onClick={() => void exportRows("json")}>
                    <FileJson className="h-3.5 w-3.5 text-primary" /> JSON 文件
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel-subtle px-3 py-2">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索全部字段…"
            className="pl-8"
          />
          {searchInput && (
            <button
              className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:bg-muted"
              onClick={() => { setSearchInput(""); setSearch(""); setPage(1); }}
              aria-label="清除搜索"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <FilterBuilder columns={columns} filters={filters} onApply={(nextFilters) => { setFilters(nextFilters); setPage(1); }} />
        <ColumnMenu columns={columns} hidden={hiddenColumns} onChange={setHiddenColumns} />
        <span className="mx-1 h-4 w-px bg-border" />
        <span className="text-[11px] text-muted-foreground">
          {total === undefined ? `${rows.length} 行` : `${formatNumber(total)} 条记录`}
          {data && <span className="ml-2 inline-flex items-center gap-1"><Clock3 className="h-3 w-3" /> {formatDuration(data.duration_ms)}</span>}
        </span>
        {filters.length > 0 && (
          <button className="ml-auto inline-flex items-center gap-1 text-[11px] text-primary hover:underline" onClick={() => { setFilters([]); setPage(1); }}>
            <Filter className="h-3 w-3" /> 清除 {filters.length} 个筛选条件
          </button>
        )}
      </div>

      <div ref={tableScrollRef} className="relative min-h-0 flex-1 overflow-auto bg-panel">
        <table className="w-max min-w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur">
            <tr>
              <th className="w-10 border-b border-r border-border px-2 py-2">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = someVisibleSelected && !allVisibleSelected;
                  }}
                  onChange={toggleAll}
                  disabled={!canEdit || rows.length === 0}
                  className="h-3.5 w-3.5 accent-[var(--primary)] disabled:opacity-40"
                  aria-label="选择当前页全部记录"
                />
              </th>
              <th className="w-12 border-b border-r border-border px-2 py-2 text-right font-normal text-muted-foreground">#</th>
              {visibleColumns.map((column) => {
                const activeSort = sort?.column === column.name;
                return (
                  <th
                    key={column.name}
                    className="group relative border-b border-r border-border px-2 py-0 last:border-r-0"
                    style={{ width: columnWidths[column.name] ?? 170, minWidth: 100, maxWidth: columnWidths[column.name] ?? 170 }}
                  >
                    <button
                      type="button"
                      className="flex h-9 w-full items-center gap-1.5 overflow-hidden pr-3 text-left font-medium hover:text-primary"
                      onClick={() => changeSort(column)}
                      title={`${column.name} · ${column.data_type} · 点击排序`}
                    >
                      {column.primary_key && <KeyRound className="h-3 w-3 shrink-0 text-warning" />}
                      <span className="truncate">{column.name}</span>
                      {activeSort ? (
                        sort.direction === "asc" ? <ArrowUp className="h-3 w-3 shrink-0 text-primary" /> : <ArrowDown className="h-3 w-3 shrink-0 text-primary" />
                      ) : (
                        <ArrowUpDown className="h-3 w-3 shrink-0 text-muted-foreground/40 opacity-0 group-hover:opacity-100" />
                      )}
                    </button>
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      onPointerDown={(event) => startResize(column.name, event)}
                      className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-primary/40"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => {
              const id = rowIdentity(row, keyColumns);
              const isSelected = canEdit && selected.has(id);
              return (
                <tr key={`${id}-${rowIndex}`} className={cn("group hover:bg-muted/30", isSelected && "bg-primary-soft/60")}>
                  <td className="border-b border-r border-border px-2 py-1.5 text-center">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleRow(row)}
                      disabled={!canEdit}
                      className="h-3.5 w-3.5 accent-[var(--primary)] disabled:opacity-40"
                      aria-label={`选择第 ${(page - 1) * pageSize + rowIndex + 1} 行`}
                    />
                  </td>
                  <td className="border-b border-r border-border px-2 py-1.5 text-right font-mono text-[10px] text-muted-foreground">
                    {(page - 1) * pageSize + rowIndex + 1}
                  </td>
                  {visibleColumns.map((column) => {
                    const value = row.values[column.name];
                    const isNull = value === null || value === undefined;
                    const text = displayCellValue(value);
                    const isLong = text.length > 80;
                    return (
                      <td
                        key={column.name}
                        className={cn(
                          "max-w-md border-b border-r border-border px-2 py-1.5 last:border-r-0",
                          column.primary_key && "bg-warning-soft/20",
                        )}
                        title={isLong ? `${text.slice(0, 500)}${text.length > 500 ? "…" : ""}` : text}
                      >
                        <button
                          type="button"
                          className={cn(
                            "flex w-full items-center gap-1.5 truncate text-left font-mono text-[11px] leading-5",
                            isNull && "italic text-muted-foreground",
                            isJsonColumn(column) && !isNull && "text-sky-600 dark:text-sky-400",
                          )}
                          onClick={() => setCellDetail({ column, value })}
                          onDoubleClick={() => canEdit && setEditing({ mode: "update", row })}
                          title="单击查看完整内容，双击编辑"
                        >
                          <span className="truncate">{text}</span>
                          {isLong && <Maximize2 className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />}
                        </button>
                      </td>
                    );
                  })}
                  <td className="sticky right-0 border-b border-l border-border bg-panel px-1.5 py-1 text-center">
                    <button
                      type="button"
                      className="rounded p-1 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100 disabled:opacity-30"
                      onClick={() => setEditing({ mode: "update", row })}
                      disabled={!canEdit}
                      title={canEdit ? "编辑记录" : "无主键，无法编辑"}
                      aria-label={`编辑第 ${(page - 1) * pageSize + rowIndex + 1} 行`}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && !dataQuery.isFetching && (
              <tr>
                <td colSpan={visibleColumns.length + 3} className="px-4 py-16 text-center text-muted-foreground">
                  <Rows3 className="mx-auto mb-2 h-7 w-7 opacity-40" />
                  {filters.length > 0 || search ? "没有符合筛选条件的记录" : "该表暂无数据"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {dataQuery.isFetching && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden bg-primary/10">
            <div className="h-full w-1/3 animate-pulse-soft bg-primary" />
          </div>
        )}
      </div>

      <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-3 py-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-2">
          <span>每页</span>
          <Select
            value={pageSize}
            onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); setSelected(new Set()); }}
            className="h-7 w-20"
          >
            {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
          </Select>
          <span>条</span>
          {selected.size > 0 && (
            <button className="ml-2 text-primary hover:underline" onClick={() => setSelected(new Set())}>
              清除选择 ({selected.size})
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {total !== undefined && <span>第 {formatNumber((page - 1) * pageSize + 1)}–{formatNumber(Math.min(page * pageSize, total))} 行，共 {formatNumber(total)} 行</span>}
          <Button variant="ghost" size="icon-sm" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1 || dataQuery.isFetching} title="上一页">
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="min-w-16 text-center tabular-nums">{page} / {pageCount}</span>
          <Button variant="ghost" size="icon-sm" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page >= pageCount || dataQuery.isFetching} title="下一页">
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <RowEditorDialog
        key={editing ? `${editing.mode}-${editing.row ? rowIdentity(editing.row, keyColumns) : "new"}` : "closed"}
        open={editing !== null}
        target={editing}
        columns={columns}
        onClose={() => setEditing(null)}
        onSubmit={handleMutation}
      />

      <CellDetailDialog
        column={cellDetail?.column ?? null}
        value={cellDetail?.value}
        onClose={() => setCellDetail(null)}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onConfirm={() => void deleteSelected()}
        title={`删除 ${selectedRows.length} 条记录？`}
        description="此操作将永久删除所选记录，无法在 YBox 中撤销。外键约束可能阻止删除，后端会返回具体错误。"
        confirmText="确认删除"
        loading={deleting}
      />
    </div>
  );
}

