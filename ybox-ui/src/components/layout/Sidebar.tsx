import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import { api, isTauri } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import type { SavedConnection } from "@/types/domain";
import { cn } from "@/lib/utils";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { ConnectionIcon, type ConnectionTone } from "@/features/connections/ConnectionIcon";
import { ConnectionContextMenu } from "./ConnectionContextMenu";
import { DatabaseTree } from "./DatabaseTree";
import { redisKey, useRedisInfo, useRedisStatus, type Profile } from "@/features/redis/redis-api";
import { RedisDbTree } from "@/features/redis/RedisDbTree";

export interface ConnectionSelection {
  kind: "sql" | "redis";
  id: string;
}

const databaseLabels: Record<SavedConnection["database_type"], string> = {
  mysql: "MySQL",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
};

const menuItem = "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-muted";

function sqlAddress(connection: SavedConnection) {
  if (connection.database_type === "sqlite") {
    return connection.database.split(/[\\/]/).pop() || connection.database || "SQLite";
  }
  return `${connection.host || "localhost"}:${connection.port ?? ""}`;
}

function redisAddress(profile: Profile) {
  return `${profile.host}:${profile.port}`;
}

const detailLabel = "text-muted-foreground";
const detailValue = "min-w-0 truncate text-foreground";

function SqlConnectionDetails({
  connection,
  busy,
  onConnect,
}: {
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

function RedisConnectionDetails({
  profile,
  busy,
  onConnect,
}: {
  profile: Profile;
  busy: boolean;
  onConnect: () => void;
}) {
  return (
    <div className="mx-1.5 mb-1.5 space-y-2 rounded-lg border border-border bg-panel-subtle px-2.5 py-2 text-caption">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <dt className={detailLabel}>类型</dt>
        <dd className={detailValue}>Redis</dd>
        <dt className={detailLabel}>地址</dt>
        <dd className={detailValue}>{redisAddress(profile)}</dd>
        <dt className={detailLabel}>数据库</dt>
        <dd className={detailValue}>DB {profile.database}{profile.tls ? " · TLS" : ""}</dd>
        <dt className={detailLabel}>用户名</dt>
        <dd className={detailValue}>{profile.username || "未填写"}</dd>
        <dt className={detailLabel}>密码</dt>
        <dd className={detailValue}>{profile.hasPassword ? "已保存" : "未保存"}</dd>
        {profile.readonly && (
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

export function Sidebar({
  width,
  selected,
  onSelect,
  onNewConnection,
  onOpenSqlConnection,
  onOpenRedisConnection,
  onEditSql,
  onEditRedis,
  onDisconnectRedis,
  onRedisRemoved,
  onOpenRedisKey,
  onCreateTable,
  onOpenTable,
  onOpenData,
  onOpenSql,
  onOverview,
  onOpenEr,
}: {
  width: number;
  selected: ConnectionSelection | null;
  onSelect: (selection: ConnectionSelection) => void;
  onNewConnection: () => void;
  onOpenSqlConnection: (connection: SavedConnection) => Promise<void>;
  onOpenRedisConnection: (profile: Profile) => Promise<void>;
  onEditSql: (connection: SavedConnection) => void;
  onEditRedis: (profile: Profile) => void;
  onDisconnectRedis: (profile: Profile) => Promise<void>;
  onRedisRemoved: (id: string) => void;
  onOpenRedisKey: (key: string) => void;
  onCreateTable: () => void;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenSql: () => void;
  onOverview: () => void;
  onOpenEr: () => void;
}) {
  const queryClient = useQueryClient();
  const activeConnectionId = useWorkspace((state) => state.activeConnectionId);
  const database = useWorkspace((state) => state.database);
  const schema = useWorkspace((state) => state.schema);
  const setConnection = useWorkspace((state) => state.setConnection);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [connecting, setConnecting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Profile | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const { data: connections = [], isLoading } = useQuery({ queryKey: ["connections"], queryFn: api.listConnections, enabled: isTauri() });
  const { data: sessions = [] } = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 15000, enabled: isTauri() });
  const redisStatus = useRedisStatus();
  const profiles = redisStatus.data?.profiles ?? [];
  const redisSession = redisStatus.data?.session;
  const info = useRedisInfo(redisSession?.token);

  const connectedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const session of sessions) {
      if (connections.some((connection) => connection.id === session.connection_id)) keys.add(`sql:${session.connection_id}`);
    }
    if (redisSession && profiles.some((profile) => profile.id === redisSession.profile.id)) {
      keys.add(`redis:${redisSession.profile.id}`);
    }
    return keys;
  }, [connections, profiles, redisSession, sessions]);

  const previousConnected = useRef<Set<string>>(new Set());
  useEffect(() => {
    const added = [...connectedKeys].filter((key) => !previousConnected.current.has(key));
    if (added.length) setExpanded((current) => new Set([...current, ...added]));
    previousConnected.current = connectedKeys;
  }, [connectedKeys]);

  const term = filter.trim().toLowerCase();
  const visibleConnections = useMemo(() => {
    if (!term) return connections;
    return connections.filter((connection) =>
      [connection.name, connection.host, connection.database, connection.database_type, databaseLabels[connection.database_type]]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term)),
    );
  }, [connections, term]);
  const visibleProfiles = useMemo(() => {
    if (!term) return profiles;
    return profiles.filter((profile) =>
      [profile.name, profile.host, String(profile.port), "redis"].some((value) => value.toLowerCase().includes(term)),
    );
  }, [profiles, term]);

  const connectedCount = connections.filter((connection) => sessions.some((session) => session.connection_id === connection.id)).length
    + (redisSession ? 1 : 0);
  const total = connections.length + profiles.length;

  const setRowExpanded = (key: string, open: boolean) => {
    setExpanded((current) => {
      if (current.has(key) === open) return current;
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["connections"] }),
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["databases"] }),
        queryClient.invalidateQueries({ queryKey: redisKey }),
        queryClient.invalidateQueries({ queryKey: ["redis"] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const connectSql = async (connection: SavedConnection) => {
    const key = `sql:${connection.id}`;
    setConnecting(key);
    try {
      await onOpenSqlConnection(connection);
      setRowExpanded(key, true);
    } catch {
      // 连接失败已在 AppShell 中提示。
    } finally {
      setConnecting(null);
    }
  };

  const connectRedis = async (profile: Profile) => {
    const key = `redis:${profile.id}`;
    setConnecting(key);
    try {
      await onOpenRedisConnection(profile);
      setRowExpanded(key, true);
    } catch {
      // 连接失败已在 AppShell 中提示。
    } finally {
      setConnecting(null);
    }
  };

  const disconnectSql = async (connection: SavedConnection) => {
    try {
      await api.disconnect(connection.id);
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (activeConnectionId === connection.id) setConnection(null);
      toast.success(`已断开 ${connection.name}`);
    } catch (reason) {
      toast.error("断开失败", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const refreshSql = async (connection: SavedConnection) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["databases", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["tables", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["schemas", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["overview", connection.id] }),
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", connection.id] }),
    ]);
    toast.success("数据库结构已刷新");
  };

  const removeRedis = async () => {
    if (!removing) return;
    setRemovingBusy(true);
    try {
      await invoke("redis_remove", { id: removing.id });
      await queryClient.invalidateQueries({ queryKey: redisKey });
      onRedisRemoved(removing.id);
      toast.success(`已删除 ${removing.name}`);
      setRemoving(null);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setRemovingBusy(false);
    }
  };

  return (
    <aside
      id="workspace-sidebar"
      aria-label="数据库连接"
      style={{ width: `var(--preview-width, ${width}px)` }}
      className="flex h-full shrink-0 flex-col border-r border-border bg-panel"
    >
      <div className="flex shrink-0 items-center gap-1 px-3 pt-3 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            aria-label="搜索连接"
            placeholder="搜索连接"
            className="h-8 w-full rounded-lg border border-border bg-panel pr-2 pl-8 text-xs placeholder:text-muted-foreground hover:border-border-strong focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/15"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void refreshAll()}
          disabled={refreshing}
          aria-label="刷新连接"
          title="刷新连接"
        >
          <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={onNewConnection}
          className="h-8 shrink-0 gap-1 border-transparent bg-muted/80 px-2.5 hover:bg-muted"
        >
          <Plus className="size-3.5" />新建
        </Button>
      </div>

      <div className="flex shrink-0 items-center justify-between px-4 pb-2 text-caption">
        <span className="font-semibold text-foreground">数据库连接 · {total}</span>
        <span className="text-muted-foreground">已连接 {connectedCount}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
        {isLoading && (
          <p role="status" className="flex items-center gap-2 px-2 py-3 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />加载连接…
          </p>
        )}
        {redisStatus.isError && (
          <div role="alert" className="mx-1 mb-1 rounded-md border border-danger/20 bg-danger-soft px-2.5 py-2 text-caption text-danger">
            <p className="break-words">无法读取 Redis 连接：{String(redisStatus.error)}</p>
            <button type="button" onClick={() => void redisStatus.refetch()} className="mt-1 font-medium underline">重试</button>
          </div>
        )}
        {!isLoading && !connections.length && !profiles.length && (
          <p className="px-2 py-4 text-center text-caption leading-5 text-muted-foreground">暂无保存的连接，点击右上角“新建”。</p>
        )}
        {!isLoading && (connections.length > 0 || profiles.length > 0) && visibleConnections.length === 0 && visibleProfiles.length === 0 && (
          <p className="px-2 py-4 text-center text-caption text-muted-foreground">没有匹配的连接</p>
        )}

        {visibleConnections.map((connection) => {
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
                    setRowExpanded(key, !rowExpanded);
                  }}
                  onDoubleClick={() => { if (!busy && !connected) void connectSql(connection); }}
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
                  onDoubleClick={() => { if (!busy) void connectSql(connection); }}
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
                  onConnect={() => connectSql(connection)}
                  onDisconnect={() => disconnectSql(connection)}
                  onEdit={() => onEditSql(connection)}
                  onRefresh={() => refreshSql(connection)}
                  onCreateTable={onCreateTable}
                  onDeleted={(id) => {
                    if (activeConnectionId === id) setConnection(null);
                  }}
                />
              </div>
              {!connected && rowExpanded && (
                <SqlConnectionDetails connection={connection} busy={busy} onConnect={() => void connectSql(connection)} />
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

        {visibleProfiles.map((profile) => {
          const connected = redisSession?.profile.id === profile.id;
          const key = `redis:${profile.id}`;
          const rowExpanded = expanded.has(key);
          const rowSelected = selected?.kind === "redis" && selected.id === profile.id;
          const busy = connecting === key;
          return (
            <div
              key={profile.id}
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
                    setRowExpanded(key, !rowExpanded);
                  }}
                  onDoubleClick={() => { if (!busy && !connected) void connectRedis(profile); }}
                  disabled={busy}
                  aria-label={`${rowExpanded ? "收起" : "展开"} ${profile.name}`}
                  aria-expanded={rowExpanded}
                  title={connected ? (rowExpanded ? "收起" : "展开") : `${rowExpanded ? "收起" : "展开"} · 双击连接`}
                  className="grid h-7 w-5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : rowExpanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => onSelect({ kind: "redis", id: profile.id })}
                  onDoubleClick={() => { if (!busy) void connectRedis(profile); }}
                  aria-current={rowSelected || undefined}
                  title={connected ? `${profile.name} · 已连接 · 单击查看，双击打开` : `${profile.name} · 未连接 · 单击查看，双击连接`}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 text-left"
                >
                  <ConnectionIcon type="redis" connected={connected} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium leading-4">{profile.name}</span>
                      {profile.readonly && <span className="shrink-0 rounded bg-warning-soft px-1 py-0.5 text-micro text-warning">只读</span>}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-caption leading-4 text-muted-foreground">{redisAddress(profile)}</span>
                  </span>
                </button>
                <Dropdown.Root>
                  <Dropdown.Trigger asChild>
                    <button
                      type="button"
                      aria-label={`${profile.name} 操作`}
                      title="连接操作"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                    >
                      <MoreHorizontal className="size-4" />
                    </button>
                  </Dropdown.Trigger>
                  <Dropdown.Portal>
                    <Dropdown.Content align="start" sideOffset={4} className="z-[80] min-w-44 rounded-lg border border-border bg-panel p-1 shadow-xl">
                      {connected ? (
                        <Dropdown.Item onSelect={() => void onDisconnectRedis(profile)} className={menuItem}>
                          <Unplug className="size-3.5" />断开连接
                        </Dropdown.Item>
                      ) : (
                        <Dropdown.Item onSelect={() => void connectRedis(profile)} className={menuItem}>
                          <Plug className="size-3.5" />连接
                        </Dropdown.Item>
                      )}
                      <Dropdown.Item onSelect={() => onEditRedis(profile)} className={menuItem}>
                        <Pencil className="size-3.5" />编辑连接
                      </Dropdown.Item>
                      <Dropdown.Separator className="my-1 h-px bg-border" />
                      <Dropdown.Item onSelect={() => setRemoving(profile)} className={cn(menuItem, "text-danger")}>
                        <Trash2 className="size-3.5" />删除连接
                      </Dropdown.Item>
                    </Dropdown.Content>
                  </Dropdown.Portal>
                </Dropdown.Root>
              </div>
              {!connected && rowExpanded && (
                <RedisConnectionDetails profile={profile} busy={busy} onConnect={() => void connectRedis(profile)} />
              )}
              {connected && rowExpanded && redisSession && (
                <RedisDbTree session={redisSession} info={info.data} onOpenKey={onOpenRedisKey} />
              )}
            </div>
          );
        })}
      </div>

      {removing && (
        <Modal
          open
          className="max-w-md"
          title="删除 Redis 连接"
          onOpenChange={() => { if (!removingBusy) setRemoving(null); }}
          footer={<>
            <Button disabled={removingBusy} onClick={() => setRemoving(null)}>取消</Button>
            <Button variant="danger" disabled={removingBusy} onClick={() => void removeRedis()}>{removingBusy ? "处理中…" : "删除连接"}</Button>
          </>}
        >
          <div className="flex gap-3">
            <div className="h-fit rounded-lg bg-danger-soft p-2 text-danger"><AlertTriangle className="h-5 w-5" /></div>
            <div className="min-w-0 flex-1 space-y-2.5">
              <p className="text-xs leading-6 text-muted-foreground">删除“{removing.name}”的本地配置和凭据，不删除服务器数据。</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-caption">
                <dt className="text-muted-foreground">地址</dt>
                <dd className="break-all font-mono text-foreground">{removing.host}:{removing.port}</dd>
                <dt className="text-muted-foreground">数据库</dt>
                <dd className="text-foreground">DB {removing.database}{removing.tls ? " · TLS" : ""}{removing.readonly ? " · 只读" : ""}</dd>
              </dl>
            </div>
          </div>
        </Modal>
      )}
    </aside>
  );
}
