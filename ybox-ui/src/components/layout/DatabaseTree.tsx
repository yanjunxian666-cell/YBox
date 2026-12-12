import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  BookOpenText,
  Braces,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  LoaderCircle,
  Search,
  Table2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { SavedConnection, TableSummary } from "../../types/domain";
import { cn, formatBytes } from "../../lib/utils";

const systemDatabases = new Set([
  "information_schema",
  "mysql",
  "performance_schema",
  "sys",
  "pg_catalog",
  "pg_toast",
  "pg_temp_1",
]);

function isSystemDatabase(name: string) {
  const normalized = name.toLowerCase();
  return systemDatabases.has(normalized) || normalized.startsWith("pg_temp_") || normalized.startsWith("pg_toast_");
}

function isSystemSchema(name: string) {
  return name.toLowerCase().startsWith("pg_") || name === "information_schema";
}

function defaultSchema(schemas: Array<{ name: string }>) {
  return schemas.find((schema) => schema.name === "public")?.name
    ?? schemas.find((schema) => !isSystemSchema(schema.name))?.name
    ?? "";
}

function formatCount(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString();
}

function QueryCountIcon() {
  return (
    <span className="relative flex h-3.5 w-3.5 shrink-0 items-center justify-center text-sky-600">
      <Database className="h-3.5 w-3.5" />
      <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-panel p-px">
        <Search className="h-2 w-2" strokeWidth={3} />
      </span>
    </span>
  );
}

