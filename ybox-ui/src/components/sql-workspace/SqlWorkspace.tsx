import {
  AlertTriangle,
  Check,
  Clock3,
  Code2,
  Copy,
  Download,
  FileJson,
  History,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  WandSparkles,
  X,
} from "lucide-react";
import * as monaco from "monaco-editor";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import type { SqlHistoryEntry, SqlRequest, SqlResult, TableMetadata } from "../../types/domain";
import { cn, downloadFile, formatDuration, sqlToCsv } from "../../lib/utils";
import { SqlResultTable } from "../common/SqlResultTable";
import { SqlCodeEditor } from "./SqlCodeEditor";
import { formatSql, isUnsafeSql, splitSqlStatements, statementLabel } from "./sql-utils";

export interface SqlWorkspaceProps {
  connectionId: string;
  database: string;
  schema?: string;
  tables?: TableMetadata[];
  initialSql?: string;
  queryTimeout?: number;
}

interface QueryTab {
  id: string;
  title: string;
  sql: string;
  result: SqlResult | null;
  error: string | null;
  executedSql: string;
}

interface PendingExecution {
  tabId: string;
  sql: string;
  statements: string[];
}

const STORAGE_PREFIX = "ybox.sql-tabs.";

function createTab(sql = ""): QueryTab {
  return {
    id: crypto.randomUUID(),
    title: "查询",
    sql,
    result: null,
    error: null,
    executedSql: "",
  };
}

function loadTabs(storageKey: string, initialSql?: string): QueryTab[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Array<{ id: string; title: string; sql: string }>;
      const restored = parsed
        .filter((tab) => typeof tab.id === "string" && typeof tab.sql === "string")
        .map((tab) => ({ ...createTab(tab.sql), id: tab.id, title: tab.title || "查询" }));
      if (restored.length > 0) return restored;
    }
  } catch {
    localStorage.removeItem(storageKey);
  }
  return [createTab(initialSql ?? "SELECT 1;")];
}

