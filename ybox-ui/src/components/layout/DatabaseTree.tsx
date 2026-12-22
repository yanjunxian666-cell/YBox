import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  AlarmClock,
  BookOpenText,
  ChevronDown,
  ChevronRight,
  Columns3,
  Database,
  Eye,
  FileCode2,
  LayoutGrid,
  LoaderCircle,
  MoreHorizontal,
  Network,
  Plus,
  Power,
  RefreshCw,
  Search,
  Table2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import type { SavedConnection, SessionInfo, TableSummary } from "@/types/domain";
import { cn, formatBytes, errorMessage } from "@/lib/utils";
import { CreateDatabaseDialog } from "@/features/database/CreateDatabaseDialog";

const databaseMenuItem = "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-45";

const systemDatabases = new Set([
  "information_schema",
  "mysql",
  "performance_schema",
  "sys",
  "pg_catalog",
  "pg_toast",
  "pg_temp_1",
  "master",
  "model",
  "msdb",
  "tempdb",
  "admin",
  "local",
  "config",
]);

function isSystemDatabase(name: string) {
  const normalized = name.toLowerCase();
  return systemDatabases.has(normalized) || normalized.startsWith("pg_temp_") || normalized.startsWith("pg_toast_");
}

function isSystemSchema(name: string) {
  return name.toLowerCase().startsWith("pg_") || name === "information_schema";
}

function usesSchemas(databaseType: string) {
  return databaseType === "postgres" || databaseType === "sqlserver" || databaseType === "oracle";
}

function canCreateDatabase(databaseType?: string) {
  return Boolean(databaseType && !["sqlite", "oracle", "mongodb"].includes(databaseType));
}