export function DatabaseTree({
  connectionId,
  database,
  schema,
  connection,
  filter,
  onOpenTable,
  onOpenData,
}: {
  connectionId: string;
  database: string;
  schema: string;
  connection?: SavedConnection;
  filter: string;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
}) {
  const queryClient = useQueryClient();
  const setDatabase = useWorkspace((state) => state.setDatabase);
  const setSchema = useWorkspace((state) => state.setSchema);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [switchingDatabase, setSwitchingDatabase] = useState<string | null>(null);
  const autoSelectedConnectionRef = useRef<string | null>(null);

  const databasesQuery = useQuery({
    queryKey: ["databases", connectionId],
    queryFn: () => api.listDatabases(connectionId),
    enabled: Boolean(connectionId),
    staleTime: 15_000,
  });
  const schemasQuery = useQuery({
    queryKey: ["schemas", connectionId],
    queryFn: () => api.listSchemas(connectionId),
    enabled: Boolean(connectionId),
    staleTime: 30_000,
  });
  const historyQuery = useQuery({
    queryKey: ["sql-history", "object-counts", connectionId],
    queryFn: () => api.listSqlHistory(1000),
    enabled: Boolean(connectionId),
    staleTime: 30_000,
  });

  const databases = databasesQuery.data ?? [];
  const schemas = schemasQuery.data ?? [];
  const normalizedFilter = filter.trim().toLowerCase();
  const queryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of historyQuery.data ?? []) {
      if (entry.connection_id !== connectionId) continue;
      counts.set(entry.database, (counts.get(entry.database) ?? 0) + 1);
    }
    return counts;
  }, [connectionId, historyQuery.data]);

  const commitDatabaseSelection = (name: string, nextSchema: string) => {
    setDatabase(name, nextSchema);
    const workspace = useWorkspace.getState();
    const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
    if (activeTab?.kind === "sql") {
      workspace.updateTab(activeTab.id, { database: name, schema: nextSchema });
    }
  };

  useEffect(() => {
    if (connection?.database_type === "sqlite" && database && database !== "main") {
      if (autoSelectedConnectionRef.current === connectionId) return;
      autoSelectedConnectionRef.current = connectionId;
      setSwitchingDatabase("main");
      void api.selectDatabase(connectionId, "main").then(() => {
        commitDatabaseSelection("main", "");
        setExpanded((current) => ({ ...current, main: true }));
        void queryClient.invalidateQueries({ queryKey: ["tables", connectionId] });
        void queryClient.invalidateQueries({ queryKey: ["overview", connectionId] });
        void queryClient.invalidateQueries({ queryKey: ["er", connectionId] });
        void queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId] });
      }).catch((reason) => {
        if (autoSelectedConnectionRef.current === connectionId) autoSelectedConnectionRef.current = null;
        toast.error("无法选择 SQLite 数据库", { description: reason instanceof Error ? reason.message : String(reason) });
      }).finally(() => setSwitchingDatabase(null));
      return;
    }
    if (!connectionId || database || databasesQuery.isLoading) return;
    if (autoSelectedConnectionRef.current === connectionId) return;
    const preferred = databases.find((item) => item.name === connection?.database);
    const fallback = databases.find((item) => !isSystemDatabase(item.name)) ?? databases[0];
    const selected = preferred ?? fallback;
    if (!selected) return;
    autoSelectedConnectionRef.current = connectionId;
    setSwitchingDatabase(selected.name);
    void api.selectDatabase(connectionId, selected.name).then(() => {
      const nextSchema = connection?.database_type === "postgres" ? defaultSchema(schemas) : "";
      commitDatabaseSelection(selected.name, nextSchema);
      setExpanded((current) => ({ ...current, [selected.name]: true }));
      void queryClient.invalidateQueries({ queryKey: ["tables", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["overview", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["er", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId] });
      void queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] });
    }).catch((reason) => {
      if (autoSelectedConnectionRef.current === connectionId) autoSelectedConnectionRef.current = null;
      toast.error("无法选择默认数据库", { description: reason instanceof Error ? reason.message : String(reason) });
    }).finally(() => setSwitchingDatabase(null));
  }, [connection?.database, connection?.database_type, connectionId, database, databases, databasesQuery.isLoading, schemas, setDatabase, queryClient]);

  useEffect(() => {
    if (database) {
      setExpanded((current) => current[database] ? current : { ...current, [database]: true });
    }
  }, [database]);

  useEffect(() => {
    if (connection?.database_type !== "postgres" || schema || schemas.length === 0) return;
    const next = defaultSchema(schemas);
    if (next) {
      setSchema(next);
      const workspace = useWorkspace.getState();
      const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
      if (activeTab?.kind === "sql") workspace.updateTab(activeTab.id, { schema: next });
    }
  }, [connection?.database_type, schema, schemas, setSchema]);

  const visibleDatabases = useMemo(() => {
    if (!normalizedFilter) return databases;
    const matchingDatabases = databases.filter((item) => item.name.toLowerCase().includes(normalizedFilter));
    const selected = databases.find((item) => item.name === database);
    if (selected && !matchingDatabases.some((item) => item.name === selected.name)) {
      return [selected, ...matchingDatabases];
    }
    if (matchingDatabases.length > 0) return matchingDatabases;
    if (selected) return [selected];
    return databases.filter((item) => !isSystemDatabase(item.name)).slice(0, 1);
  }, [database, databases, normalizedFilter]);

  const toggleDatabase = async (name: string) => {
    if (!expanded[name] && connection?.database_type === "postgres" && name !== database) {
      await selectDatabase(name);
      setExpanded((current) => ({ ...current, [name]: true }));
      return;
    }
    setExpanded((current) => ({ ...current, [name]: !current[name] }));
  };

  const selectDatabase = async (name: string) => {
    if (name === database || switchingDatabase) return;
    setSwitchingDatabase(name);
    try {
      await api.selectDatabase(connectionId, name);
      const nextSchema = connection?.database_type === "postgres" ? "" : "";
      commitDatabaseSelection(name, nextSchema);
      setExpanded((current) => ({ ...current, [name]: true }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tables", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["overview", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["er", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId] }),
        queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] }),
      ]);
    } catch (reason) {
      toast.error("切换数据库失败", { description: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setSwitchingDatabase(null);
    }
  };

  const openInDatabase = async (name: string, open: () => void) => {
    if (switchingDatabase) return;
    if (name !== database) {
      setSwitchingDatabase(name);
      try {
        await api.selectDatabase(connectionId, name);
        commitDatabaseSelection(name, "");
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["tables", connectionId] }),
          queryClient.invalidateQueries({ queryKey: ["overview", connectionId] }),
          queryClient.invalidateQueries({ queryKey: ["er", connectionId] }),
          queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId] }),
          queryClient.invalidateQueries({ queryKey: ["schemas", connectionId] }),
        ]);
      } catch (reason) {
        toast.error("切换数据库失败", { description: reason instanceof Error ? reason.message : String(reason) });
        return;
      } finally {
        setSwitchingDatabase(null);
      }
    }
    open();
  };

  return (
    <div className="px-1.5 pb-2">
      {databasesQuery.isLoading && (
        <div className="flex items-center gap-2 px-3 py-3 text-[11px] text-muted-foreground">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />读取数据库…
        </div>
      )}
      {databasesQuery.isError && (
        <div className="mx-1 rounded-md border border-danger/20 bg-danger-soft px-2.5 py-2 text-[11px] text-danger">
          <p>无法读取数据库列表</p>
          <p className="mt-1 break-words opacity-80">{databasesQuery.error instanceof Error ? databasesQuery.error.message : "请检查连接状态"}</p>
          <button type="button" onClick={() => void databasesQuery.refetch()} className="mt-2 font-medium underline">重试</button>
        </div>
      )}

      {!databasesQuery.isLoading && !databasesQuery.isError && databases.length === 0 && (
        <p className="px-3 py-3 text-[11px] text-muted-foreground">没有可访问的数据库</p>
      )}

      <div className="space-y-px">
        {visibleDatabases.map((item) => (
          <DatabaseNode
            key={item.name}
            connectionId={connectionId}
            databaseType={connection?.database_type ?? "mysql"}
            name={item.name}
            sizeBytes={item.size_bytes}
            system={isSystemDatabase(item.name)}
            active={database === item.name}
            switching={switchingDatabase === item.name}
            expanded={Boolean(expanded[item.name]) || Boolean(normalizedFilter)}
            filter={normalizedFilter}
            schema={schema}
            schemas={schemas}
            onToggle={() => void toggleDatabase(item.name)}
            onSelect={() => void selectDatabase(item.name)}
            onOpenInDatabase={(open) => void openInDatabase(item.name, open)}
            onSchemaChange={setSchema}
            onOpenTable={onOpenTable}
            onOpenData={onOpenData}
            queryCount={historyQuery.data ? queryCounts.get(item.name) ?? 0 : undefined}
          />
        ))}
      </div>
      {normalizedFilter && visibleDatabases.length === 0 && databases.length > 0 && (
        <p className="px-3 py-3 text-[11px] text-muted-foreground">没有匹配的数据库</p>
      )}
    </div>
  );
}