export function SqlWorkspace({
  connectionId,
  database,
  schema,
  tables = [],
  initialSql,
  queryTimeout = 30,
}: SqlWorkspaceProps) {
  const storageKey = `${STORAGE_PREFIX}${connectionId}.${database}.${schema ?? "default"}`;
  const modelQuery = useQuery({
    queryKey: ["sql-model", connectionId, database, schema],
    queryFn: () => api.getErModel(connectionId, database, schema),
    enabled: tables.length === 0,
    staleTime: 60_000,
  });
  const availableTables = tables.length > 0 ? tables : modelQuery.data?.tables ?? [];
  const [tabs, setTabs] = useState<QueryTab[]>(() => loadTabs(storageKey, initialSql));
  const [activeTabId, setActiveTabId] = useState(() => tabs[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [pendingExecution, setPendingExecution] = useState<PendingExecution | null>(null);
  const [showHistory, setShowHistory] = useState(true);
  const [historySearch, setHistorySearch] = useState("");
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const runToken = useRef(0);
  const activeStorageKey = useRef(storageKey);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];

  useEffect(() => {
    if (activeStorageKey.current === storageKey) return;
    activeStorageKey.current = storageKey;
    runToken.current += 1;
    setBusy(false);
    setPendingExecution(null);
    const restored = loadTabs(storageKey, initialSql);
    setTabs(restored);
    setActiveTabId(restored[0]?.id ?? "");
  }, [initialSql, storageKey]);

  useEffect(() => {
    const payload = tabs.map(({ id, title, sql }) => ({ id, title, sql }));
    localStorage.setItem(storageKey, JSON.stringify(payload));
  }, [storageKey, tabs]);

  useEffect(() => {
    if (!initialSql) return;
    setTabs((current) => {
      if (current.some((tab) => tab.sql === initialSql)) return current;
      const tab = { ...createTab(initialSql), title: "模板" };
      return [...current, tab];
    });
  }, [initialSql]);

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
          "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN",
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

  const historyQuery = useQuery({
    queryKey: ["sql-history", connectionId, historyRefresh],
    queryFn: () => api.listSqlHistory(100),
    enabled: showHistory,
    refetchOnWindowFocus: false,
  });

  const history = useMemo(() => {
    const entries = historyQuery.data ?? [];
    const term = historySearch.trim().toLowerCase();
    const filtered = term
      ? entries.filter((entry) => `${entry.sql} ${entry.connection_name ?? ""}`.toLowerCase().includes(term))
      : entries;
    return filtered.slice(0, 60);
  }, [historyQuery.data, historySearch]);

  const refreshHistory = useCallback(() => {
    setHistoryRefresh((value) => value + 1);
  }, []);

  const execute = useCallback(
    async (tabId: string, sourceSql: string, statements: string[]) => {
      if (busy) return;
      const token = ++runToken.current;
      setBusy(true);
      setTabs((current) =>
        current.map((tab) => (tab.id === tabId ? { ...tab, error: null, executedSql: sourceSql } : tab)),
      );
      let lastResult: SqlResult | null = null;
      let latestResult: SqlResult | null = null;
      let totalDuration = 0;
      const messages: string[] = [];

      try {
        for (const [index, statement] of statements.entries()) {
          const request: SqlRequest = {
            connection_id: connectionId,
            database,
            schema,
            sql: statement,
            max_rows: 1000,
            timeout_secs: queryTimeout,
            confirm_unsafe: true,
          };
          const result = await api.executeSql(request);
          if (token !== runToken.current) return;
          totalDuration += result.duration_ms;
          latestResult = result;
          messages.push(...result.messages);
          if (result.rows.length > 0 || result.columns.length > 0) {
            lastResult = { ...result, duration_ms: totalDuration, messages: [...messages] };
          }
          setTabs((current) =>
            current.map((tab) =>
              tab.id === tabId
                ? {
                    ...tab,
                    result: lastResult ?? latestResult,
                    error: null,
                    executedSql: sourceSql,
                  }
                : tab,
            ),
          );
          messages.push(`语句 ${index + 1}/${statements.length} 执行成功`);
        }

        setTabs((current) =>
          current.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  result: lastResult
                    ? { ...lastResult, duration_ms: totalDuration, messages }
                    : latestResult
                      ? { ...latestResult, duration_ms: totalDuration, messages }
                      : null,
                }
              : tab,
          ),
        );
        refreshHistory();
        toast.success(`SQL 执行完成 · ${formatDuration(totalDuration)}`);
      } catch (error) {
        if (token !== runToken.current) return;
        const message = error instanceof Error ? error.message : String(error);
        setTabs((current) =>
          current.map((tab) => (tab.id === tabId ? { ...tab, error: message } : tab)),
        );
        toast.error("SQL 执行失败", { description: message });
        refreshHistory();
      } finally {
        if (token === runToken.current) setBusy(false);
      }
    },
    [busy, connectionId, database, queryTimeout, refreshHistory, schema],
  );

  const requestExecution = useCallback(
    (tabId: string, sql: string) => {
      if (!sql.trim()) {
        toast.error("请输入要执行的 SQL");
        return;
      }
      const statements = splitSqlStatements(sql);
      if (statements.length === 0) {
        toast.error("没有可执行的 SQL 语句");
        return;
      }
      if (isUnsafeSql(sql)) {
        setPendingExecution({ tabId, sql, statements });
        return;
      }
      void execute(tabId, sql, statements);
    },
    [execute],
  );

  const runActiveTab = useCallback(() => {
    if (!activeTab) return;
    const editor = editorRef.current;
    const selection = editor?.getSelection();
    const selectedText = selection && !selection.isEmpty() ? editor?.getModel()?.getValueInRange(selection) : undefined;
    requestExecution(activeTab.id, selectedText?.trim() ? selectedText : activeTab.sql);
  }, [activeTab, requestExecution]);

  const formatActiveTab = useCallback(() => {
    if (!activeTab) return;
    const editor = editorRef.current;
    const selection = editor?.getSelection();
    if (selection && !selection.isEmpty()) {
      const selectedText = editor?.getModel()?.getValueInRange(selection) ?? "";
      const formatted = formatSql(selectedText);
      editor?.executeEdits("format-sql", [
        { range: selection, text: formatted, forceMoveMarkers: true },
      ]);
      return;
    }
    setTabs((current) =>
      current.map((tab) => (tab.id === activeTab.id ? { ...tab, sql: formatSql(tab.sql) } : tab)),
    );
  }, [activeTab]);

  const addTab = () => {
    const tab = createTab();
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
  };

  const closeTab = (tabId: string) => {
    if (tabs.length === 1) {
      const replacement = createTab();
      setTabs([replacement]);
      setActiveTabId(replacement.id);
      return;
    }
    const index = tabs.findIndex((tab) => tab.id === tabId);
    const remaining = tabs.filter((tab) => tab.id !== tabId);
    setTabs(remaining);
    if (activeTabId === tabId) {
      setActiveTabId(remaining[Math.max(0, index - 1)]?.id ?? remaining[0].id);
    }
  };

  const exportResult = (format: "csv" | "json") => {
    if (!activeTab?.result) return;
    const result = activeTab.result;
    const filename = `${database}-${activeTab.title}-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (format === "csv") {
      downloadFile(filename, `\uFEFF${sqlToCsv(result.columns, result.rows)}`, "text/csv;charset=utf-8");
    } else {
      downloadFile(filename, JSON.stringify(result.rows, null, 2), "application/json");
    }
    toast.success(`已导出 ${result.rows.length.toLocaleString()} 行`);
  };

  const restoreHistory = (entry: SqlHistoryEntry) => {
    const matching = tabs.find((tab) => tab.executedSql === entry.sql);
    if (matching) {
      setActiveTabId(matching.id);
      return;
    }
    const tab = createTab(entry.sql);
    tab.title = entry.sql.slice(0, 18) || "历史查询";
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
  };

  const toggleFavorite = async (entry: SqlHistoryEntry) => {
    try {
      await api.toggleSqlFavorite(entry.id, !entry.favorite);
      refreshHistory();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const removeHistory = async (entry: SqlHistoryEntry) => {
    try {
      await api.deleteSqlHistory(entry.id);
      refreshHistory();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-panel px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Code2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="shrink-0 text-sm font-semibold">SQL Studio</span>
          <span className="truncate text-xs text-muted-foreground">
            {database}{schema ? ` · ${schema}` : ""}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              showHistory && "bg-muted text-foreground",
            )}
            onClick={() => setShowHistory((value) => !value)}
            title="显示或隐藏 SQL 历史"
          >
            <History className="h-4 w-4" />
          </button>
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            onClick={formatActiveTab}
            disabled={busy}
            title="格式化 SQL"
          >
            <WandSparkles className="h-4 w-4" />
            <span className="hidden lg:inline">格式化</span>
          </button>
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={addTab}
            title="新建查询"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={runActiveTab}
            disabled={busy}
            title="执行 SQL（Ctrl/Cmd + Enter）"
          >
            {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {busy ? "执行中" : "执行"}
            <kbd className="ml-1 hidden rounded bg-black/15 px-1 py-0.5 font-sans text-[10px] xl:inline">⌘↵</kbd>
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-10 shrink-0 items-stretch overflow-x-auto border-b border-border bg-muted/30">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={cn(
                  "group flex min-w-32 max-w-56 items-center gap-2 border-r border-border px-3 text-xs transition-colors",
                  tab.id === activeTab?.id ? "bg-background text-foreground" : "text-muted-foreground hover:bg-muted/60",
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 py-1"
                  onClick={() => setActiveTabId(tab.id)}
                >
                  <FileJson className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                  <span className="truncate">{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100"
                  onClick={() => closeTab(tab.id)}
                  aria-label={`关闭 ${tab.title}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
            <button type="button" className="px-3 text-muted-foreground hover:text-foreground" onClick={addTab} aria-label="新建查询">
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <div className="h-[38%] min-h-40 shrink-0 border-b border-border bg-[#1e1e1e]">
              {activeTab && (
                <SqlCodeEditor
                  key={activeTab.id}
                  value={activeTab.sql}
                  onChange={(sql) =>
                    setTabs((current) =>
                      current.map((tab) => (tab.id === activeTab.id ? { ...tab, sql } : tab)),
                    )
                  }
                  onRun={runActiveTab}
                  onFormat={formatActiveTab}
                  onMountEditor={(editor) => {
                    editorRef.current = editor;
                  }}
                />
              )}
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
              <div className="flex h-8 shrink-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-xs">
                  <span className="font-medium">执行结果</span>
                  {activeTab?.result && (
                    <>
                      <span className="text-muted-foreground">·</span>
                      <span className="inline-flex items-center gap-1 tabular-nums text-muted-foreground">
                        <Clock3 className="h-3 w-3" />
                        {formatDuration(activeTab.result.duration_ms)}
                      </span>
                      {activeTab.result.affected_rows !== undefined && (
                        <span className="tabular-nums text-muted-foreground">
                          影响 {activeTab.result.affected_rows.toLocaleString()} 行
                        </span>
                      )}
                    </>
                  )}
                  {activeTab?.result && (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                      <Check className="h-3 w-3" /> 成功
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={!activeTab?.result}
                    onClick={() => exportResult("csv")}
                  >
                    <Download className="h-3.5 w-3.5" /> CSV
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={!activeTab?.result}
                    onClick={() => exportResult("json")}
                  >
                    <FileJson className="h-3.5 w-3.5" /> JSON
                  </button>
                </div>
              </div>

              {activeTab?.error && (
                <div className="flex shrink-0 items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono">{activeTab.error}</pre>
                </div>
              )}

              {activeTab?.result?.messages.length ? (
                <details className="shrink-0 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">执行消息（{activeTab.result.messages.length}）</summary>
                  <div className="mt-2 space-y-1 font-mono text-[11px] text-muted-foreground">
                    {activeTab.result.messages.map((message, index) => (
                      <div key={`${message}-${index}`}>{message}</div>
                    ))}
                  </div>
                </details>
              ) : null}

              {activeTab?.result ? (
                <SqlResultTable key={`${activeTab.id}-${activeTab.executedSql}`} result={activeTab.result} />
              ) : (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border text-muted-foreground">
                  {busy ? (
                    <LoaderCircle className="h-6 w-6 animate-spin" />
                  ) : (
                    <Play className="h-6 w-6 opacity-40" />
                  )}
                  <p className="text-sm">{busy ? "正在执行 SQL…" : "执行 SQL 后在这里查看结果"}</p>
                  <p className="text-xs opacity-70">Ctrl/Cmd + Enter 执行选中语句或当前编辑器内容</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {showHistory && (
          <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-panel">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
              <div className="flex items-center gap-2 text-xs font-medium">
                <History className="h-3.5 w-3.5" /> 执行历史
              </div>
              <button
                type="button"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={refreshHistory}
                title="刷新历史"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", historyQuery.isFetching && "animate-spin")} />
              </button>
            </div>
            <div className="shrink-0 border-b border-border p-2">
              <input
                value={historySearch}
                onChange={(event) => setHistorySearch(event.target.value)}
                placeholder="搜索 SQL 或连接…"
                className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs outline-none focus:border-ring"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {historyQuery.isLoading && (
                <div className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> 加载历史
                </div>
              )}
              {historyQuery.isError && (
                <div className="p-4 text-xs text-red-500">
                  {historyQuery.error instanceof Error ? historyQuery.error.message : "无法加载 SQL 历史"}
                </div>
              )}
              {!historyQuery.isLoading && !historyQuery.isError && history.length === 0 && (
                <div className="p-6 text-center text-xs text-muted-foreground">暂无执行记录</div>
              )}
              {history.map((entry) => (
                <div key={entry.id} className="group border-b border-border px-3 py-2.5 hover:bg-muted/40">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "text-[10px] font-medium uppercase tracking-wide",
                        entry.status === "success" ? "text-emerald-600 dark:text-emerald-400" : "text-red-500",
                      )}
                    >
                      {entry.status === "success" ? "成功" : "失败"} · {formatDuration(entry.duration_ms)}
                    </span>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                      <button
                        type="button"
                        className={cn("rounded p-1 hover:bg-muted", entry.favorite && "text-amber-500 opacity-100")}
                        onClick={() => void toggleFavorite(entry)}
                        title={entry.favorite ? "取消收藏" : "收藏"}
                      >
                        <Star className={cn("h-3 w-3", entry.favorite && "fill-current")} />
                      </button>
                      <button
                        type="button"
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-red-500"
                        onClick={() => void removeHistory(entry)}
                        title="删除记录"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="mt-1.5 block w-full truncate rounded text-left font-mono text-[11px] hover:text-primary"
                    onClick={() => restoreHistory(entry)}
                    title={entry.sql}
                  >
                    {entry.sql.replace(/\s+/g, " ")}
                  </button>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                    <span className="truncate">{entry.connection_name ?? entry.database}</span>
                    <time className="shrink-0" dateTime={entry.executed_at}>
                      {new Date(entry.executed_at).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>
                  {entry.error && (
                    <p className="mt-1 line-clamp-2 break-words text-[10px] text-red-500/80">{entry.error}</p>
                  )}
                </div>
              ))}
            </div>
            <button
              type="button"
              className="flex shrink-0 items-center justify-center gap-1.5 border-t border-border py-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => {
                if (!activeTab?.executedSql) return;
                void navigator.clipboard
                  .writeText(activeTab.executedSql)
                  .then(() => toast.success("已复制最近执行的 SQL"))
                  .catch(() => toast.error("复制失败"));
              }}
              disabled={!activeTab?.executedSql}
            >
              <Copy className="h-3 w-3" /> 复制最近执行的 SQL
            </button>
          </aside>
        )}
      </div>

      {pendingExecution && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="presentation">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sql-confirm-title"
            className="w-full max-w-lg overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
          >
            <div className="flex items-start gap-3 border-b border-border p-5">
              <div className="rounded-lg bg-amber-500/10 p-2 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="sql-confirm-title" className="text-sm font-semibold">确认执行修改性 SQL</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  即将执行 {pendingExecution.statements.length} 条语句，可能更改数据库内容或结构。只读连接仍会被数据库拒绝。
                </p>
              </div>
              <button
                type="button"
                className="rounded p-1 text-muted-foreground hover:bg-muted"
                onClick={() => setPendingExecution(null)}
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-auto bg-[#1e1e1e] p-4">
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-zinc-200">
                {pendingExecution.sql}
              </pre>
            </div>
            <div className="flex items-center justify-between gap-3 px-5 py-4">
              <span className="text-[11px] text-muted-foreground">
                {pendingExecution.statements.map(statementLabel).filter((value, index, array) => array.indexOf(value) === index).join(" · ")}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="h-8 rounded-md border border-border px-3 text-xs hover:bg-muted"
                  onClick={() => setPendingExecution(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-600 px-3 text-xs font-medium text-white hover:bg-amber-700"
                  onClick={() => {
                    const pending = pendingExecution;
                    setPendingExecution(null);
                    void execute(pending.tabId, pending.sql, pending.statements);
                  }}
                >
                  <Play className="h-3 w-3 fill-current" /> 确认执行
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