function defaultSchema(schemas: Array<{ name: string }>, databaseType = "postgres") {
  const preferred = databaseType === "sqlserver" ? "dbo" : databaseType === "oracle" ? "" : "public";
  return (preferred && schemas.find((schema) => schema.name.toLowerCase() === preferred)?.name)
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
  onOpenSql,
  onOverview,
  onOpenEr,
}: {
  connectionId: string;
  database: string;
  schema: string;
  connection?: SavedConnection;
  filter: string;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: () => void;
  onOverview: () => void;
  onOpenEr: () => void;
}) {
  const queryClient = useQueryClient();
  const setSchema = useWorkspace((state) => state.setSchema);
  const activeTab = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId));
  const [expanded, setExpanded] = useState(() => new Map<string, boolean>());
  const [createDatabaseOpen, setCreateDatabaseOpen] = useState(false);
  const [pendingDatabase, setPendingDatabase] = useState<string | null>(null);
  const pendingChange = useRef(false);
  const databaseType = connection?.database_type ?? "mysql";

  const sessionsQuery = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions });
  const session = sessionsQuery.data?.find((entry) => entry.connection_id === connectionId);
  const connectedDatabases = new Set(session?.connected_databases ?? []);
  const activeConnected = connectedDatabases.has(database);
  const databasesQuery = useQuery({
    queryKey: ["databases", connectionId],
    queryFn: () => api.listDatabases(connectionId),
    enabled: Boolean(connectionId),
    staleTime: 15_000,
  });
  const schemasQuery = useQuery({
    queryKey: ["schemas", connectionId, database],
    queryFn: () => api.listSchemas(connectionId, database),
    enabled: usesSchemas(databaseType) && activeConnected,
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

  const setDatabaseExpanded = (name: string, open: boolean) => {
    setExpanded((current) => current.get(name) === open ? current : new Map(current).set(name, open));
  };

  const refreshDatabase = (name: string) => {
    window.dispatchEvent(new CustomEvent("ybox:schema-refreshed", { detail: { connectionId, database: name } }));
    return Promise.all([
      ...["tables", "overview", "er", "sql-model", "schemas", "object-counts", "tableMetadata"].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key, connectionId, name] }),
      ),
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", "inspector", connectionId, name] }),
    ]);
  };

  const changeSchema = (next: string) => {
    setSchema(next);
    const workspace = useWorkspace.getState();
    for (const tab of workspace.tabs) {
      if (tab.connectionId === connectionId && tab.database === database && tab.schema !== next) {
        workspace.updateTab(tab.id, { schema: next });
      }
    }
  };

  const changeConnection = async (name: string, disconnect = false) => {
    const before = useWorkspace.getState();
    if (before.activeConnectionId !== connectionId || pendingChange.current) return false;
    const connected = connectedDatabases.has(name);
    if (!disconnect && connected && before.database === name) {
      setDatabaseExpanded(name, true);
      return true;
    }

    pendingChange.current = true;
    setPendingDatabase(name);
    try {
      const updated = disconnect
        ? await api.disconnectDatabase(connectionId, name)
        : await api.selectDatabase(connectionId, name);
      await queryClient.cancelQueries({ queryKey: ["sessions"], exact: true });
      queryClient.setQueryData<SessionInfo[]>(["sessions"], (previous = []) => [
        ...previous.filter((entry) => entry.connection_id !== connectionId),
        updated,
      ]);
      const workspace = useWorkspace.getState();
      if (workspace.activeConnectionId !== connectionId) return false;
      if (!disconnect || workspace.database === name) {
        workspace.setDatabase(updated.active_database ?? updated.database);
      }
      if (disconnect) {
        setExpanded((current) => {
          const next = new Map(current);
          next.delete(name);
          return next;
        });
      } else {
        setDatabaseExpanded(name, true);
      }
      if (!disconnect && !connected) {
        void refreshDatabase(name);
      }
      return true;
    } catch (reason) {
      toast.error(disconnect ? `无法断开 ${name}` : `无法连接 ${name}`, { description: errorMessage(reason) });
      return false;
    } finally {
      pendingChange.current = false;
      setPendingDatabase(null);
    }
  };

  useEffect(() => {
    if (activeConnected) {
      setExpanded((current) => current.has(database) ? current : new Map(current).set(database, true));
    }
  }, [activeConnected, database]);

  useEffect(() => {
    if (!usesSchemas(connection?.database_type ?? "") || schema || schemas.length === 0) return;
    const next = defaultSchema(schemas, connection?.database_type);
    if (next) {
      setSchema(next);
      const workspace = useWorkspace.getState();
      const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
      if (activeTab?.kind === "sql" && activeTab.connectionId === connectionId && activeTab.database === database && !activeTab.schema) {
        workspace.updateTab(activeTab.id, { schema: next });
      }
    }
  }, [connection?.database_type, connectionId, database, schema, schemas, setSchema]);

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

  return (
    <div className="mt-1 ml-3 pb-2 pl-1.5">
      {connection && canCreateDatabase(connection.database_type) && (
        <div className="mb-1 flex items-center px-1">
          <button
            type="button"
            onClick={() => setCreateDatabaseOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-caption font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Plus className="size-3.5" />新建数据库
          </button>
        </div>
      )}
      {databasesQuery.isLoading && (
        <div className="flex items-center gap-2 px-3 py-3 text-caption text-muted-foreground">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />读取数据库…
        </div>
      )}
      {databasesQuery.isError && (
        <div className="mx-1 rounded-md border border-danger/20 bg-danger-soft px-2.5 py-2 text-caption text-danger">
          <p>无法读取数据库列表</p>
          <p className="mt-1 break-words opacity-80">{databasesQuery.error instanceof Error ? databasesQuery.error.message : "请检查连接状态"}</p>
          <button type="button" onClick={() => void databasesQuery.refetch()} className="mt-2 font-medium underline">重试</button>
        </div>
      )}

      {sessionsQuery.isError && !sessionsQuery.data && (
        <div role="alert" className="mx-1 rounded-md bg-danger-soft px-2.5 py-2 text-caption text-danger">
          无法读取连接状态
          <button type="button" onClick={() => void sessionsQuery.refetch()} className="ml-2 font-medium underline">重试</button>
        </div>
      )}

      {!databasesQuery.isLoading && !databasesQuery.isError && databases.length === 0 && (
        <p className="px-3 py-3 text-caption text-muted-foreground">没有可访问的数据库</p>
      )}

      <div className="space-y-px">
        {visibleDatabases.map((item) => {
          const connected = connectedDatabases.has(item.name);
          const active = connected && database === item.name;
          const open = connected && (expanded.get(item.name) ?? (active || Boolean(normalizedFilter)));
          return (
            <DatabaseNode
              key={item.name}
              connectionId={connectionId}
              databaseType={databaseType}
              name={item.name}
              sizeBytes={item.size_bytes}
              system={isSystemDatabase(item.name)}
              connected={connected}
              active={active}
              pending={pendingDatabase === item.name}
              connectionActionDisabled={!sessionsQuery.data || pendingDatabase !== null}
              expanded={open}
              filter={item.name.toLowerCase().includes(normalizedFilter) ? "" : normalizedFilter}
              schema={active ? schema : ""}
              activeObject={active && activeTab?.connectionId === connectionId && activeTab.database === item.name ? activeTab : undefined}
              onToggle={() => setDatabaseExpanded(item.name, !open)}
              onSelect={() => void changeConnection(item.name)}
              onConnectionAction={() => void changeConnection(item.name, connected)}
              onOpenInDatabase={async (openObject) => {
                if (await changeConnection(item.name)) openObject();
              }}
              onSchemaChange={changeSchema}
              onOpenTable={onOpenTable}
              onOpenData={onOpenData}
              onOpenSql={onOpenSql}
              onOverview={onOverview}
              onOpenEr={onOpenEr}
              onRefresh={() => {
                void databasesQuery.refetch();
                if (connected) void refreshDatabase(item.name);
              }}
              queryCount={historyQuery.data ? queryCounts.get(item.name) ?? 0 : undefined}
            />
          );
        })}
      </div>
      {normalizedFilter && visibleDatabases.length === 0 && databases.length > 0 && (
        <p className="px-3 py-3 text-caption text-muted-foreground">没有匹配的数据库</p>
      )}
      {connection && canCreateDatabase(connection.database_type) && (
        <CreateDatabaseDialog
          open={createDatabaseOpen}
          onOpenChange={setCreateDatabaseOpen}
          connectionId={connectionId}
          connection={connection}
          onCreated={() => { void databasesQuery.refetch(); }}
        />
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
  connected,
  active,
  pending,
  connectionActionDisabled,
  expanded,
  filter,
  schema,
  activeObject,
  onToggle,
  onSelect,
  onConnectionAction,
  onOpenInDatabase,
  onSchemaChange,
  onOpenTable,
  onOpenData,
  onOpenSql,
  onOverview,
  onOpenEr,
  onRefresh,
  queryCount,
}: {
  connectionId: string;
  databaseType: SavedConnection["database_type"];
  name: string;
  sizeBytes?: number;
  system: boolean;
  connected: boolean;
  active: boolean;
  pending: boolean;
  connectionActionDisabled: boolean;
  expanded: boolean;
  filter: string;
  schema: string;
  activeObject?: { table?: string; schema?: string };
  onToggle: () => void;
  onSelect: () => void;
  onConnectionAction: () => void;
  onOpenInDatabase: (open: () => void) => void;
  onSchemaChange: (schema: string) => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: () => void;
  onOverview: () => void;
  onOpenEr: () => void;
  onRefresh: () => void;
  queryCount?: number;
}) {
  const [tablesExpanded, setTablesExpanded] = useState(true);
  const [viewsExpanded, setViewsExpanded] = useState<boolean>();
  const [menuOpen, setMenuOpen] = useState(false);
  const showTableComments = useWorkspace((state) => state.showTableComments);
  const showViews = viewsExpanded ?? Boolean(filter);
  const isMongo = databaseType === "mongodb";
  const schemaAware = usesSchemas(databaseType);
  const schemasQuery = useQuery({
    queryKey: ["schemas", connectionId, name],
    queryFn: () => api.listSchemas(connectionId, name),
    enabled: schemaAware && expanded,
    staleTime: 30_000,
  });
  const schemas = schemasQuery.data ?? [];
  const showSchemaSelector = schemaAware && active && schemas.length > 1;
  const effectiveSchema = schemaAware ? schema || defaultSchema(schemas, databaseType) || undefined : undefined;
  const loadObjects = expanded && (!schemaAware || !schemasQuery.isPending);

  const tablesQuery = useQuery({
    queryKey: ["tables", connectionId, name, effectiveSchema],
    queryFn: () => api.listTables(connectionId, name, effectiveSchema),
    enabled: loadObjects,
    staleTime: 15_000,
  });
  const countsQuery = useQuery({
    queryKey: ["object-counts", connectionId, name, effectiveSchema],
    queryFn: () => api.getObjectCounts(connectionId, name, effectiveSchema),
    enabled: loadObjects,
    staleTime: 30_000,
  });

  const allObjects = tablesQuery.data ?? [];
  const filteredObjects = useMemo(() => {
    if (!filter) return allObjects;
    return allObjects.filter((table) =>
      table.name.toLowerCase().includes(filter)
      || (showTableComments && (table.comment ?? "").toLowerCase().includes(filter)));
  }, [allObjects, filter, showTableComments]);
  const tableObjects = filteredObjects.filter((table) => !table.kind.toLowerCase().includes("view"));
  const viewObjects = filteredObjects.filter((table) => table.kind.toLowerCase().includes("view"));
  const tableCount = tablesQuery.data ? tableObjects.length : countsQuery.data?.tables;
  const viewCount = tablesQuery.data ? viewObjects.length : countsQuery.data?.views;

  return (
    <div>
      <Dropdown.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <div
          onContextMenu={(event) => {
            event.preventDefault();
            setMenuOpen(true);
          }}
          className={cn(
            "group flex min-h-8 items-center gap-0.5 rounded-md px-0.5 py-0.5 text-xs transition-colors",
            active ? "bg-primary-soft text-primary" : "hover:bg-muted/70",
            system && !active && "text-muted-foreground",
            menuOpen && "ring-1 ring-inset ring-border-strong",
          )}
        >
          <button
            type="button"
            onClick={onToggle}
            disabled={!connected || pending}
            className="grid h-7 w-5 shrink-0 place-items-center rounded text-muted-foreground enabled:hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45"
            aria-label={`${expanded ? "收起" : "展开"} ${name}`}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={onSelect}
            disabled={connectionActionDisabled}
            aria-current={active || undefined}
            aria-label={name}
            title={`${name} · ${connected ? "已连接" : "未连接"}${sizeBytes ? ` · ${formatBytes(sizeBytes)}` : ""}`}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span className={cn(
              "grid size-5 shrink-0 place-items-center rounded transition-colors",
              connected ? "bg-success-soft text-success" : "bg-muted/60 text-muted-foreground",
            )} aria-hidden="true">
              <Database className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium leading-4">{name}</span>
            {system && <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-micro text-muted-foreground">系统</span>}
          </button>
          <button
            type="button"
            onClick={onConnectionAction}
            disabled={connectionActionDisabled}
            aria-label={`${connected ? "断开" : "连接"} ${name}`}
            aria-busy={pending || undefined}
            title={connected ? "断开此数据库" : "连接此数据库"}
            className={cn(
              "grid size-7 shrink-0 place-items-center rounded focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50",
              connected ? "text-success enabled:hover:bg-danger-soft enabled:hover:text-danger" : "text-muted-foreground enabled:hover:bg-success-soft enabled:hover:text-success",
            )}
          >
            {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Power className="size-3.5" />}
          </button>
          <Dropdown.Trigger asChild>
            <button type="button" aria-label={`${name} 操作`} title="数据库操作" className="grid h-7 w-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted focus-visible:outline-2 focus-visible:outline-primary">
              <MoreHorizontal className="size-3.5" />
            </button>
          </Dropdown.Trigger>
        </div>
        <Dropdown.Portal>
          <Dropdown.Content side="right" align="start" sideOffset={6} collisionPadding={8} aria-label={`${name} 操作`} className="z-[80] min-w-40 rounded-lg border border-border bg-panel p-1 text-foreground shadow-xl">
            <Dropdown.Item onSelect={onConnectionAction} disabled={connectionActionDisabled} className={cn(databaseMenuItem, connected ? "text-danger" : "text-success")}>
              <Power className="size-3.5" />{connected ? "断开连接" : "连接数据库"}
            </Dropdown.Item>
            {connected && <>
              <Dropdown.Separator className="my-1 h-px bg-border" />
              {!isMongo && (
                <Dropdown.Item onSelect={() => onOpenInDatabase(onOpenSql)} disabled={connectionActionDisabled} className={databaseMenuItem}>
                  <FileCode2 className="size-3.5" />新建查询
                </Dropdown.Item>
              )}
              <Dropdown.Item onSelect={() => onOpenInDatabase(onOverview)} disabled={connectionActionDisabled} className={databaseMenuItem}>
                <LayoutGrid className="size-3.5" />数据库概览
              </Dropdown.Item>
              {!isMongo && (
                <Dropdown.Item onSelect={() => onOpenInDatabase(onOpenEr)} disabled={connectionActionDisabled} className={databaseMenuItem}>
                  <Network className="size-3.5" />ER 关系图
                </Dropdown.Item>
              )}
            </>}
            <Dropdown.Separator className="my-1 h-px bg-border" />
            <Dropdown.Item onSelect={onRefresh} className={databaseMenuItem}>
              <RefreshCw className="size-3.5" />刷新
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>

      {expanded && (
        <div role="group" aria-label={`${name} 的对象`} className="mt-px mb-1 ml-4 space-y-px pl-2">
          {showSchemaSelector && (
            <select
              value={schema || defaultSchema(schemas)}
              onChange={(event) => onSchemaChange(event.target.value)}
              className="my-1 h-7 w-full rounded border border-border bg-panel px-1.5 text-micro"
              aria-label={`${name} Schema`}
            >
              {schemas.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          )}
          {tablesQuery.isError && (
            <div className="mx-1 my-1 rounded bg-danger-soft px-2 py-1.5 text-micro text-danger">
              <p className="break-words">读取失败：{errorMessage(tablesQuery.error)}</p>
              <button type="button" onClick={() => void tablesQuery.refetch()} className="ml-1 underline">重试</button>
            </div>
          )}
          {tablesQuery.isLoading || (schemaAware && schemasQuery.isLoading) ? (
            <p role="status" className="flex items-center gap-1.5 px-1.5 py-1.5 text-micro text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin" />{isMongo ? "正在读取集合…" : "正在读取表…"}
            </p>
          ) : null}
          <ObjectCategory
            label={isMongo ? "集合" : "表"}
            objects={tableObjects}
            count={tableCount}
            expandable={!tablesQuery.isError && (tableCount ?? 0) > 0}
            expanded={tablesExpanded}
            onToggle={() => setTablesExpanded((current) => !current)}
            onOpen={(table) => onOpenInDatabase(() => onOpenTable(table.name, table.schema || effectiveSchema))}
            onOpenData={(table, targetSchema) => onOpenInDatabase(() => onOpenData(table, targetSchema))}
            schema={effectiveSchema ?? ""}
            activeObject={activeObject}
            kind="table"
            showComments={showTableComments}
          />
          {!isMongo && (
            <ObjectCategory
              label="视图"
              objects={viewObjects}
              count={viewCount}
              expandable={!tablesQuery.isError && (viewCount ?? 0) > 0}
              expanded={showViews}
              onToggle={() => setViewsExpanded(!showViews)}
              onOpen={(table) => onOpenInDatabase(() => onOpenTable(table.name, table.schema || effectiveSchema))}
              onOpenData={(table, targetSchema) => onOpenInDatabase(() => onOpenData(table, targetSchema))}
              schema={effectiveSchema ?? ""}
              activeObject={activeObject}
              kind="view"
              showComments={showTableComments}
            />
          )}
          {!isMongo && (
            <>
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
            </>
          )}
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
  activeObject,
  kind,
  showComments = false,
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
  activeObject?: { table?: string; schema?: string };
  kind: "table" | "view";
  showComments?: boolean;
}) {
  const Icon = kind === "view" ? Eye : Table2;
  const iconClass = kind === "view" ? "text-violet-500" : "text-emerald-600 dark:text-emerald-400";
  return (
    <div>
      <button
        type="button"
        onClick={expandable ? onToggle : undefined}
        className={cn(
          "flex h-7 w-full items-center gap-1.5 rounded-md px-1 text-xs font-medium text-foreground",
          expandable && "hover:bg-muted hover:text-foreground",
        )}
        aria-expanded={expandable ? expanded : undefined}
      >
        {expandable
          ? expanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />
          : <span className="h-3 w-3 shrink-0" />}
        <Icon className={cn("size-3.5 shrink-0", iconClass)} />
        <span>{label}</span>
        <span className="text-micro font-normal tabular-nums text-muted-foreground">{formatCount(count)}</span>
      </button>
      {expandable && expanded && (
        <div className="ml-5 space-y-px pl-4">
          {objects.map((table) => {
            const selected = activeObject?.table === table.name
              && (!activeObject.schema || activeObject.schema === (table.schema || schema));
            return (
              <div key={`${table.schema ?? ""}.${table.name}`} className={cn("group relative flex min-h-7 items-center rounded-md px-1", selected ? "bg-primary-soft text-primary" : "hover:bg-muted")}>
                <button
                  type="button"
                  onClick={() => onOpenData(table.name, table.schema || schema)}
                  aria-current={selected || undefined}
                  className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden py-1 text-left text-xs group-hover:pr-5 group-focus-within:pr-5"
                  title={`${table.name}${showComments && table.comment ? ` · ${table.comment}` : ""} · 浏览数据`}
                >
                  <Icon className={cn("h-3 w-3 shrink-0", iconClass)} />
                  <span className={cn("truncate", showComments && table.comment && "max-w-[55%] shrink-0")}>{table.name}</span>
                  {showComments && table.comment && (
                    <span className="min-w-0 flex-1 truncate text-micro text-muted-foreground">{table.comment}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onOpen(table)}
                  className="pointer-events-none absolute right-0.5 rounded p-1 text-muted-foreground opacity-0 hover:bg-panel hover:text-foreground focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
                  title="查看表结构"
                  aria-label={`查看 ${table.name} 表结构`}
                >
                  <Columns3 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          {objects.length === 0 && <p className="px-7 py-1 text-micro text-muted-foreground">无{label}</p>}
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
    <div className="flex h-7 items-center gap-1.5 rounded px-1 text-xs text-muted-foreground">
      <span className="h-3 w-3 shrink-0" />
      <span className="flex h-3 w-3 shrink-0 items-center justify-center">{icon}</span>
      <span>{label}</span>
      <span className="text-micro tabular-nums">{formatCount(count)}</span>
    </div>
  );
}