function DatabaseNode({
  connectionId,
  databaseType,
  name,
  sizeBytes,
  system,
  active,
  switching,
  expanded,
  filter,
  schema,
  schemas,
  onToggle,
  onSelect,
  onOpenInDatabase,
  onSchemaChange,
  onOpenTable,
  onOpenData,
  queryCount,
}: {
  connectionId: string;
  databaseType: SavedConnection["database_type"];
  name: string;
  sizeBytes?: number;
  system: boolean;
  active: boolean;
  switching: boolean;
  expanded: boolean;
  filter: string;
  schema: string;
  schemas: Array<{ name: string }>;
  onToggle: () => void;
  onSelect: () => void;
  onOpenInDatabase: (open: () => void) => void;
  onSchemaChange: (schema: string) => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  queryCount?: number;
}) {
  const [categories, setCategories] = useState({ tables: false, views: false });
  const showSchemaSelector = databaseType === "postgres" && schemas.length > 1;
  const effectiveSchema = databaseType === "postgres" ? schema || undefined : undefined;

  const tablesQuery = useQuery({
    queryKey: ["tables", connectionId, name, effectiveSchema],
    queryFn: () => api.listTables(connectionId, name, effectiveSchema),
    enabled: expanded,
    staleTime: 15_000,
  });
  const countsQuery = useQuery({
    queryKey: ["object-counts", connectionId, name, effectiveSchema],
    queryFn: () => api.getObjectCounts(connectionId, name, effectiveSchema),
    enabled: expanded,
    staleTime: 30_000,
  });

  const allObjects = tablesQuery.data ?? [];
  const filteredObjects = useMemo(() => {
    if (!filter) return allObjects;
    return allObjects.filter((table) => table.name.toLowerCase().includes(filter));
  }, [allObjects, filter]);
  const tableObjects = filteredObjects.filter((table) => !table.kind.toLowerCase().includes("view"));
  const viewObjects = filteredObjects.filter((table) => table.kind.toLowerCase().includes("view"));
  const tableCount = tablesQuery.data ? tableObjects.length : countsQuery.data?.tables;
  const viewCount = tablesQuery.data ? viewObjects.length : countsQuery.data?.views;

  return (
    <div>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-md border border-transparent px-1 py-[3px] text-xs",
          active ? "border-border bg-muted/80 text-foreground" : "hover:bg-muted/70",
          system && !active && "text-muted-foreground",
        )}
      >
        <button
          type="button"
          onClick={onToggle}
          className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={`${expanded ? "收起" : "展开"} ${name}`}
        >
          {switching ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        <button type="button" onClick={onSelect} onDoubleClick={onToggle} disabled={switching} className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-60" title={`${name} · 单击选择数据库`}>
          <Database className={cn("h-3.5 w-3.5 shrink-0", system ? "text-muted-foreground" : "text-amber-500 dark:text-amber-400")} />
          <span className="truncate font-medium leading-4">{name}</span>
          {sizeBytes !== undefined && sizeBytes > 0 && <span className="ml-auto shrink-0 text-[9px] tabular-nums text-muted-foreground">{formatBytes(sizeBytes)}</span>}
        </button>
        {system && <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[8px] uppercase text-muted-foreground">系统</span>}
      </div>

      {expanded && (
        <div className="ml-3 border-l border-border pl-1">
          {showSchemaSelector && (
            <select
              value={schema || defaultSchema(schemas)}
              onChange={(event) => onSchemaChange(event.target.value)}
              className="my-1 h-7 w-full rounded border border-border bg-panel px-1.5 text-[10px]"
              aria-label={`${name} Schema`}
            >
              {schemas.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          )}
          {tablesQuery.isError && (
            <div className="mx-1 my-1 rounded bg-danger-soft px-2 py-1.5 text-[10px] text-danger">
              <p className="break-words">读取失败：{tablesQuery.error instanceof Error ? tablesQuery.error.message : String(tablesQuery.error)}</p>
              <button type="button" onClick={() => void tablesQuery.refetch()} className="ml-1 underline">重试</button>
            </div>
          )}
          <ObjectCategory
            label="表"
            objects={tableObjects}
            count={tableCount}
            expandable={!tablesQuery.isError && (tableCount ?? 0) > 0}
            expanded={categories.tables || Boolean(filter)}
            onToggle={() => setCategories((current) => ({ ...current, tables: !current.tables }))}
            onOpen={(table) => onOpenInDatabase(() => onOpenTable(table.name, table.schema || schema))}
            onOpenData={(table, targetSchema) => onOpenInDatabase(() => onOpenData(table, targetSchema))}
            schema={schema}
            kind="table"
          />
          <ObjectCategory
            label="视图"
            objects={viewObjects}
            count={viewCount}
            expandable={!tablesQuery.isError && (viewCount ?? 0) > 0}
            expanded={categories.views || Boolean(filter)}
            onToggle={() => setCategories((current) => ({ ...current, views: !current.views }))}
            onOpen={(table) => onOpenInDatabase(() => onOpenTable(table.name, table.schema || schema))}
            onOpenData={(table, targetSchema) => onOpenInDatabase(() => onOpenData(table, targetSchema))}
            schema={schema}
            kind="view"
          />
          <ObjectStat
            label="存储过程"
            count={countsQuery.data?.procedures}
            icon={<BookOpenText className="h-3 w-3 text-blue-600 dark:text-blue-400" />}
          />
          <ObjectStat
            label="函数"
            count={countsQuery.data?.functions}
            icon={<span className="flex h-3 w-3 items-center justify-center text-[12px] font-semibold leading-none text-pink-500">λ</span>}
          />
          <ObjectStat
            label="触发器"
            count={countsQuery.data?.triggers}
            icon={<Zap className="h-3 w-3 text-orange-500" />}
          />
          <ObjectStat
            label="事件"
            count={countsQuery.data?.events}
            icon={<AlarmClock className="h-3 w-3 text-amber-500" />}
          />
          <ObjectStat
            label="查询"
            count={queryCount}
            icon={<QueryCountIcon />}
          />
        </div>
      )}
    </div>
  );
}

function ObjectCategory({
  label,
  objects,
  count,
  expandable,
  expanded,
  onToggle,
  onOpen,
  onOpenData,
  schema,
  kind,
}: {
  label: string;
  objects: TableSummary[];
  count: number | null | undefined;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen: (table: TableSummary) => void;
  onOpenData: (table: string, schema?: string) => void;
  schema: string;
  kind: "table" | "view";
}) {
  const Icon = kind === "view" ? Eye : Table2;
  const iconClass = kind === "view" ? "text-violet-500" : "text-emerald-600 dark:text-emerald-400";
  return (
    <div>
      <button
        type="button"
        onClick={expandable ? onToggle : undefined}
        className={cn(
          "flex h-6 w-full items-center gap-1.5 rounded px-1.5 text-[11px] text-muted-foreground",
          expandable && "hover:bg-muted hover:text-foreground",
        )}
        aria-expanded={expandable ? expanded : undefined}
      >
        {expandable
          ? expanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />
          : <span className="h-3 w-3 shrink-0" />}
        <Icon className={cn("h-3 w-3 shrink-0", iconClass)} />
        <span>{label}</span>
        <span className="ml-auto text-[10px] tabular-nums">{formatCount(count)}</span>
      </button>
      {expandable && expanded && (
        <div className="space-y-px">
          {objects.map((table) => (
            <div key={`${table.schema ?? ""}.${table.name}`} className="group flex items-center rounded px-1 py-0.5 hover:bg-muted">
              <button
                type="button"
                onClick={() => onOpen(table)}
                onDoubleClick={() => onOpenData(table.name, table.schema || schema)}
                className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-[2px] text-left text-[11px]"
                title={`${table.name} · 单击结构 / 双击数据`}
              >
                <Icon className={cn("h-3 w-3 shrink-0", iconClass)} />
                <span className="truncate">{table.name}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenData(table.name, table.schema || schema)}
                className="hidden rounded p-1 text-muted-foreground hover:bg-panel hover:text-foreground group-hover:block"
                title="浏览数据"
              >
                <Braces className="h-3 w-3" />
              </button>
            </div>
          ))}
          {objects.length === 0 && <p className="px-7 py-1 text-[10px] text-muted-foreground">无{label}</p>}
        </div>
      )}
    </div>
  );
}

function ObjectStat({
  label,
  count,
  icon,
}: {
  label: string;
  count: number | null | undefined;
  icon: React.ReactNode;
}) {
  return (
    <div className="flex h-6 items-center gap-1.5 rounded px-1.5 text-[11px] text-muted-foreground">
      <span className="h-3 w-3 shrink-0" />
      <span className="flex h-3 w-3 shrink-0 items-center justify-center">{icon}</span>
      <span>{label}</span>
      <span className="ml-auto text-[10px] tabular-nums">{formatCount(count)}</span>
    </div>
  );
}

