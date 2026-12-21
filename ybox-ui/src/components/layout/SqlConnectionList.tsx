import { ChevronDown, ChevronRight, LoaderCircle, Plug } from "lucide-react";
import type { SavedConnection, SessionInfo } from "@/types/domain";
import { cn } from "@/lib/utils";
import { Button } from "../ui/Button";
import { ConnectionIcon, type ConnectionTone } from "@/features/connections/ConnectionIcon";
import { ConnectionContextMenu } from "./ConnectionContextMenu";
import { DatabaseTree } from "./DatabaseTree";

const databaseLabels: Record<SavedConnection["database_type"], string> = {
  mysql: "MySQL",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
};
const detailLabel = "text-muted-foreground";
const detailValue = "min-w-0 truncate text-foreground";

function sqlAddress(connection: SavedConnection) {
  if (connection.database_type === "sqlite") {
    return connection.database.split(/[\\/]/).pop() || connection.database || "SQLite";
  }
  return `${connection.host || "localhost"}:${connection.port ?? ""}`;
}

function SqlConnectionDetails({ connection, busy, onConnect }: {
  connection: SavedConnection;
  busy: boolean;
  onConnect: () => void;
}) {
  const address = sqlAddress(connection);
  return (
    <div className="mx-1.5 mb-1.5 space-y-2 rounded-lg border border-border bg-panel-subtle px-2.5 py-2 text-caption">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <dt className={detailLabel}>类型</dt>
        <dd className={detailValue}>{databaseLabels[connection.database_type]}</dd>
        <dt className={detailLabel}>地址</dt>
        <dd className={detailValue} title={connection.database_type === "sqlite" ? connection.database : address}>{address}</dd>
        {connection.database_type !== "sqlite" && (
          <>
            <dt className={detailLabel}>默认库</dt>
            <dd className={detailValue}>{connection.database || "未指定"}</dd>
          </>
        )}
        <dt className={detailLabel}>用户名</dt>
        <dd className={detailValue}>{connection.username || "未填写"}</dd>
        <dt className={detailLabel}>密码</dt>
        <dd className={detailValue}>{connection.has_password ? "已保存" : "未保存"}</dd>
        {connection.readonly && (
          <>
            <dt className={detailLabel}>只读</dt>
            <dd className={detailValue}>是</dd>
          </>
        )}
      </dl>
      <Button size="sm" className="w-full gap-1" disabled={busy} onClick={onConnect}>
        <Plug className="size-3.5" />{busy ? "连接中…" : "连接"}
      </Button>
    </div>
  );
}

export function SqlConnectionList({
  connections,
  sessions,
  activeConnectionId,
  database,
  schema,
  filter,
  expanded,
  setExpanded,
  selected,
  connecting,
  onSelect,
  onConnect,
  onDisconnect,
  onEdit,
  onRefresh,
  onCreateTable,
  onDeleted,
  onOpenTable,
  onOpenData,
  onOpenSql,
  onOverview,
  onOpenEr,
}: {
  connections: SavedConnection[];
  sessions: SessionInfo[];
  activeConnectionId: string | null;
  database: string;
  schema: string;
  filter: string;
  expanded: Set<string>;
  setExpanded: (key: string, open: boolean) => void;
  selected: { kind: "sql" | "redis"; id: string } | null;
  connecting: string | null;
  onSelect: (selection: { kind: "sql" | "redis"; id: string }) => void;
  onConnect: (connection: SavedConnection) => void | Promise<void>;
  onDisconnect: (connection: SavedConnection) => void | Promise<void>;
  onEdit: (connection: SavedConnection) => void;
  onRefresh: (connection: SavedConnection) => void | Promise<void>;
  onCreateTable?: () => void;
  onDeleted: (id: string) => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: () => void;
  onOverview: () => void;
  onOpenEr: () => void;
}) {
  return (
    <>
      {connections.map((connection) => {
        const connected = sessions.some((session) => session.connection_id === connection.id);
        const active = activeConnectionId === connection.id;
        const key = `sql:${connection.id}`;
        const rowExpanded = expanded.has(key);
        const rowSelected = selected?.kind === "sql" && selected.id === connection.id;
        const busy = connecting === key;
        return (
          <div
            key={connection.id}
            className={cn(
              "rounded-xl border transition-colors",
              rowSelected ? "border-border bg-gradient-to-b from-muted/60 to-muted/30 shadow-xs" : "border-transparent hover:bg-muted/40",
            )}
          >
            <div className="group flex items-center gap-0.5 p-1.5 pr-1">
              <button
                type="button"
                onClick={() => {
                  if (busy) return;
                  setExpanded(key, !rowExpanded);
                }}
                onDoubleClick={() => { if (!busy && !connected) onConnect(connection); }}
                disabled={busy}
                aria-label={`${rowExpanded ? "收起" : "展开"} ${connection.name}`}
                aria-expanded={rowExpanded}
                title={connected ? (rowExpanded ? "收起" : "展开") : `${rowExpanded ? "收起" : "展开"} · 双击连接`}
                className="grid h-7 w-5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : rowExpanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onSelect({ kind: "sql", id: connection.id })}
                onDoubleClick={() => { if (!busy) onConnect(connection); }}
                aria-current={rowSelected || undefined}
                title={connected ? `${connection.name} · 已连接 · 单击查看，双击打开` : `${connection.name} · 未连接 · 单击查看，双击连接`}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 text-left"
              >
                <ConnectionIcon type={connection.database_type as ConnectionTone} connected={connected} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium leading-4">{connection.name}</span>
                    {connection.readonly && <span className="shrink-0 rounded bg-warning-soft px-1 py-0.5 text-micro text-warning">只读</span>}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-caption leading-4 text-muted-foreground">{sqlAddress(connection)}</span>
                </span>
              </button>
              <ConnectionContextMenu
                connection={connection}
                connected={connected}
                active={active}
                canCreateTable={Boolean(active && database && !connection.readonly)}
                onConnect={() => Promise.resolve(onConnect(connection))}
                onDisconnect={() => Promise.resolve(onDisconnect(connection))}
                onEdit={() => onEdit(connection)}
                onRefresh={() => Promise.resolve(onRefresh(connection))}
                onCreateTable={onCreateTable ?? (() => undefined)}
                onDeleted={onDeleted}
              />
            </div>
            {!connected && rowExpanded && (
              <SqlConnectionDetails connection={connection} busy={busy} onConnect={() => onConnect(connection)} />
            )}
            {connected && rowExpanded && active && (
              <DatabaseTree
                key={connection.id}
                connectionId={connection.id}
                database={database}
                schema={schema}
                connection={connection}
                filter={filter}
                onOpenTable={onOpenTable}
                onOpenData={onOpenData}
                onOpenSql={onOpenSql}
                onOverview={onOverview}
                onOpenEr={onOpenEr}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
