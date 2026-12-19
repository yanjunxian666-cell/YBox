import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, ChevronLeft, ChevronRight, Clock, Layers3, Pencil, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/Button";
import { Input, Textarea } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { cn } from "../lib/utils";
import { useRedisUi } from "../stores/redis";
import { command, parseCommand, readKey, ttlLabel, useRedisInfo, useRedisStatus, type Session } from "../components/redis/redis-api";

export function RedisPage({ profileId }: { profileId?: string } = {}) {
  const status = useRedisStatus();
  const session = status.data?.session;
  const [reconnectBusy, setReconnectBusy] = useState(false);

  async function reconnect() {
    const profile = status.data?.profiles.find((item) => item.id === profileId) ?? status.data?.profiles[0];
    if (!profile) return;
    setReconnectBusy(true);
    try {
      await invoke<Session | null>("redis_open", { profile, password: null, clear: false, test: false });
      await status.refetch();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setReconnectBusy(false);
    }
  }

  if (status.isLoading && !status.data) {
    return <div role="status" className="grid h-full place-items-center text-xs text-muted-foreground">正在读取 Redis 会话…</div>;
  }

  if (!session) {
    return (
      <div className="grid h-full min-h-0 flex-1 place-items-center overflow-auto p-6">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <div className="grid size-12 place-items-center rounded-2xl border border-border bg-panel-subtle text-rose-500">
            <Layers3 className="size-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">Redis 尚未连接</h3>
            <p className="mt-1 text-caption leading-5 text-muted-foreground">连接已断开或尚未建立，点击下方按钮重新连接。</p>
          </div>
          <Button variant="default" disabled={reconnectBusy || !status.data?.profiles.length} onClick={() => void reconnect()}>
            {reconnectBusy ? "正在连接…" : "连接 Redis"}
          </Button>
        </div>
      </div>
    );
  }

  return <RedisWorkspace key={session.profile.id} session={session} />;
}

function formatOutput(value: unknown) {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? "null";
}

