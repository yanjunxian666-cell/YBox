import {
  AlertTriangle,
  Check,
  Clock3,
  Code2,
  Copy,
  Download,
  Eraser,
  History,
  ListTree,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelBottom,
  Play,
  RefreshCw,
  Square,
  Table2,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as monaco from "monaco-editor";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type {
  SqlHistoryEntry,
  SqlRequest,
  SqlResult,
  TableMetadata,
} from "../../types/domain";
import { useResolvedTheme } from "../../hooks/useTheme";
import { cn, downloadFile, formatDuration, sqlToCsv } from "../../lib/utils";
import { SqlResultTable } from "../common/SqlResultTable";
import { DatabaseSelector } from "./DatabaseSelector";
import { SqlCodeEditor } from "./SqlCodeEditor";
import { SqlConfirmDialog, type SqlExecutionConfirmation } from "./SqlConfirmDialog";
import { SqlHistoryDrawer } from "./SqlHistoryDrawer";
import { formatSql, isUnsafeSql, requiresManualSqlConfirmation, splitSqlStatements, stripLeadingComments } from "./sql-utils";

export interface SqlWorkspaceProps {
  connectionId: string;
  database: string;
  schema?: string;
  tables?: TableMetadata[];
  initialSql?: string;
  queryTimeout?: number;
  connectionName?: string;
  connectionType?: "mysql" | "postgres" | "sqlite";
  active?: boolean;
  workspaceTabId?: string;
  onDatabaseChange?: (database: string) => void | Promise<void>;
}

interface ExecutionState {
  status: "idle" | "running" | "cancelling";
  queryId?: string;
  database: string;
}

interface CompletedStatement {
  id: string;
  sql: string;
  result: SqlResult;
}

const EDITOR_STORAGE_PREFIX = "ybox.sql-draft.";
const MIN_EDITOR_RATIO = 0.2;
const MAX_EDITOR_RATIO = 0.8;

function clampEditorRatio(ratio: number) {
  return Math.max(MIN_EDITOR_RATIO, Math.min(MAX_EDITOR_RATIO, ratio));
}

function readDraft(keys: string[], initialSql?: string): string {
  try {
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null) return value;
    }
    return initialSql ?? "";
  } catch {
    return initialSql ?? "";
  }
}

function legacyDraftKeys(connectionId: string, database: string, schema: string | undefined, workspaceTabId?: string): string[] {
  const prefix = `${EDITOR_STORAGE_PREFIX}${connectionId}.${database}.`;
  const keys: string[] = [];
  const schemaName = schema ?? "default";
  if (workspaceTabId) {
    keys.push(`${prefix}${schemaName}.tab.${workspaceTabId}`);
    try {
      const suffix = `.tab.${workspaceTabId}`;
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key && key.startsWith(prefix) && key.endsWith(suffix)) {
          const middle = key.slice(prefix.length, key.length - suffix.length);
          if (middle && !middle.includes(".tab.")) keys.push(key);
        }
      }
    } catch {
      // localStorage 不可用时忽略旧草稿迁移。
    }
  }
  keys.push(`${prefix}${schemaName}`);
  return keys;
}

function selectedSql(editor: monaco.editor.IStandaloneCodeEditor | null): string {
  const selection = editor?.getSelection();
  if (selection && !selection.isEmpty()) {
    return editor?.getModel()?.getValueInRange(selection)?.trim() ?? "";
  }
  return editor?.getValue().trim() ?? "";
}

function isReadOnlySql(sql: string): boolean {
  const statement = stripLeadingComments(sql);
  return /^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH|VALUES)\b/i.test(statement);
}

function explainSql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  return /^EXPLAIN\b/i.test(trimmed) ? trimmed : `EXPLAIN ${trimmed}`;
}

function isTransactionStatement(statement: string): boolean {
  const stripped = statement
    .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/)|(?:#[^\n]*(?:\n|$)))+\s*/, "")
    .trimStart();
  return /^(?:BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT)\b/i.test(stripped);
}

