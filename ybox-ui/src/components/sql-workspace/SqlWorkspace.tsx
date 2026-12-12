import {
  AlertTriangle,
  Check,
  Clock3,
  Copy,
  Download,
  Eraser,
  History,
  ListTree,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Square,
  WandSparkles,
} from "lucide-react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as monaco from "monaco-editor";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import type {
  SqlHistoryEntry,
  SqlRequest,
  SqlResult,
  TableMetadata,
} from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { cn, downloadFile, formatDuration, sqlToCsv } from "../../lib/utils";
import { SqlResultTable } from "../common/SqlResultTable";
import { DatabaseSelector } from "./DatabaseSelector";
import { SqlCodeEditor } from "./SqlCodeEditor";
import { SqlConfirmDialog, type SqlExecutionConfirmation } from "./SqlConfirmDialog";
import { SqlHistoryDrawer } from "./SqlHistoryDrawer";
import { formatSql, isUnsafeSql, splitSqlStatements } from "./sql-utils";

export interface SqlWorkspaceProps {
  connectionId: string;
  database: string;
  schema?: string;
  tables?: TableMetadata[];
  initialSql?: string;
  queryTimeout?: number;
  connectionName?: string;
  connectionType?: "mysql" | "postgres" | "sqlite";
  onDatabaseChange?: (database: string) => void | Promise<void>;
  onNewQuery?: () => void;
}

interface ExecutionState {
  status: "idle" | "running" | "cancelling";
  queryId?: string;
  database: string;
}

const EDITOR_STORAGE_PREFIX = "ybox.sql-draft.";

function readDraft(storageKey: string, initialSql?: string): string {
  try {
    return localStorage.getItem(storageKey) ?? initialSql ?? "";
  } catch {
    return initialSql ?? "";
  }
}

function selectedSql(editor: monaco.editor.IStandaloneCodeEditor | null): string {
  const selection = editor?.getSelection();
  if (selection && !selection.isEmpty()) {
    return editor?.getModel()?.getValueInRange(selection)?.trim() ?? "";
  }
  return editor?.getValue().trim() ?? "";
}

function isReadOnlySql(sql: string): boolean {
  const statement = sql
    .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))+\s*/i, "")
    .trimStart();
  return /^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH|VALUES)\b/i.test(statement);
}

function explainSql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  return /^EXPLAIN\b/i.test(trimmed) ? trimmed : `EXPLAIN ${trimmed}`;
}