function RedisWorkspace({ session }: { session: Session }) {
  const { token, profile } = session;
  const queryClient = useQueryClient();
  const selectedKey = useRedisUi((state) => state.selectedKey);
  const setSelectedKey = useRedisUi((state) => state.setSelectedKey);
  const pattern = useRedisUi((state) => state.pattern);
  const setPattern = useRedisUi((state) => state.setPattern);
  const [line, setLine] = useState("");
  const [lastCommand, setLastCommand] = useState("");
  const [output, setOutput] = useState("");
  const [executed, setExecuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [ttlOpen, setTtlOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const info = useRedisInfo(token);
  const redisInfo = info.data;
  const readonly = profile.readonly;

  const previousToken = useRef(token);
  useEffect(() => {
    if (previousToken.current === token) return;
    previousToken.current = token;
    setSelectedKey(null);
    setExecuted(false);
    setOutput("");
    setLastCommand("");
  }, [token, setSelectedKey]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["redis", token] });

  async function execute(fn: () => Promise<unknown>, done?: (value: unknown) => void, refreshAfter = true) {
    if (busy) return;
    setBusy(true);
    try {
      const value = await fn();
      done?.(value);
      if (refreshAfter) await refresh();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  }

  function runCommand() {
    if (busy || !line.trim()) return;
    setSelectedKey(null);
    setOutput("");
    setExecuted(false);
    setLastCommand(line);
    try {
      const args = parseCommand(line);
      const read = /^(PING|INFO|DBSIZE|GET|TTL|PTTL|TYPE|EXISTS|STRLEN|HLEN|LLEN|SCARD|ZCARD|XLEN|HGET|HEXISTS|LINDEX|SISMEMBER|ZSCORE|[HSZ]?SCAN|[LZX]RANGE)$/i.test(args[0]);
      void execute(() => command(token, ...args), (value) => {
        setOutput(formatOutput(value));
        setExecuted(true);
      }, !read);
    } catch (error) {
      toast.error(String(error));
    }
  }

  const runRef = useRef(runCommand);
  runRef.current = runCommand;
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "F5") return;
      event.preventDefault();
      runRef.current();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const badges = useMemo(() => [
    redisInfo?.version ? `v${redisInfo.version}` : undefined,
    redisInfo?.memory,
    redisInfo?.clients ? `${redisInfo.clients} 客户端` : undefined,
  ].filter((value): value is string => Boolean(value)), [redisInfo]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-panel">
      <div className="@container flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-2.5">
        <Button variant="default" size="sm" className="h-8 gap-1.5 rounded-lg px-3" onClick={runCommand} disabled={busy || !line.trim()}>
          <Play className="size-3.5 fill-current" />执行
        </Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setCreating(true)} disabled={readonly || busy}>
          <Plus className="size-3.5" />添加 Key
        </Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setRenaming(true)} disabled={selectedKey === null || readonly || busy}>
          <Pencil className="size-3.5" />重命名
        </Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setTtlOpen(true)} disabled={selectedKey === null || busy}>
          <Clock className="size-3.5" />TTL
        </Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setDeleting(true)} disabled={selectedKey === null || readonly || busy}>
          <Trash2 className="size-3.5" />删除
        </Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => void refresh()} disabled={busy}>
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />刷新
        </Button>
        <div className="ml-auto min-w-[120px] max-w-[220px] flex-1">
          <Input aria-label="键名匹配" placeholder="*" value={pattern} onChange={(event) => setPattern(event.target.value)} className="h-8 font-mono" />
        </div>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setFlushing(true)} disabled={readonly || busy}>清空库</Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => { setLine(""); setOutput(""); setLastCommand(""); setExecuted(false); }} disabled={busy}>清空命令</Button>
        <span className="hidden text-caption text-muted-foreground @min-[760px]:inline">F5 执行</span>
      </div>

      <div className="shrink-0 space-y-1.5 px-4 pt-3">
        <div className="flex items-center gap-1.5 text-caption">
          <span className="text-muted-foreground">命令</span>
          <span className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-micro font-semibold text-sky-600 dark:bg-sky-950 dark:text-sky-400">DB{profile.database}</span>
        </div>
        <Textarea
          aria-label="Redis 命令"
          spellCheck={false}
          className="min-h-[96px] resize-y font-mono db-value"
          value={line}
          onChange={(event) => setLine(event.target.value)}
          placeholder="输入 Redis 命令，例如 GET user:1"
          onKeyDown={(event) => {
            if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && event.key === "Enter")
              || (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey)) {
              event.preventDefault();
              runCommand();
            }
          }}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-4 pt-3 pb-4">
        <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
          <span className="text-caption text-muted-foreground">结果</span>
          <div className="flex flex-wrap items-center gap-1.5 text-micro">
            {badges.map((badge, index) => (
              <span
                key={badge}
                className={cn(
                  "rounded-md px-1.5 py-0.5 font-medium",
                  index === 0 ? "bg-sky-50 text-sky-600 dark:bg-sky-950 dark:text-sky-400" : "bg-muted text-muted-foreground",
                )}
              >
                {badge}
              </span>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-panel p-4">
          {selectedKey !== null ? (
            <Detail key={`${token}:${selectedKey}`} name={selectedKey} session={session} execute={execute} disabled={busy} />
          ) : executed ? (
            <pre className="whitespace-pre-wrap break-all font-mono db-value"><span className="text-muted-foreground">&gt; {lastCommand}{"\n"}</span>{output}</pre>
          ) : (
            <div className="grid h-full min-h-48 place-items-center text-center text-xs text-muted-foreground">点击添加 Key，或双击左侧 Key 查看并编辑</div>
          )}
        </div>
      </div>

      {creating && (
        <CreateKey
          token={token}
          disabled={busy}
          close={() => setCreating(false)}
          execute={execute}
          created={(name) => {
            setSelectedKey(name);
            setCreating(false);
            setPattern("*");
          }}
        />
      )}
      {renaming && selectedKey !== null && (
        <RenameKey
          token={token}
          name={selectedKey}
          disabled={busy}
          close={() => setRenaming(false)}
          execute={execute}
          renamed={(name) => { setSelectedKey(name); setRenaming(false); }}
        />
      )}
      {ttlOpen && selectedKey !== null && (
        <TtlDialog token={token} name={selectedKey} disabled={busy} close={() => setTtlOpen(false)} execute={execute} />
      )}
      {deleting && selectedKey !== null && (
        <Modal
          open
          title="删除 Redis 键"
          className="max-w-md"
          onOpenChange={() => { if (!busy) setDeleting(false); }}
          footer={<>
            <Button disabled={busy} onClick={() => setDeleting(false)}>取消</Button>
            <Button
              disabled={busy || readonly}
              variant="danger"
              onClick={() => void execute(() => command(token, "DEL", selectedKey), () => { setDeleting(false); setSelectedKey(null); })}
            >
              确认删除
            </Button>
          </>}
        >
          <div className="flex gap-3">
            <div className="h-fit rounded-lg bg-danger-soft p-2 text-danger"><AlertTriangle className="h-5 w-5" /></div>
            <div className="min-w-0 flex-1 space-y-2.5">
              <p className="text-xs leading-6 text-muted-foreground">删除后此键将从 Redis 中移除，且无法撤销。</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-caption">
                <dt className="text-muted-foreground">连接</dt>
                <dd className="truncate text-foreground">{profile.name} · DB {profile.database}</dd>
                <dt className="text-muted-foreground">键名</dt>
                <dd className="break-all font-mono text-foreground">{selectedKey || '""'}</dd>
              </dl>
            </div>
          </div>
        </Modal>
      )}
      {flushing && (
        <Modal
          open
          title="清空当前数据库"
          className="max-w-md"
          onOpenChange={() => { if (!busy) setFlushing(false); }}
          footer={<>
            <Button disabled={busy} onClick={() => setFlushing(false)}>取消</Button>
            <Button
              disabled={busy || readonly}
              variant="danger"
              onClick={() => void execute(() => command(token, "FLUSHDB"), () => {
                setFlushing(false);
                setSelectedKey(null);
                setExecuted(false);
                setOutput("");
                setLastCommand("");
              })}
            >
              清空 DB{profile.database}
            </Button>
          </>}
        >
          <div className="flex gap-3">
            <div className="h-fit rounded-lg bg-danger-soft p-2 text-danger"><AlertTriangle className="h-5 w-5" /></div>
            <div className="min-w-0 flex-1 space-y-2.5">
              <p className="text-xs leading-6 text-muted-foreground">将删除当前数据库中所有键，且无法撤销。只影响 DB{profile.database}。</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-caption">
                <dt className="text-muted-foreground">连接</dt>
                <dd className="truncate text-foreground">{profile.name}</dd>
                <dt className="text-muted-foreground">数据库</dt>
                <dd className="text-foreground">DB {profile.database}</dd>
              </dl>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function RenameKey({ token, name, disabled, close, execute, renamed }: {
  token: string;
  name: string;
  disabled: boolean;
  close: () => void;
  execute: (fn: () => Promise<unknown>, done?: (value: unknown) => void) => Promise<void>;
  renamed: (name: string) => void;
}) {
  const [next, setNext] = useState(name);
  const trimmed = next.trim();
  return (
    <Modal
      open
      title="重命名 Redis 键"
      className="max-w-md"
      onOpenChange={() => { if (!disabled) close(); }}
      footer={<>
        <Button disabled={disabled} onClick={close}>取消</Button>
        <Button
          variant="default"
          disabled={disabled || !trimmed || trimmed === name}
          onClick={() => void execute(() => command(token, "RENAME", name, trimmed), () => renamed(trimmed))}
        >
          重命名
        </Button>
      </>}
    >
      <div className="space-y-3 text-xs">
        <p className="break-all text-muted-foreground">原键名：<span className="font-mono text-foreground">{name || '""'}</span></p>
        <label className="block space-y-1.5">新键名
          <Input value={next} autoFocus className="font-mono" onChange={(event) => setNext(event.target.value)} />
        </label>
        <p className="text-caption text-muted-foreground">如果新键名已存在，重命名会被服务端拒绝。</p>
      </div>
    </Modal>
  );
}

function TtlDialog({ token, name, disabled, close, execute }: {
  token: string;
  name: string;
  disabled: boolean;
  close: () => void;
  execute: (fn: () => Promise<unknown>, done?: (value: unknown) => void) => Promise<void>;
}) {
  const [seconds, setSeconds] = useState("");
  return (
    <Modal
      open
      title="设置键过期时间"
      className="max-w-md"
      onOpenChange={() => { if (!disabled) close(); }}
      footer={<>
        <Button disabled={disabled} onClick={close}>取消</Button>
        <Button disabled={disabled} onClick={() => void execute(() => command(token, "PERSIST", name), close)}>移除过期</Button>
        <Button
          variant="default"
          disabled={disabled || !/^[1-9]\d*$/.test(seconds)}
          onClick={() => void execute(() => command(token, "EXPIRE", name, seconds), close)}
        >
          设置过期
        </Button>
      </>}
    >
      <div className="space-y-3 text-xs">
        <p className="break-all text-muted-foreground">键名：<span className="font-mono text-foreground">{name || '""'}</span></p>
        <label className="block space-y-1.5">过期秒数
          <Input aria-label="过期秒数" type="number" min={1} value={seconds} placeholder="例如 3600" className="font-mono" onChange={(event) => setSeconds(event.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

function CreateKey({ token, close, execute, created, disabled }: {
  token: string;
  close: () => void;
  execute: (fn: () => Promise<unknown>, done?: (value: unknown) => void) => Promise<void>;
  created: (key: string) => void;
  disabled: boolean;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState("string");
  const [field, setField] = useState("");
  const [value, setValue] = useState("");
  return (
    <Modal
      open
      onOpenChange={() => { if (!disabled) close(); }}
      title="新建 Redis 键"
      className="max-w-md"
      description="设置键名、数据类型与初始值。"
      footer={<>
        <Button disabled={disabled} onClick={close}>取消</Button>
        <Button
          variant="default"
          disabled={disabled || !name.trim() || (["hash", "zset", "stream"].includes(type) && !field.trim())}
          onClick={() => void execute(
            () => invoke("redis_create", { token, name, kind: type, field, value }),
            () => created(name),
          )}
        >
          创建
        </Button>
      </>}
    >
      <div className="space-y-3 text-xs">
        <label className="block space-y-1.5">键名<Input value={name} placeholder="例如 user:1" className="font-mono" onChange={(event) => setName(event.target.value)} /></label>
        <label className="block space-y-1.5">类型
          <select className="h-8 w-full rounded-lg border border-border bg-panel px-2 text-xs" value={type} onChange={(event) => setType(event.target.value)}>
            {["string", "hash", "list", "set", "zset", "stream"].map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        {["hash", "zset", "stream"].includes(type) && (
          <label className="block space-y-1.5">{type === "zset" ? "分数" : "字段"}
            <Input value={field} className="font-mono" onChange={(event) => setField(event.target.value)} />
          </label>
        )}
        <label className="block space-y-1.5">初始值<Textarea rows={4} value={value} className="font-mono" onChange={(event) => setValue(event.target.value)} /></label>
      </div>
    </Modal>
  );
}

function Expiry({ ttl, updated }: { ttl: number; updated: number }) {
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, ttl - Math.floor(Math.max(0, now - updated) / 1000));
  const ticking = remaining > 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return <span title="按上次读取的 TTL 估算，刷新可核对服务器状态">
    TTL · {ttl < 0 ? ttlLabel(ttl) : remaining ? ttlLabel(remaining) : "即将或已经过期，请刷新"}
  </span>;
}

function Detail({ name, session, execute, disabled }: {
  name: string;
  session: Session;
  execute: (fn: () => Promise<unknown>, done?: (value: unknown) => void) => Promise<void>;
  disabled: boolean;
}) {
  const [pages, setPages] = useState(["0"]);
  const [edit, setEdit] = useState<{ previous: string; value: string }>();
  const [seconds, setSeconds] = useState("");
  const { token, profile } = session;
  const detail = useQuery({
    queryKey: ["redis", token, "value", name, pages.at(-1)],
    queryFn: () => readKey(token, name, pages.at(-1)!),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const data = detail.data;
  const writable = !profile.readonly && !disabled && !detail.isFetching && !detail.isError && data && data.ttl !== -2;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-caption text-muted-foreground">键名</p>
          <h3 className="mt-0.5 break-all font-mono text-sm font-semibold">{name || '""'}</h3>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="刷新键值" title="刷新键值" onClick={() => void detail.refetch()}>
          <RefreshCw size={14} />
        </Button>
      </div>
      {detail.isLoading && <p role="status" className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-caption text-muted-foreground">正在读取…</p>}
      {detail.isError && <p role="alert" className="break-all rounded-lg border border-danger/20 bg-danger-soft px-3 py-2.5 text-caption text-danger">{String(detail.error)}</p>}
      {data && data.ttl === -2 && <p className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-caption text-muted-foreground">键已过期或不存在，请刷新键列表。</p>}
      {data && data.ttl !== -2 && <>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2.5">
          <strong className="rounded-md bg-primary-soft px-2 py-1 font-mono text-primary">{data.type}</strong>
          <Expiry key={detail.dataUpdatedAt} ttl={data.ttl} updated={detail.dataUpdatedAt} />
          {writable && <div className="ml-auto flex flex-wrap items-center gap-2">
            <Input aria-label="过期秒数" className="w-24 font-mono" type="number" min={1} value={seconds} placeholder="秒数" onChange={(event) => setSeconds(event.target.value)} />
            <Button size="sm" disabled={!/^[1-9]\d*$/.test(seconds)} onClick={() => void execute(() => command(token, "EXPIRE", name, seconds))}>设置过期</Button>
            {data.ttl >= 0 && <Button size="sm" onClick={() => void execute(() => command(token, "PERSIST", name))}>移除过期</Button>}
          </div>}
        </div>
        {typeof data.value === "string" ? (
          <div className="space-y-2">
            <Textarea
              className="min-h-48 font-mono db-value"
              aria-label="字符串值"
              spellCheck={false}
              readOnly={!writable}
              value={edit?.value ?? data.value}
              onChange={(event) => setEdit({ previous: edit?.previous ?? String(data.value), value: event.target.value })}
            />
            {edit && <div className="flex gap-2">
              <Button
                disabled={!writable}
                variant="default"
                onClick={() => void execute(() => invoke("redis_replace", { token, key: name, ...edit }), () => setEdit(undefined))}
              >
                保存值
              </Button>
              <Button onClick={() => setEdit(undefined)}>放弃修改</Button>
            </div>}
          </div>
        ) : data.value != null && <>
          <Collection
            key={data.type + ":" + pages.at(-1)}
            kind={data.type}
            name={name}
            offset={Number(pages.at(-1))}
            entries={data.value as Entry[]}
            readonly={profile.readonly}
            disabled={!writable}
            run={(change, done) => execute(() => invoke("redis_member", { token, key: name, kind: data.type, change }), done)}
          />
          <Pager pages={pages} next={data.next} change={setPages} />
        </>}
      </>}
    </div>
  );
}

function Pager({ pages, next, change }: { pages: string[]; next?: string; change: (value: string[]) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 text-caption text-muted-foreground">
      <Button size="icon-sm" aria-label="上一批" disabled={pages.length < 2} onClick={() => change(pages.slice(0, -1))}><ChevronLeft size={14} /></Button>
      <span>第 {pages.length} 批</span>
      <Button size="icon-sm" aria-label="下一批" disabled={!next || next === "0"} onClick={() => next && change([...pages, next])}><ChevronRight size={14} /></Button>
    </div>
  );
}

type Entry = string | [string, string | string[]];
type Draft = { action: "add" | "edit" | "remove"; field: string; value: string; previous: string };

function Collection({ kind, name, entries, offset, readonly, disabled, run }: {
  kind: string;
  name: string;
  entries: Entry[];
  offset: number;
  readonly: boolean;
  disabled: boolean;
  run: (change: Draft, done: () => void) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>();
  const remove = draft?.action === "remove";
  const fieldLabel = ({ hash: "字段", zset: "成员", stream: remove ? "消息 ID" : "字段", list: "下标" } as Record<string, string>)[kind];
  const fieldRequired = Boolean(fieldLabel) && !(kind === "list" && draft?.action === "add");
  return <>
    {!readonly && <Button size="sm" disabled={disabled} onClick={() => setDraft({ action: "add", field: "", value: "", previous: "" })}>
      <Plus size={13} />{kind === "list" || kind === "stream" ? "追加记录" : "添加成员"}
    </Button>}
    <div className="divide-y divide-border rounded-lg border border-border">
      {!entries.length && <p className="p-3 text-muted-foreground">本批无数据</p>}
      {entries.map((entry, index) => {
        const [field, raw] = typeof entry === "string" ? [kind === "list" ? String(offset + index) : entry, entry] : entry;
        const value = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
        return <div key={index} className="flex items-start gap-2 p-2">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono db-value">
            {kind !== "set" && <div className="mb-1 font-semibold text-muted-foreground">{field || '""'}</div>}
            {kind === "zset" && "分数 "}{value || '""'}
          </div>
          {!readonly && <>
            {kind !== "set" && kind !== "stream" && <Button size="icon-sm" variant="ghost" aria-label="编辑成员"
              disabled={disabled} onClick={() => setDraft({ action: "edit", field, value, previous: value })}><Pencil size={13} /></Button>}
            {kind !== "list" && <Button size="icon-sm" variant="danger-ghost" aria-label="删除成员"
              disabled={disabled} onClick={() => setDraft({ action: "remove", field, value: "", previous: kind === "hash" || kind === "zset" ? value : "" })}><Trash2 size={13} /></Button>}
          </>}
        </div>;
      })}
    </div>
    {draft && <Modal open title={remove ? "删除成员" : draft.action === "add" ? "添加记录" : "编辑成员"}
      onOpenChange={() => { if (!disabled) setDraft(undefined); }} className="max-w-md"
      footer={<><Button disabled={disabled} onClick={() => setDraft(undefined)}>取消</Button>
        <Button variant={remove ? "danger" : "default"}
          disabled={disabled || (!remove && ((fieldRequired && !draft.field.trim()) || (kind === "zset" && !draft.value.trim())))}
          onClick={() => void run(draft, () => setDraft(undefined))}>{remove ? "确认删除" : "保存成员"}</Button></>}>
      <div className="space-y-3 break-all text-xs">
        <strong>{name}</strong>
        {remove ? <p className="whitespace-pre-wrap">确认删除 {fieldLabel ?? "成员"}「{draft.field}」？此操作无法撤销。</p> : <>
          {fieldLabel && !(kind === "list" && draft.action === "add") && <label className="block space-y-1.5">{fieldLabel}
            <Textarea rows={1} readOnly={draft.action === "edit"} value={draft.field} onChange={(event) => setDraft({ ...draft, field: event.target.value })} />
          </label>}
          <label className="block space-y-1.5">{kind === "zset" ? "分数" : "成员值"}
            <Textarea rows={4} value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
          </label>
          {draft.action === "add" && ["hash", "zset"].includes(kind) && <p>已有字段或成员不会被覆盖，请通过编辑修改。</p>}
        </>}
      </div>
    </Modal>}
  </>;
}
