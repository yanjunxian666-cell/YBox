import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ChevronDown, ChevronRight, LoaderCircle, MoreHorizontal, Pencil, Plug, Trash2, Unplug } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../ui/Button";
import { ConnectionIcon } from "@/features/connections/ConnectionIcon";
import { RedisDbTree } from "@/features/redis/RedisDbTree";
import type { Profile, RedisInfo, Session } from "@/features/redis/redis-api";

const menuItem = "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-muted";
const detailLabel = "text-muted-foreground";
const detailValue = "min-w-0 truncate text-foreground";

function redisAddress(profile: Profile) {
  return `${profile.host}:${profile.port}`;
}

function RedisConnectionDetails({ profile, busy, onConnect }: {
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

export function RedisConnectionList({
  profiles,
  session,
  info,
  expanded,
  setExpanded,
  selectedId,
  connecting,
  onSelect,
  onConnect,
  onDisconnect,
  onEdit,
  onRemove,
  onOpenKey,
}: {
  profiles: Profile[];
  session?: Session;
  info?: RedisInfo;
  expanded: Set<string>;
  setExpanded: (key: string, open: boolean) => void;
  selectedId?: string;
  connecting: string | null;
  onSelect: (id: string) => void;
  onConnect: (profile: Profile) => void;
  onDisconnect: (profile: Profile) => void;
  onEdit: (profile: Profile) => void;
  onRemove: (profile: Profile) => void;
  onOpenKey: (key: string) => void;
}) {
  return (
    <>
      {profiles.map((profile) => {
        const connected = session?.profile.id === profile.id;
        const key = `redis:${profile.id}`;
        const rowExpanded = expanded.has(key);
        const rowSelected = selectedId === profile.id;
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
                  setExpanded(key, !rowExpanded);
                }}
                onDoubleClick={() => { if (!busy && !connected) onConnect(profile); }}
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
                onClick={() => onSelect(profile.id)}
                onDoubleClick={() => { if (!busy) onConnect(profile); }}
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
                      <Dropdown.Item onSelect={() => onDisconnect(profile)} className={menuItem}>
                        <Unplug className="size-3.5" />断开连接
                      </Dropdown.Item>
                    ) : (
                      <Dropdown.Item onSelect={() => onConnect(profile)} className={menuItem}>
                        <Plug className="size-3.5" />连接
                      </Dropdown.Item>
                    )}
                    <Dropdown.Item onSelect={() => onEdit(profile)} className={menuItem}>
                      <Pencil className="size-3.5" />编辑连接
                    </Dropdown.Item>
                    <Dropdown.Separator className="my-1 h-px bg-border" />
                    <Dropdown.Item onSelect={() => onRemove(profile)} className={cn(menuItem, "text-danger")}>
                      <Trash2 className="size-3.5" />删除连接
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            </div>
            {!connected && rowExpanded && (
              <RedisConnectionDetails profile={profile} busy={busy} onConnect={() => onConnect(profile)} />
            )}
            {connected && rowExpanded && session && (
              <RedisDbTree session={session} info={info} onOpenKey={onOpenKey} />
            )}
          </div>
        );
      })}
    </>
  );
}
