import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Code2,
  Copy,
  CornerDownLeft,
  Download,
  FileJson,
  Filter,
  KeyRound,
  LoaderCircle,
  Maximize2,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  ShieldAlert,
  SquarePen,
  Table2,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, isTauri, pickExportPath } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import type {
  ColumnInfo,
  DataFilter,
  DataRow,
  SortSpec,
  TableDataRequest,
} from "@/types/domain";
import { cn, errorMessage, quoteIdent, downloadFile, formatDuration, formatNumber } from "@/lib/utils";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { CellDetailDialog } from "./CellDetailDialog";
import { ColumnMenu } from "./ColumnMenu";
import { FilterBuilder } from "./FilterBuilder";
import { RowEditorDialog, type RowEditorTarget } from "./RowEditorDialog";
import { useVirtualRows } from "./virtual-rows";
import {
  displayCellValue,
  isBooleanColumn,
  isJsonColumn,
  isNumericColumn,
  primaryKeyColumns,
  rowIdentity,
  rowKeyValues,
  hasRowIdentity,
  serializeCellValue,
} from "./data-browser-utils";

export interface DataBrowserProps {
  connectionId: string;
  database: string;
  schema?: string;
  table: string;
  readonly?: boolean;
  connectionName?: string;
  dialect?: import("@/types/domain").DatabaseType;
  onOpenStructure?: () => void;
  onOpenQuery?: () => void;
}

const PAGE_SIZES = [25, 50, 100, 200, 500, 1000];

function cleanIdentifier(value: string) {
  return value.trim().replace(/^[`"\[\]]+|[`"\[\]]+$/g, "");
}

function splitWhereConditions(clause: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  let depth = 0;
  for (let index = 0; index < clause.length; index += 1) {
    const character = clause[index];
    if (quote) {
      current += character;
      if (character === quote) {
        if (clause[index + 1] === quote) {
          current += clause[index + 1];
          index += 1;
        } else {
          quote = "";
        }
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      current += character;
      continue;
    }
    if (character === "(") {
      depth += 1;
      current += character;
      continue;
    }
    if (character === ")") {
      depth = Math.max(0, depth - 1);
      current += character;
      continue;
    }
    if (depth === 0) {
      const rest = clause.slice(index);
      const separator = /^(\s+and\s+)/i.exec(rest);
      if (separator) {
        parts.push(current.trim());
        current = "";
        index += separator[1].length - 1;
        continue;
      }
      if (/^\s+or\s+/i.test(rest)) {
        throw new Error("不支持 OR 条件，请使用 AND 连接多个条件");
      }
    }
    current += character;
  }
  if (quote) throw new Error("条件中的引号未闭合");
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function parseWhereValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "'" || first === '"') && last === first) {
      return trimmed.slice(1, -1).replaceAll(first + first, first);
    }
  }
  return trimmed;
}