export function SqlWorkspace({
  connectionId,
  database,
  schema,
  tables = [],
  initialSql,
  queryTimeout = 30,
  connectionName,
  connectionType,
  active = true,
  workspaceTabId,
  onDatabaseChange,
}: SqlWorkspaceProps) {
  const queryClient = useQueryClient();
  const editorTheme = useResolvedTheme();
  const confirmSqlInsert = useWorkspace((state) => state.confirmSqlInsert);
  const confirmSqlUpdate = useWorkspace((state) => state.confirmSqlUpdate);
  const confirmSqlDelete = useWorkspace((state) => state.confirmSqlDelete);
  const formatKeywordCase = useWorkspace((state) => state.formatKeywordCase);
  const formatIndentSize = useWorkspace((state) => state.formatIndentSize);
  const editorId = useId();
  // 草稿按连接、数据库和标签隔离，不包含 schema：切换 schema 时保留当前 SQL 与结果。
  const storageKey = workspaceTabId
    ? `${EDITOR_STORAGE_PREFIX}${connectionId}.${database}.tab.${workspaceTabId}`
    : `${EDITOR_STORAGE_PREFIX}${connectionId}.${database}`;
  const [targetDatabase, setTargetDatabase] = useState(database);
  const [sql, setSql] = useState(() =>
    readDraft([storageKey, ...legacyDraftKeys(connectionId, database, schema, workspaceTabId)], initialSql),
  );
  const [completed, setCompleted] = useState<CompletedStatement[]>([]);
  const [selectedStatement, setSelectedStatement] = useState<number | null>(null);
  const [resultView, setResultView] = useState<"data" | "messages">("data");
  const [resultsExpanded, setResultsExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [execution, setExecution] = useState<ExecutionState>({ status: "idle", database });
  const [pending, setPending] = useState<SqlExecutionConfirmation | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [editorRatio, setEditorRatio] = useState(0.42);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [switchingDatabase, setSwitchingDatabase] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const runToken = useRef(0);
  const activeQueryId = useRef<string | null>(null);
  const activeDatabaseRef = useRef(database);
  const lastInitialSql = useRef<string | undefined>(undefined);
  const pendingDraft = useRef<{ key: string; sql: string } | null>(null);
  const draftTimer = useRef<number | null>(null);
  const flushDraft = useCallback(() => {
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    draftTimer.current = null;
    const draft = pendingDraft.current;
    pendingDraft.current = null;
    if (draft) {
      try {
        localStorage.setItem(draft.key, draft.sql);
      } catch {}
    }
  }, []);
  const updateSqlDraft = useCallback((nextSql: string) => {
    pendingDraft.current = { key: storageKey, sql: nextSql };
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(flushDraft, 300);
    setSql(nextSql);
  }, [flushDraft, storageKey]);
  const latestDataIndex = completed.reduce((latest, entry, index) => entry.result.columns.length ? index : latest, -1);
  const resultIndex = selectedStatement ?? (latestDataIndex >= 0 ? latestDataIndex : completed.length - 1);
  const currentStatement = completed[resultIndex];
  const result = currentStatement?.result;
  const resetResults = useCallback(() => {
    setCompleted([]);
    setSelectedStatement(null);
    setResultView("data");
    setError(null);
  }, []);

  const modelQuery = useQuery({
    queryKey: ["sql-model", connectionId, targetDatabase, schema],
    queryFn: () => api.getErModel(connectionId, targetDatabase, schema),
    enabled: Boolean(connectionId && targetDatabase && !switchingDatabase && tables.length === 0),
    staleTime: 60_000,
  });
  const availableTables = tables.length > 0 ? tables : modelQuery.data?.tables ?? [];

  const databasesQuery = useQuery({
    queryKey: ["databases", connectionId],
    queryFn: () => api.listDatabases(connectionId),
    enabled: Boolean(connectionId),
    staleTime: 15_000,
  });
  const schemasQuery = useQuery({
    queryKey: ["schemas", connectionId, targetDatabase],
    queryFn: () => api.listSchemas(connectionId, targetDatabase),
    enabled: Boolean(connectionId && targetDatabase && !switchingDatabase),
    staleTime: 30_000,
  });
  const historyQuery = useQuery({
    queryKey: ["sql-history", connectionId, historyRefresh],
    queryFn: () => api.listSqlHistory(100),
    enabled: showHistory,
    refetchOnWindowFocus: false,
  });

  const history = useMemo(() => {
    const entries = historyQuery.data ?? [];
    return entries;
  }, [historyQuery.data]);

  useEffect(() => {
    setTargetDatabase(database);
    activeDatabaseRef.current = database;
    setExecution({ status: "idle", database });
    resetResults();
    setResultsExpanded(false);
    setPending(null);
    setShowClearConfirm(false);
    setSwitchingDatabase(false);
    return () => {
      runToken.current += 1;
      const queryId = activeQueryId.current;
      activeQueryId.current = null;
      if (queryId) void api.cancelQuery(queryId).catch(() => undefined);
    };
  }, [connectionId, database, resetResults]);

  useEffect(() => {
    setSql(readDraft([storageKey, ...legacyDraftKeys(connectionId, database, schema, workspaceTabId)], initialSql));
    resetResults();
    // 仅在连接、数据库或标签变化时重新加载草稿；schema 变化保留当前 SQL 与结果。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetResults, storageKey]);

  useEffect(() => {
    if (initialSql && initialSql !== lastInitialSql.current) {
      lastInitialSql.current = initialSql;
      updateSqlDraft(initialSql);
      resetResults();
    }
  }, [initialSql, resetResults, updateSqlDraft]);

  useEffect(() => flushDraft, [flushDraft, storageKey]);

  useEffect(() => {
    if (!active) return;
    const disposable = monaco.languages.registerCompletionItemProvider("sql", {
      provideCompletionItems(model, position) {
        if (model !== editorRef.current?.getModel()) return;
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const beforeCursor = model.getValueInRange({
          startLineNumber: position.lineNumber,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });
        const afterFrom = /\b(?:FROM|JOIN|INTO|UPDATE)\s+[\w`".]*$/i.test(beforeCursor);
        const dotMatch = /([\w]+)\.\w*$/.exec(beforeCursor);
        const tableName = dotMatch?.[1];
        const keywords = [
          "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
          "CREATE", "TABLE", "ALTER", "DROP", "INDEX", "VIEW", "JOIN", "LEFT JOIN", "INNER JOIN",
          "RIGHT JOIN", "FULL JOIN", "ON", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET",
          "AS", "AND", "OR", "NOT", "NULL", "IS NULL", "IS NOT NULL", "IN", "LIKE", "BETWEEN",
          "COUNT", "SUM", "AVG", "MIN", "MAX", "DISTINCT", "UNION ALL", "RETURNING", "WITH",
          "EXPLAIN",
        ];
        const suggestions: monaco.languages.CompletionItem[] = keywords.map((keyword) => ({
          label: keyword,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: keyword,
          range,
        }));

        if (!afterFrom && !tableName) {
          for (const table of availableTables) {
            suggestions.push({
              label: table.name,
              kind: monaco.languages.CompletionItemKind.Struct,
              detail: `${table.columns.length} 字段`,
              insertText: table.name.includes(" ") ? `"${table.name}"` : table.name,
              range,
            });
          }
        }
        if (tableName) {
          const table = availableTables.find((candidate) => candidate.name === tableName);
          if (table) {
            suggestions.length = 0;
            for (const column of table.columns) {
              suggestions.push({
                label: column.name,
                kind: column.primary_key ? monaco.languages.CompletionItemKind.Keyword : monaco.languages.CompletionItemKind.Field,
                detail: `${column.data_type}${column.nullable ? " · NULL" : ""}`,
                insertText: column.name.includes(" ") ? `"${column.name}"` : column.name,
                range,
              });
            }
          }
        }
        return { suggestions };
      },
    });
    return () => disposable.dispose();
  }, [active, availableTables]);

  const refreshSchema = useCallback(() => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["databases", connectionId] }),
      queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] }),
      queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId] }),
      queryClient.invalidateQueries({ queryKey: ["tables", connectionId] }),
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", connectionId] }),
    ]);
    toast.success("数据库结构已刷新");
  }, [connectionId, queryClient]);

  const execute = useCallback(
    async (statements: string[], mode: "execute" | "plan", confirmed = false) => {
      if (!active || execution.status !== "idle" || activeQueryId.current || switchingDatabase) return;
      if (!targetDatabase) {
        toast.error("请先选择数据库");
        return;
      }
      const token = ++runToken.current;
      const queryId = crypto.randomUUID();
      activeQueryId.current = queryId;
      setExecution({ status: "running", queryId, database: targetDatabase });
      resetResults();
      let totalDuration = 0;
      let statementNumber = 0;

      try {
        for (const [index, statement] of statements.entries()) {
          statementNumber = index + 1;
          const request: SqlRequest = {
            connection_id: connectionId,
            database: targetDatabase,
            schema,
            sql: statement,
            max_rows: 1000,
            timeout_secs: queryTimeout,
            confirm_unsafe: confirmed && mode === "execute",
            query_id: queryId,
          };
          const queryResult = await api.executeSql(request);
          if (token !== runToken.current) return;
          totalDuration += queryResult.duration_ms;
          setCompleted((previous) => [
            ...previous,
            { id: `${queryId}-${index}`, sql: statement, result: queryResult },
          ]);
        }
        if (token !== runToken.current) return;
        setHistoryRefresh((value) => value + 1);
        void queryClient.invalidateQueries({ queryKey: ["sql-history"] });
        void queryClient.invalidateQueries({ queryKey: ["sqlHistory"] });
        toast.success(`${mode === "plan" ? "执行计划" : "SQL"} 执行完成 · ${formatDuration(totalDuration)}`);
      } catch (queryError) {
        if (token !== runToken.current) return;
        const message = queryError instanceof Error ? queryError.message : String(queryError);
        setError(statements.length > 1 ? `第 ${statementNumber} 条语句执行失败\n${message}` : message);
        toast.error("SQL 执行失败", { description: message });
        setHistoryRefresh((value) => value + 1);
        void queryClient.invalidateQueries({ queryKey: ["sql-history"] });
        void queryClient.invalidateQueries({ queryKey: ["sqlHistory"] });
      } finally {
        if (token === runToken.current) {
          activeQueryId.current = null;
          setExecution({ status: "idle", database: activeDatabaseRef.current });
        }
      }
    },
    [active, connectionId, execution.status, queryClient, queryTimeout, resetResults, schema, switchingDatabase, targetDatabase],
  );

  const requestExecution = useCallback(
    (mode: "execute" | "plan") => {
      if (!active || execution.status !== "idle" || pending || switchingDatabase) return;
      const sourceSql = selectedSql(editorRef.current) || sql.trim();
      if (!sourceSql) {
        toast.error("请输入要执行的 SQL");
        return;
      }
      if (mode === "plan" && !isReadOnlySql(sourceSql)) {
        toast.error("执行计划仅支持 SELECT、SHOW、EXPLAIN 等只读语句");
        return;
      }
      const statements = splitSqlStatements(sourceSql, connectionType);
      if (!statements.length) {
        toast.error("没有可执行的 SQL 语句");
        return;
      }
      if (mode === "plan" && statements.length !== 1) {
        toast.error("执行计划每次只支持一条只读语句");
        return;
      }
      // 显式事务必须与同批语句在同一个连接上执行，避免 BEGIN/UPDATE/COMMIT 被拆到不同连接。
      const batchStatements = statements.some(isTransactionStatement)
        ? [sourceSql.trim().replace(/;+\s*$/, "")]
        : statements;
      const planStatements = mode === "plan" ? [explainSql(sourceSql)] : batchStatements;
      const needsConfirmation = mode === "plan"
        ? isUnsafeSql(sourceSql, connectionType)
        : requiresManualSqlConfirmation(sourceSql, connectionType, {
            insert: confirmSqlInsert,
            update: confirmSqlUpdate,
            delete: confirmSqlDelete,
          });
      if (needsConfirmation) {
        setPending({ sql: mode === "plan" ? explainSql(sourceSql) : sourceSql, statements: planStatements, mode });
        return;
      }
      void execute(planStatements, mode);
    },
    [active, confirmSqlDelete, confirmSqlInsert, confirmSqlUpdate, connectionType, execute, execution.status, pending, sql, switchingDatabase],
  );

  const stopExecution = useCallback(async () => {
    const queryId = activeQueryId.current;
    if (!queryId || execution.status === "idle") return;
    setExecution((current) => ({ ...current, status: "cancelling" }));
    const token = ++runToken.current;
    try {
      await api.cancelQuery(queryId);
      if (token === runToken.current) {
        toast.info("已发送取消请求，服务端语句可能仍在运行", {
          description: "客户端已经停止等待，运行中的语句由数据库服务端处理。",
        });
      }
    } catch (cancelError) {
      if (token === runToken.current) {
        toast.error("取消失败", {
          description: cancelError instanceof Error ? cancelError.message : String(cancelError),
        });
      }
    } finally {
      if (token === runToken.current) {
        activeQueryId.current = null;
        setExecution({ status: "idle", database: activeDatabaseRef.current });
      }
    }
  }, [execution.status]);

  const formatSelection = useCallback(() => {
    const editor = editorRef.current;
    const selection = editor?.getSelection();
    const formatOptions = { keywordCase: formatKeywordCase, indentSize: formatIndentSize };
    if (selection && !selection.isEmpty()) {
      const selected = editor?.getModel()?.getValueInRange(selection) ?? "";
      editor?.executeEdits("format-sql", [
        { range: selection, text: formatSql(selected, formatOptions), forceMoveMarkers: true },
      ]);
      return;
    }
    updateSqlDraft(formatSql(sql, formatOptions));
  }, [formatIndentSize, formatKeywordCase, sql, updateSqlDraft]);

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Node) || !workspaceRef.current?.contains(event.target)) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      if (event.key === "F5") {
        event.preventDefault();
        requestExecution("execute");
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        requestExecution("execute");
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        formatSelection();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, formatSelection, requestExecution]);

  const changeDatabase = useCallback(
    async (nextDatabase: string) => {
      if (nextDatabase === targetDatabase) return;
      if (execution.status !== "idle") {
        toast.error("查询执行中，请先停止或等待完成");
        return;
      }
      const previousDatabase = targetDatabase;
      setSwitchingDatabase(true);
      setTargetDatabase(nextDatabase);
      activeDatabaseRef.current = nextDatabase;
      resetResults();
      try {
        await onDatabaseChange?.(nextDatabase);
      } catch {
        setTargetDatabase(previousDatabase);
        activeDatabaseRef.current = previousDatabase;
      } finally {
        setSwitchingDatabase(false);
      }
    },
    [execution.status, onDatabaseChange, resetResults, targetDatabase],
  );

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const handleMove = (moveEvent: PointerEvent) => {
      const bounds = container.getBoundingClientRect();
      setEditorRatio(clampEditorRatio((moveEvent.clientY - bounds.top) / bounds.height));
    };
    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "row-resize";
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const resizeWithKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowUp": setEditorRatio((ratio) => clampEditorRatio(ratio - 0.05)); break;
      case "ArrowDown": setEditorRatio((ratio) => clampEditorRatio(ratio + 0.05)); break;
      case "Home": setEditorRatio(MIN_EDITOR_RATIO); break;
      case "End": setEditorRatio(MAX_EDITOR_RATIO); break;
      default: return;
    }
    event.preventDefault();
  };

  const exportResult = (format: "csv" | "json") => {
    if (!result) return;
    const statementSuffix = completed.length > 1 ? `-${resultIndex + 1}` : "";
    const filename = `${execution.database || targetDatabase}-result${statementSuffix}-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (format === "csv") {
      downloadFile(filename, `\uFEFF${sqlToCsv(result.columns, result.rows)}`, "text/csv;charset=utf-8");
    } else {
      downloadFile(filename, JSON.stringify(result.rows, null, 2), "application/json");
    }
    toast.success(`已导出 ${result.rows.length.toLocaleString()} 行`);
  };

  const restoreHistory = (entry: SqlHistoryEntry) => {
    updateSqlDraft(entry.sql);
    setShowHistory(false);
    window.setTimeout(() => editorRef.current?.focus(), 50);
    toast.success("查询已恢复到编辑器");
  };

  const toggleFavorite = async (entry: SqlHistoryEntry) => {
    try {
      await api.toggleSqlFavorite(entry.id, !entry.favorite);
      setHistoryRefresh((value) => value + 1);
      void queryClient.invalidateQueries({ queryKey: ["sql-history"] });
    } catch (historyError) {
      toast.error(historyError instanceof Error ? historyError.message : String(historyError));
    }
  };

  const deleteHistory = async (entry: SqlHistoryEntry) => {
    try {
      await api.deleteSqlHistory(entry.id);
      setHistoryRefresh((value) => value + 1);
      void queryClient.invalidateQueries({ queryKey: ["sql-history"] });
      void queryClient.invalidateQueries({ queryKey: ["sqlHistory"] });
    } catch (historyError) {
      toast.error(historyError instanceof Error ? historyError.message : String(historyError));
    }
  };

  const clearWorkspace = () => {
    runToken.current += 1;
    updateSqlDraft("");
    resetResults();
    setResultsExpanded(false);
    setExecution({ status: "idle", database: targetDatabase });
    setShowClearConfirm(false);
    editorRef.current?.focus();
  };

  const refreshDatabases = async () => {
    await databasesQuery.refetch();
    refreshSchema();
  };

  const busy = execution.status !== "idle";

  return (
    <div ref={workspaceRef} className="@container flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5 @min-[860px]:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
            <Code2 className="size-4" />
          </span>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold leading-tight tracking-tight">SQL 查询</h1>
            {connectionName && <p className="mt-0.5 truncate text-caption text-muted-foreground" title={connectionName}>{connectionName}</p>}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {schemasQuery.data && schemasQuery.data.length > 1 && schema && (
            <span className="hidden max-w-28 truncate rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground @min-[700px]:inline" title={`架构：${schema}`}>
              {schema}
            </span>
          )}
          <DatabaseSelector
            connectionId={connectionId}
            value={targetDatabase}
            onChange={changeDatabase}
            disabled={busy || switchingDatabase}
          />
        </div>
      </header>

      <div className="mx-3 flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 rounded-lg border border-border bg-panel p-1 @min-[860px]:mx-4">
        <button
          type="button"
          onClick={() => requestExecution("execute")}
          disabled={busy || switchingDatabase || !targetDatabase}
          className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-45"
          title="执行 SQL（F5 / Ctrl+Enter）"
        >
          {execution.status === "running" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5 fill-current" />}
          执行查询
          <span className="hidden rounded bg-primary-foreground/15 px-1.5 py-0.5 font-mono text-micro leading-none @min-[650px]:inline">F5</span>
        </button>
        <button
          type="button"
          onClick={() => void stopExecution()}
          disabled={execution.status !== "running" || switchingDatabase}
          className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-45"
          title="停止等待查询；服务端语句可能仍在运行"
        >
          <Square className="h-3.5 w-3.5" />停止
        </button>
        <span className="mx-0.5 h-4 w-px bg-border" />
        <ToolbarButton
          icon={ListTree}
          label="执行计划"
          onClick={() => requestExecution("plan")}
          disabled={busy || switchingDatabase || !targetDatabase}
          title="为当前只读语句生成 EXPLAIN 执行计划"
        />
        <ToolbarButton icon={WandSparkles} label="格式化" onClick={formatSelection} disabled={busy || switchingDatabase} />
        <ToolbarButton icon={RefreshCw} label="刷新" onClick={() => void refreshDatabases()} disabled={busy || switchingDatabase} />
        <ToolbarButton icon={Eraser} label="清空" onClick={() => setShowClearConfirm(true)} disabled={busy || switchingDatabase || (!sql && !result && !error)} />
        <div className="ml-auto">
          <ToolbarButton
            icon={History}
            label="查询记录"
            onClick={() => setShowHistory((current) => !current)}
            active={showHistory}
          />
        </div>
      </div>

      <div ref={splitRef} className="relative mx-3 mb-3 mt-2 flex min-h-0 flex-1 flex-col @min-[860px]:mx-4">
        <section id={editorId} hidden={resultsExpanded} className={cn("min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-panel", !resultsExpanded && "flex")} style={{ height: `clamp(min(110px, 42%), ${editorRatio * 100}%, max(50%, calc(100% - 124px)))` }}>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-panel-subtle px-3 text-xs">
            <h2 className="flex items-center gap-2 font-semibold"><Code2 className="size-4 text-muted-foreground" />SQL 编辑器</h2>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(sql).then(
                () => toast.success("SQL 已复制"),
                () => toast.error("无法复制 SQL"),
              )}
              disabled={!sql}
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
              title="复制编辑器内容"
              aria-label="复制编辑器内容"
            >
              <Copy className="size-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <SqlCodeEditor
              key={storageKey}
              modelPath={`inmemory://ybox-sql/${encodeURIComponent(workspaceTabId ?? editorId)}/${encodeURIComponent(database)}/${encodeURIComponent(schema ?? "")}.sql`}
              value={sql}
              onChange={updateSqlDraft}
              onRun={() => requestExecution("execute")}
              onFormat={formatSelection}
              onMountEditor={(editor) => { editorRef.current = editor; }}
              placeholder="输入 SQL。选中语句后可单独执行。"
              theme={editorTheme}
            />
          </div>
        </section>
        {!resultsExpanded && <div
          onPointerDown={startResize}
          onKeyDown={resizeWithKeyboard}
          tabIndex={0}
          className="group flex h-3 shrink-0 cursor-row-resize items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-primary"
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整编辑器与结果区域高度"
          aria-controls={editorId}
          aria-valuemin={MIN_EDITOR_RATIO * 100}
          aria-valuemax={MAX_EDITOR_RATIO * 100}
          aria-valuenow={Math.round(editorRatio * 100)}
        >
          <span className="h-[3px] w-9 rounded-full bg-border-strong transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary/60" />
        </div>}

        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-panel">
          <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-panel-subtle px-2 py-1 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <h2 className="sr-only">查询结果</h2>
              <div role="group" aria-label="查询结果视图" className="flex shrink-0 items-center gap-0.5">
                <ResultViewButton active={resultView === "data"} onClick={() => setResultView("data")} icon={Table2}>结果</ResultViewButton>
                <ResultViewButton active={resultView === "messages"} onClick={() => setResultView("messages")} icon={ListTree}>消息</ResultViewButton>
              </div>
              {result && resultView === "data" && (
                <span className="min-w-0 truncate tabular-nums text-muted-foreground" title={`耗时 ${formatDuration(result.duration_ms)}`}>
                  {formatDuration(result.duration_ms)}
                  {result.affected_rows != null && ` · 影响 ${result.affected_rows.toLocaleString()} 行`}
                </span>
              )}
            </div>
            <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1">
              {completed.length > 1 && resultView === "data" && (
                <select
                  aria-label="切换语句结果"
                  value={resultIndex}
                  onChange={(event) => setSelectedStatement(Number(event.target.value))}
                  className="h-7 max-w-36 truncate rounded-md border border-border bg-panel px-2 text-xs"
                >
                  {completed.map((entry, index) => (
                    <option key={entry.id} value={index}>第 {index + 1} 条 · {entry.result.statement_type}</option>
                  ))}
                </select>
              )}
              <ExportMenu disabled={!result?.columns.length} onExport={exportResult} />
              <button
                type="button"
                aria-pressed={resultsExpanded}
                aria-label={resultsExpanded ? "恢复编辑器分栏" : "展开查询结果"}
                title={resultsExpanded ? "恢复编辑器分栏" : "展开查询结果"}
                onClick={() => setResultsExpanded((expanded) => !expanded)}
                className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {resultsExpanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="mx-3 mt-2 flex max-h-28 shrink-0 items-start gap-2 overflow-auto rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono">{error}</pre>
            </div>
          )}
          {resultView === "messages" && <SqlRunMessages completed={completed} busy={busy} error={error} />}

          {result && (
            <div hidden={resultView !== "data"} className={cn("min-h-0 flex-1 flex-col", resultView === "data" && "flex")}>
              <SqlResultTable key={currentStatement.id} result={result} />
            </div>
          )}
          {!result && !error && resultView === "data" && (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto px-4 text-center">
              <div className="py-4">
                <span className="mx-auto grid size-10 place-items-center rounded-xl border border-border bg-panel-subtle text-muted-foreground">
                  {busy ? <LoaderCircle className="size-[18px] animate-spin text-primary" /> : <PanelBottom className="size-[18px]" />}
                </span>
                <p className="mt-2.5 text-sm font-medium">{busy ? "正在执行查询…" : "尚无查询结果"}</p>
                {!busy && (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">输入 SQL 后点击「执行查询」，或按 Ctrl + Enter。</p>
                )}
              </div>
            </div>
          )}
        </section>

        {showHistory && (
          <>
            <button
              type="button"
              className="absolute inset-0 z-20 bg-black/10"
              onClick={() => setShowHistory(false)}
              aria-label="关闭查询记录"
            />
            <SqlHistoryDrawer
              entries={history}
              loading={historyQuery.isLoading}
              fetching={historyQuery.isFetching}
              error={historyQuery.error}
              onClose={() => setShowHistory(false)}
              onRefresh={() => setHistoryRefresh((value) => value + 1)}
              onRestore={restoreHistory}
              onToggleFavorite={(entry) => void toggleFavorite(entry)}
              onDelete={(entry) => void deleteHistory(entry)}
            />
          </>
        )}
      </div>

      {showClearConfirm && (
        <div className="dialog-overlay fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
          <div role="alertdialog" aria-modal="true" className="w-full max-w-md rounded-2xl border border-border/80 bg-panel p-6 shadow-[0_24px_70px_-20px_rgba(15,23,42,0.38)]">
            <h2 className="text-sm font-semibold">清空当前工作区？</h2>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">将清除编辑器内容、执行结果和错误信息。此操作不会影响数据库，也不会删除查询历史。</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setShowClearConfirm(false)} className="h-8 rounded-lg border border-border bg-panel px-3 text-xs shadow-xs hover:border-border-strong hover:bg-muted/60">取消</button>
              <button type="button" onClick={clearWorkspace} className="h-8 rounded-lg bg-danger px-3 text-xs font-medium text-white shadow-sm hover:opacity-90">清空</button>
            </div>
          </div>
        </div>
      )}

      <SqlConfirmDialog
        pending={pending}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const confirmation = pending;
          setPending(null);
          if (confirmation) void execute(confirmation.statements, confirmation.mode, true);
        }}
      />

    </div>
  );
}

function ResultViewButton({ active, onClick, icon: Icon, children }: {
  active: boolean;
  onClick: () => void;
  icon: typeof Table2;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs",
        active ? "bg-panel font-semibold text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <Icon className="size-3.5" />{children}
    </button>
  );
}

function SqlRunMessages({ completed, busy, error }: {
  completed: CompletedStatement[];
  busy: boolean;
  error: string | null;
}) {
  if (!completed.length) {
    return error ? null : (
      <p className="flex min-h-0 flex-1 items-center justify-center px-4 text-xs text-muted-foreground">
        {busy ? "正在等待数据库响应…" : "执行查询后可查看每条语句的消息。"}
      </p>
    );
  }
  return (
    <ol aria-label="语句执行消息" className="min-h-0 flex-1 divide-y divide-border overflow-auto text-xs">
      {completed.map(({ id, sql, result }, index) => (
        <li key={id} className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Check className="size-3.5 text-success" />第 {index + 1} 条
            </span>
            <span>{result.statement_type}</span>
            <span className="inline-flex items-center gap-1 tabular-nums"><Clock3 className="size-3" />{formatDuration(result.duration_ms)}</span>
            {result.columns.length > 0 && <span>返回 {result.rows.length.toLocaleString()} 行</span>}
            {result.affected_rows != null && <span>影响 {result.affected_rows.toLocaleString()} 行</span>}
          </div>
          <pre className="mt-1.5 truncate font-mono text-caption text-muted-foreground" title={sql}>{sql.replace(/\s+/g, " ").trim()}</pre>
          {result.messages.map((message, messageIndex) => (
            <p key={messageIndex} className="mt-1 whitespace-pre-wrap break-words text-caption text-muted-foreground">{message}</p>
          ))}
        </li>
      ))}
    </ol>
  );
}

function ExportMenu({
  disabled,
  onExport,
}: {
  disabled: boolean;
  onExport: (format: "csv" | "json") => void;
}) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-transparent px-2 text-caption text-muted-foreground transition-colors hover:border-border hover:bg-panel hover:text-foreground disabled:opacity-40"
        >
          <Download className="h-3 w-3" />导出
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={4}
          className="z-[80] min-w-32 rounded-xl border border-border/80 bg-panel p-1 shadow-[0_16px_40px_-12px_rgba(15,23,42,0.4)]"
        >
          <Dropdown.Item
            onSelect={() => onExport("csv")}
            className="rounded-lg px-2.5 py-1.5 text-xs outline-none hover:bg-muted"
          >
            导出 CSV
          </Dropdown.Item>
          <Dropdown.Item
            onSelect={() => onExport("json")}
            className="rounded-lg px-2.5 py-1.5 text-xs outline-none hover:bg-muted"
          >
            导出 JSON
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function ToolbarButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  active,
  title,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-pressed={active}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-45",
        active && "bg-primary-soft text-primary",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}