export function SqlWorkspace({
  connectionId,
  database,
  schema,
  tables = [],
  initialSql,
  queryTimeout = 30,
  onDatabaseChange,
  onNewQuery,
}: SqlWorkspaceProps) {
  const queryClient = useQueryClient();
  const theme = useWorkspace((state) => state.theme);
  const storageKey = `${EDITOR_STORAGE_PREFIX}${connectionId}.${database}.${schema ?? "default"}`;
  const [targetDatabase, setTargetDatabase] = useState(database);
  const [sql, setSql] = useState(() => readDraft(storageKey, initialSql));
  const [result, setResult] = useState<SqlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [executedSql, setExecutedSql] = useState("");
  const [execution, setExecution] = useState<ExecutionState>({ status: "idle", database });
  const [pending, setPending] = useState<SqlExecutionConfirmation | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [editorRatio, setEditorRatio] = useState(0.55);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [switchingDatabase, setSwitchingDatabase] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const runToken = useRef(0);
  const activeQueryId = useRef<string | null>(null);
  const activeDatabaseRef = useRef(database);
  const lastInitialSql = useRef<string | undefined>(undefined);

  const modelQuery = useQuery({
    queryKey: ["sql-model", connectionId, targetDatabase, schema],
    queryFn: () => api.getErModel(connectionId, targetDatabase, schema),
    enabled: Boolean(connectionId && targetDatabase && tables.length === 0),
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
    queryFn: () => api.listSchemas(connectionId),
    enabled: Boolean(connectionId),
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
    runToken.current += 1;
    const queryId = activeQueryId.current;
    activeQueryId.current = null;
    if (queryId) void api.cancelQuery(queryId).catch(() => undefined);
    setTargetDatabase(database);
    activeDatabaseRef.current = database;
    setExecution({ status: "idle", database });
    setResult(null);
    setError(null);
    setExecutedSql("");
    setPending(null);
    setShowClearConfirm(false);
    setSwitchingDatabase(false);
  }, [connectionId, database]);

  useEffect(() => {
    setSql(readDraft(storageKey, initialSql));
    setResult(null);
    setError(null);
    setExecutedSql("");
  }, [storageKey]);

  useEffect(() => {
    if (initialSql && initialSql !== lastInitialSql.current) {
      lastInitialSql.current = initialSql;
      setSql(initialSql);
      setResult(null);
      setError(null);
      setExecutedSql("");
    }
  }, [initialSql]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        localStorage.setItem(storageKey, sql);
      } catch {}
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [sql, storageKey]);

  useEffect(() => {
    const disposable = monaco.languages.registerCompletionItemProvider("sql", {
      provideCompletionItems(model, position) {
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
  }, [availableTables]);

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
    async (sourceSql: string, statements: string[], mode: "execute" | "plan") => {
      if (execution.status !== "idle" || activeQueryId.current) return;
      if (!targetDatabase) {
        toast.error("请先选择数据库");
        return;
      }
      const token = ++runToken.current;
      const queryId = crypto.randomUUID();
      activeQueryId.current = queryId;
      setExecution({ status: "running", queryId, database: targetDatabase });
      setError(null);
      setResult(null);
      setExecutedSql(sourceSql);
      let lastResult: SqlResult | null = null;
      let latestResult: SqlResult | null = null;
      let totalDuration = 0;
      const messages: string[] = [];

      try {
        for (const [index, statement] of statements.entries()) {
          const request: SqlRequest = {
            connection_id: connectionId,
            database: activeDatabaseRef.current || targetDatabase,
            schema,
            sql: statement,
            max_rows: 1000,
            timeout_secs: queryTimeout,
            confirm_unsafe: true,
            query_id: queryId,
          };
          const queryResult = await api.executeSql(request);
          if (token !== runToken.current) return;
          totalDuration += queryResult.duration_ms;
          latestResult = queryResult;
          messages.push(...queryResult.messages);
          if (queryResult.rows.length > 0 || queryResult.columns.length > 0) {
            lastResult = { ...queryResult, duration_ms: totalDuration, messages: [...messages] };
          }
          setResult(
            lastResult
              ? { ...lastResult, duration_ms: totalDuration, messages: [...messages] }
              : latestResult,
          );
          messages.push(`语句 ${index + 1}/${statements.length} 执行成功`);
        }
        if (token !== runToken.current) return;
        setResult(
          lastResult
            ? { ...lastResult, duration_ms: totalDuration, messages }
            : latestResult
              ? { ...latestResult, duration_ms: totalDuration, messages }
              : null,
        );
        setHistoryRefresh((value) => value + 1);
        void queryClient.invalidateQueries({ queryKey: ["sql-history"] });
        void queryClient.invalidateQueries({ queryKey: ["sqlHistory"] });
        toast.success(`${mode === "plan" ? "执行计划" : "SQL"} 执行完成 · ${formatDuration(totalDuration)}`);
      } catch (queryError) {
        if (token !== runToken.current) return;
        const message = queryError instanceof Error ? queryError.message : String(queryError);
        setError(message);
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
    [connectionId, execution.status, queryTimeout, schema, targetDatabase],
  );

  const requestExecution = useCallback(
    (mode: "execute" | "plan") => {
      if (execution.status !== "idle") return;
      const sourceSql = selectedSql(editorRef.current) || sql.trim();
      if (!sourceSql) {
        toast.error("请输入要执行的 SQL");
        return;
      }
      if (mode === "plan" && !isReadOnlySql(sourceSql)) {
        toast.error("执行计划仅支持 SELECT、SHOW、EXPLAIN 等只读语句");
        return;
      }
      const statements = splitSqlStatements(sourceSql);
      if (!statements.length) {
        toast.error("没有可执行的 SQL 语句");
        return;
      }
      if (mode === "plan" && statements.length !== 1) {
        toast.error("执行计划每次只支持一条只读语句");
        return;
      }
      const planStatements = mode === "plan" ? [explainSql(sourceSql)] : statements;
      if (isUnsafeSql(sourceSql)) {
        setPending({ sql: mode === "plan" ? explainSql(sourceSql) : sourceSql, statements: planStatements, mode });
        return;
      }
      void execute(sourceSql, planStatements, mode);
    },
    [execute, execution.status, sql],
  );

  const stopExecution = useCallback(async () => {
    const queryId = activeQueryId.current;
    if (!queryId || execution.status === "idle") return;
    setExecution((current) => ({ ...current, status: "cancelling" }));
    runToken.current += 1;
    try {
      await api.cancelQuery(queryId);
      toast.info("已发送取消请求，服务端语句可能仍在运行", {
        description: "客户端会停止等待，但无法保证数据库已撤销正在执行的语句。",
      });
    } catch (cancelError) {
      toast.error("取消失败", {
        description: cancelError instanceof Error ? cancelError.message : String(cancelError),
      });
    } finally {
      activeQueryId.current = null;
      setExecution({ status: "idle", database: activeDatabaseRef.current });
    }
  }, [execution.status]);

  const formatSelection = useCallback(() => {
    const editor = editorRef.current;
    const selection = editor?.getSelection();
    if (selection && !selection.isEmpty()) {
      const selected = editor?.getModel()?.getValueInRange(selection) ?? "";
      editor?.executeEdits("format-sql", [
        { range: selection, text: formatSql(selected), forceMoveMarkers: true },
      ]);
      return;
    }
    setSql((current) => formatSql(current));
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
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
  }, [formatSelection, requestExecution]);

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
      setResult(null);
      setError(null);
      setExecutedSql("");
      try {
        await onDatabaseChange?.(nextDatabase);
      } catch {
        setTargetDatabase(previousDatabase);
        activeDatabaseRef.current = previousDatabase;
      } finally {
        setSwitchingDatabase(false);
      }
    },
    [execution.status, onDatabaseChange, targetDatabase],
  );

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const handleMove = (moveEvent: PointerEvent) => {
      const bounds = container.getBoundingClientRect();
      setEditorRatio(Math.max(0.2, Math.min(0.8, (moveEvent.clientY - bounds.top) / bounds.height)));
    };
    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "row-resize";
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  };

  const exportResult = (format: "csv" | "json") => {
    if (!result) return;
    const filename = `${execution.database || targetDatabase}-result-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (format === "csv") {
      downloadFile(filename, `\uFEFF${sqlToCsv(result.columns, result.rows)}`, "text/csv;charset=utf-8");
    } else {
      downloadFile(filename, JSON.stringify(result.rows, null, 2), "application/json");
    }
    toast.success(`已导出 ${result.rows.length.toLocaleString()} 行`);
  };

  const restoreHistory = (entry: SqlHistoryEntry) => {
    setSql(entry.sql);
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
    setSql("");
    setResult(null);
    setError(null);
    setExecutedSql("");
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
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 shrink-0 flex-nowrap items-center gap-0.5 overflow-x-auto border-b border-border bg-panel px-2 py-1">
        <DatabaseSelector
          connectionId={connectionId}
          value={targetDatabase}
          onChange={changeDatabase}
          disabled={busy || switchingDatabase}
        />
        {schemasQuery.data && schemasQuery.data.length > 1 && schema && (
          <span className="hidden max-w-32 truncate rounded bg-muted px-2 py-1 text-[10px] text-muted-foreground md:inline" title={`Schema: ${schema}`}>
            {schema}
          </span>
        )}
        <span className="mx-1 h-4 w-px bg-border" />
        <button
          type="button"
          onClick={() => requestExecution("execute")}
          disabled={busy || switchingDatabase || !targetDatabase}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:opacity-40"
          title="执行 SQL（F5 / Ctrl+Enter）"
        >
          {execution.status === "running" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          执行
        </button>
        <button
          type="button"
          onClick={() => void stopExecution()}
          disabled={execution.status !== "running" || switchingDatabase}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          title="停止等待查询；服务端语句可能仍在运行"
        >
          <Square className="h-3.5 w-3.5" />停止
        </button>
        <span className="mx-1 h-4 w-px bg-border" />
        <ToolbarButton icon={Plus} label="新建查询" onClick={() => onNewQuery?.()} disabled={busy || switchingDatabase || !onNewQuery} />
        <ToolbarButton
          icon={ListTree}
          label="执行计划"
          onClick={() => requestExecution("plan")}
          disabled={busy || switchingDatabase || !targetDatabase}
          title="为当前只读语句生成 EXPLAIN 执行计划"
        />
        <ToolbarButton icon={WandSparkles} label="格式化" onClick={formatSelection} disabled={busy || switchingDatabase} />
        <ToolbarButton
          icon={History}
          label="查询记录"
          onClick={() => setShowHistory((current) => !current)}
          active={showHistory}
        />
        <span className="mx-1 h-4 w-px bg-border" />
        <ToolbarButton icon={RefreshCw} label="刷新" onClick={() => void refreshDatabases()} disabled={busy || switchingDatabase} />
        <ToolbarButton icon={Eraser} label="清空" onClick={() => setShowClearConfirm(true)} disabled={busy || switchingDatabase || (!sql && !result && !error)} />
      </div>

      <div ref={splitRef} className="relative flex min-h-0 flex-1 flex-col">
        <section className="relative min-h-0 shrink-0 border-b border-border bg-panel" style={{ height: `${editorRatio * 100}%` }}>
          <div className="flex h-8 items-center gap-2 border-b border-border bg-panel-subtle px-3 text-[10px] text-muted-foreground">
            <span className="font-medium text-foreground">SQL / 自然语言</span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(sql).then(() => toast.success("SQL 已复制"))}
              disabled={!sql}
              className="rounded p-1 hover:bg-muted hover:text-foreground disabled:opacity-40"
              title="复制编辑器内容"
            >
              <Copy className="h-3 w-3" />
            </button>
          </div>
          <div className="h-[calc(100%-32px)]">
            <SqlCodeEditor
              value={sql}
              onChange={setSql}
              onRun={() => requestExecution("execute")}
              onFormat={formatSelection}
              onMountEditor={(editor) => { editorRef.current = editor; }}
              placeholder="输入 SQL 或自然语言。选中段后执行选中内容，按 F5 或 Ctrl+Enter"
              theme={theme === "dark" ? "dark" : "light"}
            />
          </div>
          <div
            onPointerDown={startResize}
            className="absolute inset-x-0 bottom-0 z-10 h-2 cursor-row-resize border-t border-border bg-panel hover:border-primary/40 hover:bg-primary-soft"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整编辑器与结果区域高度"
          />
        </section>

        <section className="flex min-h-0 flex-1 flex-col bg-background p-3">
          <div className="flex h-8 shrink-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span className="font-medium">结果</span>
              {result && (
                <>
                  <span className="text-muted-foreground">·</span>
                  <span className="inline-flex items-center gap-1 tabular-nums text-muted-foreground">
                    <Clock3 className="h-3 w-3" />{formatDuration(result.duration_ms)}
                  </span>
                  <span className="tabular-nums text-muted-foreground">{result.rows.length.toLocaleString()} 行</span>
                  {result.affected_rows != null && (
                    <span className="tabular-nums text-muted-foreground">影响 {result.affected_rows.toLocaleString()} 行</span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded bg-success-soft px-1.5 py-0.5 text-[10px] text-success">
                    <Check className="h-3 w-3" />成功
                  </span>
                </>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <ExportMenu disabled={!result} onExport={exportResult} />
            </div>
          </div>

          {error && (
            <div className="mt-2 flex shrink-0 items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono">{error}</pre>
            </div>
          )}
          {result?.messages.length ? (
            <details className="mt-2 shrink-0 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs">
              <summary className="cursor-pointer text-muted-foreground">执行消息（{result.messages.length}）</summary>
              <div className="mt-2 space-y-1 font-mono text-[11px] text-muted-foreground">
                {result.messages.map((message, index) => <div key={`${message}-${index}`}>{message}</div>)}
              </div>
            </details>
          ) : null}

          {result ? (
            <div className="mt-2 min-h-0 flex-1">
              <SqlResultTable key={`${execution.database}-${executedSql}`} result={result} />
            </div>
          ) : (
            <div className="mt-2 flex min-h-0 flex-1 items-center justify-center gap-2 text-muted-foreground">
              {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}
              <p className="text-[11px]">{busy ? "正在执行 SQL…" : "在左侧选择表或输入 SQL 后执行"}</p>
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
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4">
          <div role="alertdialog" aria-modal="true" className="w-full max-w-md rounded-xl border border-border bg-panel p-5 shadow-2xl">
            <h2 className="text-sm font-semibold">清空当前工作区？</h2>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">将清除编辑器内容、执行结果和错误信息。此操作不会影响数据库，也不会删除查询历史。</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setShowClearConfirm(false)} className="h-8 rounded-md border border-border px-3 text-xs hover:bg-muted">取消</button>
              <button type="button" onClick={clearWorkspace} className="h-8 rounded-md bg-danger px-3 text-xs font-medium text-white hover:opacity-90">清空</button>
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
          if (confirmation) void execute(confirmation.sql, confirmation.statements, confirmation.mode);
        }}
      />

    </div>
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
          className="inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <Download className="h-3 w-3" />导出
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={4}
          className="z-[80] min-w-32 rounded-lg border border-border bg-panel p-1 shadow-xl"
        >
          <Dropdown.Item
            onSelect={() => onExport("csv")}
            className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
          >
            导出 CSV
          </Dropdown.Item>
          <Dropdown.Item
            onSelect={() => onExport("json")}
            className="rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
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
  icon: typeof Plus;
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
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40",
        active && "bg-muted text-foreground",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}