function parseWhereClause(input: string, columns: ColumnInfo[]): DataFilter[] {
  const clause = input.trim().replace(/^where\s+/i, "");
  if (!clause) return [];
  const columnByName = new Map(columns.map((column) => [column.name.toLowerCase(), column.name]));
  return splitWhereConditions(clause).map((condition) => {
    const nullMatch = /^([`"\w.]+)\s+is\s+(not\s+)?null$/i.exec(condition);
    if (nullMatch) {
      const column = cleanIdentifier(nullMatch[1]).toLowerCase();
      const actual = columnByName.get(column);
      if (!actual) throw new Error(`未知字段：${nullMatch[1]}`);
      return { column: actual, operator: nullMatch[2] ? "not_null" : "is_null" };
    }
    const match = /^([`"\w.]+)\s*(>=|<=|!=|<>|=|>|<)\s*(.+)$/.exec(condition);
    if (!match) throw new Error(`无法解析条件：${condition}`);
    const column = cleanIdentifier(match[1]).toLowerCase();
    const actual = columnByName.get(column);
    if (!actual) throw new Error(`未知字段：${match[1]}`);
    const operator: DataFilter["operator"] =
      match[2] === "=" ? "eq"
        : match[2] === "!=" || match[2] === "<>" ? "neq"
          : match[2] === ">" ? "gt"
            : match[2] === ">=" ? "gte"
              : match[2] === "<" ? "lt" : "lte";
    return { column: actual, operator, value: parseWhereValue(match[3]) };
  });
}

function parseOrderByClause(input: string, columns: ColumnInfo[]): SortSpec | null {
  const clause = input.trim().replace(/^order\s+by\s+/i, "");
  if (!clause) return null;
  const match = /^([`"\w.]+)(?:\s+(asc|desc))?$/i.exec(clause);
  if (!match) throw new Error("ORDER BY 仅支持单个字段，例如 id DESC");
  const column = cleanIdentifier(match[1]);
  const actual = columns.find((item) => item.name.toLowerCase() === column.toLowerCase());
  if (!actual) {
    throw new Error(`未知排序字段：${match[1]}`);
  }
  return { column: actual.name, direction: match[2]?.toLowerCase() === "desc" ? "desc" : "asc" };
}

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
  const showFieldTypes = useWorkspace((state) => state.showFieldTypes);
  const tableFontSize = useWorkspace((state) => state.tableFontSize);
  const { connectionId, database, schema, table } = props;
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(preferredPageSize);
  const [filters, setFilters] = useState<DataFilter[]>([]);
  const [quickFilters, setQuickFilters] = useState<DataFilter[]>([]);
  const [quickSearch, setQuickSearch] = useState("");
  const [whereInput, setWhereInput] = useState("");
  const [orderInput, setOrderInput] = useState("");
  const [toolbarError, setToolbarError] = useState<{ field: "where" | "order"; message: string } | null>(null);
  const [sort, setSort] = useState<SortSpec | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<RowEditorTarget | null>(null);
  const [cellDetail, setCellDetail] = useState<{ column: ColumnInfo; value: unknown; row: DataRow } | null>(null);
  const [pendingEdits, setPendingEdits] = useState<Record<string, { row: DataRow; values: Record<string, string | null> }>>({});
  const [editingCell, setEditingCell] = useState<{ rowId: string; row: DataRow; column: ColumnInfo } | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [submittingEdits, setSubmittingEdits] = useState(false);
  const cancelEditRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [jumpPage, setJumpPage] = useState("");
  const tableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPage(1);
    setFilters([]);
    setQuickFilters([]);
    setQuickSearch("");
    setWhereInput("");
    setOrderInput("");
    setToolbarError(null);
    setSort(null);
    setSelected(new Set());
    setHiddenColumns(new Set());
    setColumnWidths({});
    setEditing(null);
    setCellDetail(null);
    setPendingEdits({});
    setEditingCell(null);
    setEditDraft("");
    setSubmittingEdits(false);
    cancelEditRef.current = false;
    setConfirmDelete(false);
    setJumpPage("");
  }, [connectionId, database, schema, table]);

  const metadataQuery = useQuery({
    queryKey: ["tableMetadata", connectionId, database, schema, table],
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

  const effectiveFilters = useMemo(() => [...filters, ...quickFilters], [filters, quickFilters]);
  const dataRequest = requestFor(props, page, pageSize, effectiveFilters, quickSearch, sort);
  const dataQuery = useQuery({
    queryKey: ["table-data", dataRequest, refreshKey],
    queryFn: () => api.getTableData(dataRequest),
    enabled: !!metadata,
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
  });
  const data = dataQuery.isError ? undefined : dataQuery.data;
  const rows = data?.rows ?? [];
  const currentPageReady = Boolean(data) && !dataQuery.isPlaceholderData && !dataQuery.isError;
  const canModifyRows = canEdit && currentPageReady;
  const pendingChangeCount = useMemo(
    () => Object.values(pendingEdits).reduce((sum, entry) => sum + Object.keys(entry.values).length, 0),
    [pendingEdits],
  );
  const cellDetailEditable = Boolean(
    cellDetail
    && canModifyRows
    && hasRowIdentity(cellDetail.row, keyColumns)
    && !keyColumns.some((key) => key.name === cellDetail.column.name),
  );
  const cellDetailReadOnlyNote = !cellDetail
    ? undefined
    : isReadonly
      ? "只读连接不可修改数据。"
      : keyColumns.length === 0
        ? "该表缺少主键，无法安全修改记录。"
        : !hasRowIdentity(cellDetail.row, keyColumns)
          ? "该行缺少完整且非 NULL 的主键，无法修改。"
          : keyColumns.some((key) => key.name === cellDetail.column.name)
            ? "主键用于定位记录，不可修改。"
            : metadata?.capabilities.update === false
              ? "当前表不支持更新。"
              : !currentPageReady
                ? "正在读取记录，请稍后再试。"
                : undefined;
  const total = data?.total;
  const filterCount = effectiveFilters.length + (quickSearch ? 1 : 0);
  const qualified = [props.dialect === "postgres" || props.dialect === "sqlserver" || props.dialect === "oracle" ? schema : undefined, table].filter((v): v is string => !!v).map(v => quoteIdent(v, props.dialect)).join(".");
  const sqlTemplate = props.dialect === "sqlserver"
    ? `SELECT TOP ${pageSize} * FROM ${qualified}`
    : props.dialect === "oracle"
      ? `SELECT * FROM ${qualified} FETCH FIRST ${pageSize} ROWS ONLY`
      : `SELECT * FROM ${qualified} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  const pageCount = total === undefined ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const visibleColumns = columns.filter((column) => !hiddenColumns.has(column.name));
  const virtualRows = useVirtualRows(
    tableScrollRef,
    rows.length,
    `${visibleColumns.map((column) => column.name).join("|")}:${tableFontSize}`,
  );
  const selectableRows = useMemo(() => rows.filter((row) => hasRowIdentity(row, keyColumns)), [rows, keyColumns]);
  const selectedRows = useMemo(
    () => selectableRows.filter((row) => selected.has(rowIdentity(row, keyColumns))),
    [keyColumns, selectableRows, selected],
  );
  const allVisibleSelected = selectableRows.length > 0 && selectedRows.length === selectableRows.length;
  const someVisibleSelected = selectedRows.length > 0;

  useEffect(() => {
    setSelected(new Set());
    setEditingCell(null);
    setEditDraft("");
    cancelEditRef.current = false;
    const scrollArea = tableScrollRef.current;
    if (scrollArea) scrollArea.scrollTop = 0;
  }, [filters, quickFilters, quickSearch, page, pageSize, sort]);

  const refresh = useCallback(() => {
    setRefreshKey((value) => value + 1);
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const key = query.queryKey;
        if (key[0] !== "table-data") return false;
        const request = key[1] as { connection_id?: string; database?: string; schema?: string; table?: string } | undefined;
        return request?.connection_id === connectionId
          && request.database === database
          && (request.schema ?? "") === (schema ?? "")
          && request.table === table;
      },
    });
    void queryClient.invalidateQueries({ queryKey: ["tableMetadata", connectionId, database] });
    void queryClient.invalidateQueries({ queryKey: ["tableMetadata", "inspector", connectionId, database] });
    void queryClient.invalidateQueries({ queryKey: ["overview", connectionId, database] });
    void queryClient.invalidateQueries({ queryKey: ["tables", connectionId, database] });
    void queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId, database] });
  }, [connectionId, database, queryClient, schema, table]);

  const changeSort = (column: ColumnInfo) => {
    const next = sort?.column === column.name
      ? sort.direction === "asc"
        ? { column: column.name, direction: "desc" as const }
        : null
      : { column: column.name, direction: "asc" as const };
    setSort(next);
    setOrderInput(next ? `${next.column} ${next.direction.toUpperCase()}` : "");
    setToolbarError((current) => current?.field === "order" ? null : current);
    setPage(1);
  };

  const applyWhere = () => {
    const input = whereInput.trim();
    if (input && !/[=<>]|\bis\s+(?:not\s+)?null\b/i.test(input)) {
      if (/\b(?:like|ilike|in|between|or)\b/i.test(input) || input.includes("(")) {
        setToolbarError({
          field: "where",
          message: "仅支持 =、!=、<>、>、>=、<、<=、IS [NOT] NULL，并使用 AND 连接条件",
        });
        return;
      }
      setQuickSearch(input);
      setQuickFilters([]);
      setToolbarError((current) => current?.field === "where" ? null : current);
      setPage(1);
      return;
    }
    try {
      const next = parseWhereClause(whereInput, columns);
      setQuickSearch("");
      setQuickFilters(next);
      setToolbarError((current) => current?.field === "where" ? null : current);
      setPage(1);
    } catch (error) {
      setToolbarError({ field: "where", message: errorMessage(error) });
    }
  };

  const applyOrder = () => {
    try {
      const next = parseOrderByClause(orderInput, columns);
      setSort(next);
      setToolbarError((current) => current?.field === "order" ? null : current);
      setPage(1);
    } catch (error) {
      setToolbarError({ field: "order", message: errorMessage(error) });
    }
  };

  const clearQuickWhere = () => {
    setQuickFilters([]);
    setQuickSearch("");
    setWhereInput("");
    setToolbarError((current) => current?.field === "where" ? null : current);
    setPage(1);
  };

  const clearFilters = () => {
    setFilters([]);
    clearQuickWhere();
  };

  const clearSort = () => {
    setOrderInput("");
    setSort(null);
    setToolbarError((current) => current?.field === "order" ? null : current);
    setPage(1);
  };

  const copyCurrentPage = async () => {
    if (!currentPageReady) return;
    const header = visibleColumns.map((column) => column.name).join("\t");
    const body = rows.map((row) =>
      visibleColumns.map((column) => displayCellValue(row.values[column.name])).join("\t"),
    );
    try {
      await navigator.clipboard.writeText([header, ...body].join("\n"));
      toast.success(`已复制 ${rows.length} 行`);
    } catch {
      toast.error("复制失败");
    }
  };

  const toggleRow = (row: (typeof rows)[number]) => {
    if (!canModifyRows || !hasRowIdentity(row, keyColumns)) return;
    const id = rowIdentity(row, keyColumns);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (!canModifyRows) return;
    setSelected((current) => {
      const next = new Set(current);
      for (const row of selectableRows) {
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
    const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 200;
    const handleMove = (moveEvent: PointerEvent) => {
      const width = Math.max(80, Math.min(640, startWidth + moveEvent.clientX - startX));
      setColumnWidths((current) => ({ ...current, [columnName]: width }));
    };
    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const applyPendingValue = (row: DataRow, column: ColumnInfo, nextValue: string | null) => {
    const rowId = rowIdentity(row, keyColumns);
    const original = row.values[column.name];
    const originalIsNull = original === null || original === undefined;
    const originalSerialized = serializeCellValue(original);
    let unchanged: boolean;
    if (isBooleanColumn(column)) {
      const originalBool = originalIsNull
        ? null
        : originalSerialized === "1" || originalSerialized?.toLowerCase() === "true" ? "1" : "0";
      unchanged = nextValue === originalBool;
    } else if (originalIsNull) {
      unchanged = nextValue === null || nextValue === "";
    } else {
      unchanged = nextValue === originalSerialized;
    }
    setPendingEdits((current) => {
      const next = { ...current };
      const entry = next[rowId] ? { ...next[rowId], row, values: { ...next[rowId].values } } : { row, values: {} };
      if (unchanged) {
        delete entry.values[column.name];
        if (Object.keys(entry.values).length === 0) delete next[rowId];
        else next[rowId] = entry;
      } else {
        entry.values[column.name] = nextValue;
        next[rowId] = entry;
      }
      return next;
    });
  };

  const startCellEdit = (row: DataRow, column: ColumnInfo) => {
    const rowId = rowIdentity(row, keyColumns);
    const pending = pendingEdits[rowId]?.values;
    const hasPending = Boolean(pending && Object.prototype.hasOwnProperty.call(pending, column.name));
    const current = hasPending ? pending?.[column.name] ?? null : row.values[column.name];
    const currentNull = current === null || current === undefined;
    let draft = "";
    if (isBooleanColumn(column)) {
      const serialized = serializeCellValue(current);
      draft = currentNull ? "" : serialized === "1" || serialized?.toLowerCase() === "true" ? "1" : "0";
    } else if (!currentNull) {
      draft = serializeCellValue(current) ?? "";
    }
    cancelEditRef.current = false;
    setEditingCell({ rowId, row, column });
    setEditDraft(draft);
  };

  const commitCellEdit = () => {
    if (!editingCell) return;
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    const { row, column } = editingCell;
    if (isBooleanColumn(column)) {
      applyPendingValue(row, column, editDraft === "" ? null : editDraft);
    } else if (!column.nullable && editDraft.trim() === "") {
      toast.error(`${column.name} 不能为空`);
    } else {
      applyPendingValue(row, column, editDraft);
    }
    setEditingCell(null);
    setEditDraft("");
  };

  const submitPendingEdits = async () => {
    if (!canModifyRows || submittingEdits || pendingChangeCount === 0) return;
    setSubmittingEdits(true);
    setEditingCell(null);
    setEditDraft("");
    const common = { connection_id: connectionId, database, schema, table };
    const remaining = { ...pendingEdits };
    let updatedCells = 0;
    let updatedRows = 0;
    try {
      for (const [rowId, entry] of Object.entries(pendingEdits)) {
        updatedRows += await api.updateRow({
          ...common,
          values: entry.values,
          key_values: rowKeyValues(entry.row, keyColumns),
        });
        updatedCells += Object.keys(entry.values).length;
        delete remaining[rowId];
        setPendingEdits({ ...remaining });
      }
      setSelected(new Set());
      toast.success(`已提交 ${updatedCells} 处修改`);
      refresh();
    } catch (error) {
      toast.error("提交修改失败", { description: errorMessage(error) });
      if (updatedRows > 0) refresh();
    } finally {
      setSubmittingEdits(false);
    }
  };

  const rollbackPendingEdits = () => {
    if (pendingChangeCount === 0) return;
    cancelEditRef.current = true;
    setEditingCell(null);
    setEditDraft("");
    setPendingEdits({});
    toast.info("已回滚未提交的修改");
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
      if (keys) {
        const rowId = rowIdentity({ values: keys }, keyColumns);
        setPendingEdits((current) => {
          if (!current[rowId]) return current;
          const next = { ...current };
          delete next[rowId];
          return next;
        });
      }
    }
    refresh();
  };

  const deleteSelected = async () => {
    if (!canDelete || !canModifyRows || selectedRows.length === 0) return;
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
      const deletedIds = new Set(selectedRows.map((row) => rowIdentity(row, keyColumns)));
      setPendingEdits((current) => Object.fromEntries(Object.entries(current).filter(([rowId]) => !deletedIds.has(rowId))));
      setSelected(new Set());
      if (rows.length === selectedRows.length && page > 1) setPage((current) => current - 1);
      refresh();
    } catch (error) {
      toast.error("删除失败", { description: errorMessage(error) });
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const exportRows = async (format: "csv" | "json") => {
    setExporting(true);
    try {
      const request = { ...dataRequest, page: 1, page_size: pageSize };
      if (isTauri()) {
        // 桌面端由后端分块直接写入用户选择的文件，避免把大段导出内容经 IPC 传回前端。
        const path = await pickExportPath(`${props.table}.${format}`, format);
        if (!path) {
          setExportOpen(false);
          return;
        }
        const exported = await api.exportData({ ...request, format, path });
        toast.success(`已导出全部筛选结果 · ${exported.filename}`, { description: path });
      } else {
        const exported = await api.exportData({ ...request, format });
        downloadFile(exported.filename, exported.content, exported.mime_type);
        toast.success(`已导出全部筛选结果 · ${exported.filename}`);
      }
      setExportOpen(false);
    } catch (error) {
      toast.error("导出失败", { description: errorMessage(error) });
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
        <div role="alert" className="min-w-0">
          <h3 className="text-sm font-semibold">无法打开数据表</h3>
          <p className="mt-1 max-w-md whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {metadataQuery.error instanceof Error ? metadataQuery.error.message : String(metadataQuery.error ?? "未知错误")}
          </p>
        </div>
        <Button disabled={metadataQuery.isFetching} onClick={() => void metadataQuery.refetch()}><RefreshCw className="h-3.5 w-3.5" /> 重试</Button>
      </div>
    );
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 @min-[860px]:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
            <Table2 className="size-[18px]" />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {props.connectionName && (
                <>
                  <span className="max-w-32 truncate">{props.connectionName}</span>
                  <ChevronRight className="size-3 shrink-0 opacity-60" />
                </>
              )}
              <span className="truncate">{database}</span>
              {schema && schema !== database && (
                <>
                  <ChevronRight className="size-3 shrink-0 opacity-60" />
                  <span className="truncate">{schema}</span>
                </>
              )}
              <ChevronRight className="size-3 shrink-0 opacity-60" />
              <span className="shrink-0">浏览数据</span>
            </div>
            <h1 className="mt-0.5 truncate text-lg font-semibold leading-tight tracking-tight" title={table}>{table}</h1>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {(!canEdit && (isReadonly || !keyColumns.length)) && (
            <Badge className="border-warning/30 bg-warning-soft text-warning" title={isReadonly ? "此连接为只读" : "该表缺少主键，无法安全修改或删除记录"}>
              <KeyRound className="size-3" /> {isReadonly ? "只读连接" : "无主键"}
            </Badge>
          )}
          {props.onOpenStructure && (
            <Button onClick={props.onOpenStructure}>表结构</Button>
          )}
          {props.onOpenQuery && (
            <Button onClick={props.onOpenQuery}>
              <SquarePen className="size-3.5" />查询此表
            </Button>
          )}
        </div>
      </header>

      <div className="mx-3 mb-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-panel @min-[860px]:mx-5">
        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel-subtle px-2.5 py-1.5">
          <QuickQueryField
            label="WHERE"
            value={whereInput}
            onChange={setWhereInput}
            onApply={applyWhere}
            onClear={clearQuickWhere}
            placeholder="条件或关键词"
            className="basis-36"
          />
          <QuickQueryField
            label="ORDER BY"
            value={orderInput}
            onChange={setOrderInput}
            onApply={applyOrder}
            onClear={clearSort}
            placeholder="例如 id DESC"
            className="basis-40 @min-[690px]:max-w-60"
          />
          <div className="ml-auto flex items-center gap-2">
            <FilterBuilder columns={columns} filters={filters} onApply={(nextFilters) => { setFilters(nextFilters); setPage(1); }} />
            <ColumnMenu columns={columns} hidden={hiddenColumns} onChange={setHiddenColumns} />
          </div>
        </div>
        {toolbarError && (
          <div role="alert" className="flex min-h-8 shrink-0 items-center border-b border-danger/20 bg-danger-soft px-3 py-1.5 text-xs text-danger">
            {toolbarError.message}
          </div>
        )}

        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
          <Button variant="ghost" size="sm" onClick={() => setEditing({ mode: "insert" })} disabled={!canWrite || !canInsert || !metadata.capabilities.insert} className="font-semibold text-foreground">
            <Plus className="size-3.5 text-primary" /> 新增行
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDelete(true)}
            disabled={!canDelete || !canModifyRows || selectedRows.length === 0}
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="size-3.5" /> 删除行{selectedRows.length > 0 ? ` (${selectedRows.length})` : ""}
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => void submitPendingEdits()}
            disabled={pendingChangeCount === 0 || submittingEdits || !canModifyRows}
            title="提交所有未保存的单元格修改"
          >
            {submittingEdits ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} 提交
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={rollbackPendingEdits}
            disabled={pendingChangeCount === 0 || submittingEdits}
            title="放弃所有未提交的单元格修改"
          >
            <Undo2 className="size-3.5" /> 回滚
          </Button>
          {pendingChangeCount > 0 && (
            <span role="status" className="rounded-full bg-warning-soft px-2 py-0.5 text-caption font-medium text-warning">
              {pendingChangeCount} 处修改
            </span>
          )}
          <span className="mx-1 h-4 w-px bg-border" />
          <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={dataQuery.isFetching} title="刷新" aria-label="刷新">
            <RefreshCw className={cn("size-3.5", dataQuery.isFetching && "animate-spin")} />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={() => void copyCurrentPage()} disabled={!currentPageReady} title="复制当前页" aria-label="复制当前页">
            <Copy className="size-3.5" />
          </Button>
          {props.dialect !== "mongodb" && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void navigator.clipboard.writeText(sqlTemplate).then(() => toast.success("SQL 模板已复制"))}
              title="复制 SQL 模板"
              aria-label="复制 SQL 模板"
            >
              <Code2 className="size-3.5" />
            </Button>
          )}
          <div className="relative">
            <Button variant="ghost" size="sm" onClick={() => setExportOpen((value) => !value)} disabled={exporting} aria-expanded={exportOpen}>
              {exporting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} 导出
            </Button>
            {exportOpen && (
              <>
                <button className="fixed inset-0 z-20 cursor-default" aria-label="关闭导出菜单" onClick={() => setExportOpen(false)} />
                <div className="absolute left-0 top-9 z-30 w-64 rounded-xl border border-border/80 bg-panel p-2 shadow-[0_16px_40px_-12px_rgba(15,23,42,0.4)]">
                  <div className="px-2 py-1.5 text-micro leading-4 text-muted-foreground">
                    导出全部筛选结果（最多 100,000 行），不是仅当前页。
                  </div>
                  <button className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs hover:bg-muted" onClick={() => void exportRows("csv")}>
                    <FileJson className="h-3.5 w-3.5 text-success" /> CSV 表格文件
                  </button>
                  <button className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs hover:bg-muted" onClick={() => void exportRows("json")}>
                    <FileJson className="h-3.5 w-3.5 text-primary" /> JSON 文件
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
            {filterCount === 0 && !sort && (
              <span className="inline-flex items-center gap-1.5 pr-1"><Rows3 className="size-3.5" />全部行</span>
            )}
            {filterCount > 0 && (
              <button type="button" onClick={clearFilters} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary-soft px-2 font-medium text-primary hover:bg-primary/15" aria-label="清除所有筛选" title="清除所有筛选">
                <Filter className="size-3 shrink-0" />筛选 {filterCount}<X className="size-3 shrink-0" />
              </button>
            )}
            {sort && (
              <button type="button" onClick={clearSort} className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md bg-primary-soft px-2 font-medium text-primary hover:bg-primary/15" aria-label="清除排序" title="清除排序">
                {sort.direction === "asc" ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" />}
                <span className="max-w-24 truncate">{sort.column}</span><X className="size-3 shrink-0" />
              </button>
            )}
          </div>
        </div>

        <div ref={tableScrollRef} className="relative min-h-0 flex-1 overflow-auto">
          <table className="db-table w-full border-separate border-spacing-0 text-left">
            <thead className="sticky top-0 z-10 bg-panel-subtle">
              <tr>
                <th className="min-w-9 border-b border-r border-border px-2 py-2 text-center">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    ref={(input) => {
                      if (input) input.indeterminate = someVisibleSelected && !allVisibleSelected;
                    }}
                    onChange={toggleAll}
                    disabled={!canModifyRows || selectableRows.length === 0}
                    className="h-3.5 w-3.5 accent-[var(--primary)] disabled:opacity-40"
                    aria-label="选择当前页全部记录"
                  />
                </th>
                <th className="w-12 min-w-10 border-b border-r border-border px-2 py-2 text-right font-normal text-muted-foreground">#</th>
                {visibleColumns.map((column) => {
                  const activeSort = sort?.column === column.name;
                  return (
                    <th
                      key={column.name}
                      aria-sort={activeSort ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                      className={cn("group relative border-b border-r border-border/80 p-0", activeSort && "bg-primary-soft")}
                      style={{ width: columnWidths[column.name], minWidth: Math.min(120, columnWidths[column.name] ?? 120) }}
                    >
                      <button
                        type="button"
                        className="flex min-h-12 w-full flex-col justify-center gap-0.5 overflow-hidden px-3 py-1.5 text-left hover:text-primary"
                        onClick={() => changeSort(column)}
                        title={`${column.name} · ${column.data_type} · 点击排序`}
                      >
                        <span className="flex w-full items-center gap-1.5">
                          {column.primary_key && <KeyRound className="h-3 w-3 shrink-0 text-warning" />}
                          <span className="truncate font-semibold">{column.name}</span>
                          <span className="ml-auto shrink-0">
                            {activeSort ? (
                              sort.direction === "asc" ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                            ) : (
                              <ArrowUpDown className="h-3 w-3 text-muted-foreground/40 group-hover:text-muted-foreground" />
                            )}
                          </span>
                        </span>
                        {showFieldTypes && (
                          <span className="db-meta max-w-full truncate font-mono font-normal text-muted-foreground">
                            {column.data_type}{column.length ? `(${column.length})` : ""}
                          </span>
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
                <th scope="col" className="sticky right-0 min-w-9 border-b border-border bg-panel-subtle"><span className="sr-only">编辑</span></th>
              </tr>
            </thead>
            <tbody>
              {virtualRows.virtualized && virtualRows.topHeight > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={visibleColumns.length + 3} className="border-0 p-0" style={{ height: virtualRows.topHeight }} />
                </tr>
              )}
              {rows.slice(virtualRows.start, virtualRows.end).map((row, visibleRowIndex) => {
                const rowIndex = virtualRows.start + visibleRowIndex;
                const id = rowIdentity(row, keyColumns);
                const canModifyRow = canModifyRows && hasRowIdentity(row, keyColumns);
                const isSelected = canModifyRow && selected.has(id);
                return (
                  <tr key={`${id}-${rowIndex}`} data-virtual-row className={cn("group hover:bg-primary-soft/55", isSelected ? "bg-primary-soft" : rowIndex % 2 === 1 && "bg-panel-subtle/60")}>
                    <td className="border-b border-r border-border px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleRow(row)}
                        disabled={!canModifyRow}
                        className="h-3.5 w-3.5 accent-[var(--primary)] disabled:opacity-40"
                        aria-label={`选择第 ${(page - 1) * pageSize + rowIndex + 1} 行`}
                      />
                    </td>
                    <td className="border-b border-r border-border px-2 py-1.5 db-meta text-right text-muted-foreground">
                      {(page - 1) * pageSize + rowIndex + 1}
                    </td>
                    {visibleColumns.map((column) => {
                      const value = row.values[column.name];
                      const pendingValues = pendingEdits[id]?.values;
                      const hasPending = Boolean(pendingValues && Object.prototype.hasOwnProperty.call(pendingValues, column.name));
                      const effectiveValue = hasPending ? pendingValues?.[column.name] ?? null : value;
                      const isNull = effectiveValue === null || effectiveValue === undefined;
                      const booleanValue = isBooleanColumn(column)
                        ? (effectiveValue === true || effectiveValue === 1 || effectiveValue === "1" || effectiveValue === "true" ? "true" : "false")
                        : "";
                      const text = isNull ? "NULL" : booleanValue || displayCellValue(effectiveValue);
                      const isLong = text.length > 80;
                      const numeric = typeof effectiveValue === "number" || (isNumericColumn(column) && !booleanValue);
                      const code = isJsonColumn(column);
                      const isKeyColumn = keyColumns.some((key) => key.name === column.name);
                      const canEditCell = canModifyRow && !isKeyColumn && metadata?.capabilities.update !== false;
                      const isEditing = editingCell?.rowId === id && editingCell.column.name === column.name;
                      return (
                        <td
                          key={column.name}
                          className={cn(
                            "max-w-md border-b border-r border-border px-3 py-1.5",
                            hasPending && "bg-warning-soft",
                            isEditing && "px-1.5 py-1",
                          )}
                          title={isEditing ? undefined : isLong ? `${text.slice(0, 500)}${text.length > 500 ? "…" : ""}` : text}
                        >
                          {isEditing ? (
                            isBooleanColumn(column) ? (
                              <select
                                autoFocus
                                aria-label={`编辑 ${column.name}`}
                                value={editDraft}
                                disabled={submittingEdits}
                                onChange={(event) => setEditDraft(event.target.value)}
                                onBlur={commitCellEdit}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    cancelEditRef.current = true;
                                    setEditingCell(null);
                                    setEditDraft("");
                                  }
                                }}
                                className="h-7 w-full rounded-md border border-primary bg-panel px-1.5 db-cell outline-none ring-2 ring-primary/20"
                              >
                                {column.nullable && <option value="">NULL</option>}
                                <option value="1">true</option>
                                <option value="0">false</option>
                              </select>
                            ) : (
                              <input
                                autoFocus
                                aria-label={`编辑 ${column.name}`}
                                value={editDraft}
                                disabled={submittingEdits}
                                spellCheck={false}
                                onChange={(event) => setEditDraft(event.target.value)}
                                onBlur={commitCellEdit}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    cancelEditRef.current = true;
                                    setEditingCell(null);
                                    setEditDraft("");
                                  }
                                }}
                                className={cn("db-cell h-7 w-full rounded-md border border-primary bg-panel px-2 outline-none ring-2 ring-primary/20",
                                  numeric && "text-right", code && "db-code")}
                              />
                            )
                          ) : (
                            <div className="flex min-w-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={!currentPageReady}
                                className={cn(
                                  "db-cell flex min-w-0 flex-1 items-center gap-1.5 truncate",
                                  numeric ? "justify-end text-right" : "text-left",
                                  isNull && "db-null",
                                  code && !isNull && "db-code text-sky-700 dark:text-sky-300",
                                )}
                                onClick={() => {
                                  if (canEditCell) startCellEdit(row, column);
                                  else setCellDetail({ column, value: effectiveValue, row });
                                }}
                                title={canEditCell ? "单击编辑单元格" : "查看完整内容"}
                              >
                                <span className="truncate">{text}</span>
                                {!canEditCell && isLong && <Maximize2 className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />}
                              </button>
                              {canEditCell && (isLong || isJsonColumn(column)) && (
                                <button
                                  type="button"
                                  aria-label={`查看 ${column.name} 完整内容`}
                                  title="查看或编辑完整内容"
                                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  onClick={() => setCellDetail({ column, value: effectiveValue, row })}
                                >
                                  <Maximize2 className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className={cn("sticky right-0 border-b border-border px-1.5 py-1 text-center group-hover:bg-primary-soft", isSelected ? "bg-primary-soft" : "bg-panel")}>
                      <button
                        type="button"
                        className="rounded p-1 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-30"
                        onClick={() => setEditing({ mode: "update", row })}
                        disabled={!canModifyRow}
                        title={canModifyRow ? "编辑记录" : "需有完整且非 NULL 的主键才可编辑"}
                        aria-label={`编辑第 ${(page - 1) * pageSize + rowIndex + 1} 行`}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {virtualRows.virtualized && virtualRows.bottomHeight > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={visibleColumns.length + 3} className="border-0 p-0" style={{ height: virtualRows.bottomHeight }} />
                </tr>
              )}
              {dataQuery.isError && (
                <tr>
                  <td colSpan={visibleColumns.length + 3} className="px-4 py-10 text-center">
                    <div role="alert">
                      <ShieldAlert className="mx-auto mb-2 size-5 text-danger" />
                      <p className="font-semibold">无法读取记录</p>
                      <p className="mx-auto mt-1 max-w-lg whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{dataQuery.error.message}</p>
                    </div>
                    <Button size="sm" disabled={dataQuery.isFetching} onClick={refresh} className="mt-3">重试</Button>
                  </td>
                </tr>
              )}
              {rows.length === 0 && !dataQuery.isFetching && !dataQuery.isError && (
                <tr>
                  <td colSpan={visibleColumns.length + 3} className="px-4 py-16 text-center">
                    <span className="mx-auto mb-2.5 grid size-10 place-items-center rounded-xl border border-border bg-panel-subtle text-muted-foreground"><Rows3 className="size-[18px]" /></span>
                    <p className="font-medium">{filterCount ? "没有符合筛选条件的记录" : "该表暂无数据"}</p>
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

        <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {dataQuery.isError ? <span>读取失败</span> : !currentPageReady ? <span>正在读取记录…</span> : (
              <span className="tabular-nums">{total === undefined ? `${rows.length} 行` : `共 ${formatNumber(total)} 行`}</span>
            )}
            {total !== undefined && total > 0 && (
              <span className="tabular-nums">
                · {formatNumber((page - 1) * pageSize + 1)}–{formatNumber(Math.min(page * pageSize, total))}
              </span>
            )}
            {data && <span className="hidden items-center gap-1 @min-[580px]:inline-flex"><Clock3 className="size-3" />{formatDuration(data.duration_ms)}</span>}
            {selected.size > 0 && (
              <button className="whitespace-nowrap text-primary hover:underline" onClick={() => setSelected(new Set())}>
                清除已选 {selected.size} 行
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1.5 whitespace-nowrap">
            <button
              type="button"
              className="grid size-7 place-items-center rounded-md border border-border bg-panel transition-colors hover:bg-muted disabled:opacity-40"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1 || dataQuery.isFetching}
              title="上一页"
              aria-label="上一页"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-10 px-1 text-center font-medium tabular-nums text-foreground">{page} <span className="font-normal text-muted-foreground">/ {currentPageReady ? pageCount : "—"}</span></span>
            <button
              type="button"
              className="grid size-7 place-items-center rounded-md border border-border bg-panel transition-colors hover:bg-muted disabled:opacity-40"
              onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
              disabled={!currentPageReady || page >= pageCount || dataQuery.isFetching}
              title="下一页"
              aria-label="下一页"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <span className="mx-1 h-4 w-px bg-border" />
            <Select
              value={pageSize}
              onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); setSelected(new Set()); }}
              className="h-7 w-[76px] rounded-md px-1.5 text-xs"
              aria-label="每页条数"
            >
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size} / 页</option>)}
            </Select>
            <span className="ml-1 hidden @min-[510px]:inline">跳至</span>
            <input
              value={jumpPage}
              disabled={!currentPageReady}
              onChange={(event) => setJumpPage(event.target.value.replace(/\D/g, ""))}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                const target = Number(jumpPage);
                if (target >= 1) setPage(Math.min(pageCount, target));
                setJumpPage("");
              }}
              className="h-7 w-10 rounded-md border border-border bg-panel px-1 text-center text-xs outline-none focus:border-primary/60 focus:ring-2 focus:ring-primary/10"
              aria-label="跳转页码"
              title="输入页码，按 Enter 跳转"
            />
          </div>
        </div>
      </div>

      <RowEditorDialog
        key={editing ? `${editing.mode}-${editing.row ? rowIdentity(editing.row, keyColumns) : "new"}` : "row-editor-closed"}
        open={editing !== null}
        target={editing}
        columns={columns}
        onClose={() => setEditing(null)}
        onSubmit={handleMutation}
      />

      <CellDetailDialog
        key={cellDetail ? `${rowIdentity(cellDetail.row, keyColumns)}-${cellDetail.column.name}` : "cell-detail-closed"}
        column={cellDetail?.column ?? null}
        value={cellDetail?.value}
        editable={cellDetailEditable}
        readOnlyNote={cellDetailReadOnlyNote}
        onClose={() => setCellDetail(null)}
        onSave={cellDetailEditable && cellDetail ? async (nextValue) => {
          applyPendingValue(cellDetail.row, cellDetail.column, nextValue);
        } : undefined}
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

function QuickQueryField({
  label,
  value,
  onChange,
  onApply,
  onClear,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onApply: () => void;
  onClear?: () => void;
  placeholder: string;
  className?: string;
}) {
  return (
    <form
      onSubmit={(event) => { event.preventDefault(); onApply(); }}
      className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-panel px-2.5 focus-within:border-primary/55", className)}
    >
      <span className="shrink-0 font-mono text-caption font-medium text-primary">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-8 min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground/80 focus-visible:outline-none"
        aria-label={label}
      />
      {value && onClear && (
        <button type="button" onClick={onClear} className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" title={`清除 ${label}`} aria-label={`清除 ${label}`}>
          <X className="size-3.5" />
        </button>
      )}
      <button type="submit" className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-primary-soft hover:text-primary" title={`应用 ${label}`} aria-label={`应用 ${label}`}>
        <CornerDownLeft className="size-3.5" />
      </button>
    </form>
  );
}

