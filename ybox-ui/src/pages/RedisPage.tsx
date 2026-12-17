import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, ChevronLeft, ChevronRight, Layers3, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { RedisDialog } from "../components/redis/RedisDialog";
import { command, findKeys, parseCommand, readKey, ttlLabel, useRedisStatus, type Profile, type Session } from "../components/redis/redis-api";
import { Button } from "../components/ui/Button";
import { Input, Select, Textarea } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { cn } from "../lib/utils";

export function RedisPage() {
  const status = useRedisStatus();
  const session = status.data?.session;
  const profiles = status.data?.profiles ?? [];
  const [editor, setEditor] = useState<Profile | "new">();
  const [remove, setRemove] = useState<Profile>();
  const [busy, setBusy] = useState(false);
  async function change(name: string, params: Record<string, unknown>) {
    setBusy(true);
    try {
      await invoke(name, params);
      setRemove(undefined);
    } catch (error) { toast.error(String(error)); }
    finally { await status.refetch(); setBusy(false); }
  }
  return <div className="flex h-full min-h-0 flex-col bg-panel text-xs">
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside aria-label="Redis 连接" className="flex w-60 shrink-0 flex-col border-r border-border bg-panel">
        <div className="flex min-h-12 shrink-0 items-center justify-between gap-1 px-2.5 py-1.5">
          <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
            <Layers3 className="size-3.5 shrink-0 text-red-500" />Redis 连接
          </h2>
          <Button variant="ghost" size="icon-sm" onClick={() => setEditor("new")} disabled={busy} title="新建 Redis 连接" aria-label="新建连接">
            <Plus className="size-4" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {status.isLoading && <p role="status" className="px-2 py-3 text-[11px] text-muted-foreground">正在读取已保存的连接…</p>}
          {!status.isLoading && !profiles.length && <p className="px-2 py-3 text-[11px] leading-5 text-muted-foreground">暂无已保存的 Redis 连接。</p>}
          {profiles.map(p => {
            const active = session?.profile.id === p.id;
            return <div key={p.id} className={cn("group flex items-center gap-0.5 rounded-lg border px-1 py-1 transition-colors", active ? "border-primary/30 bg-primary-soft" : "border-transparent hover:bg-muted")}>
              <button type="button" disabled={busy} title={p.host + ":" + p.port} aria-current={active || undefined}
                className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left"
                onClick={() => void change("redis_open", { profile: p, password: null, clear: false, test: false })}>
                <span className="flex items-center gap-1.5">
                  <span className={cn("size-1.5 shrink-0 rounded-full", active ? "bg-primary" : "bg-muted-foreground/40")} aria-hidden="true" />
                  <span className="truncate font-medium">{p.name}</span>
                </span>
                <span className="mt-0.5 block truncate pl-3 font-mono text-[10px] text-muted-foreground">{p.host}:{p.port} · DB {p.database}</span>
              </button>
              <Button disabled={busy} variant="ghost" size="icon-sm" aria-label={"编辑 " + p.name} title="编辑连接" onClick={() => setEditor(p)}><Pencil size={13} /></Button>
              <Button disabled={busy} variant="danger-ghost" size="icon-sm" aria-label={"删除 " + p.name} title="删除连接" onClick={() => setRemove(p)}><Trash2 size={13} /></Button>
            </div>;
          })}
        </div>
      </aside>

      <section aria-label="Redis 工作区" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="@container flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-panel px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5 text-xs">
            <Layers3 className="size-3.5 shrink-0 text-muted-foreground" />
            {session ? <>
              <span className="truncate font-semibold">{session.profile.name}</span>
              <span className="hidden truncate font-mono text-[11px] text-muted-foreground @min-[560px]:inline">{session.profile.host}:{session.profile.port} · DB {session.profile.database}</span>
              {session.profile.tls && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">TLS</span>}
              {session.profile.readonly && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">只读</span>}
            </> : <span className="font-semibold text-muted-foreground">Redis 工作区</span>}
          </div>
          {session && <Button size="sm" disabled={busy} onClick={() => void change("redis_disconnect", { token: session.token })}>断开连接</Button>}
        </header>
        {status.isError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/20 bg-danger-soft px-4 py-2.5 text-xs text-danger">
            <span className="min-w-0 break-words">{String(status.error)}</span>
            <Button size="sm" onClick={() => void status.refetch()}>重试</Button>
          </div>
        )}
        {session ? (
          <Browser key={session.token} session={session} switching={busy} select={database => void change("redis_select", { token: session.token, database })} />
        ) : (
          <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-6">
            <div className="flex max-w-sm flex-col items-center gap-3 text-center">
              <div className="grid size-12 place-items-center rounded-2xl border border-border bg-panel-subtle text-muted-foreground">
                <Layers3 className="size-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold">{busy ? "正在连接…" : "连接 Redis"}</h3>
                <p className="mt-1 text-[11px] leading-5 text-muted-foreground">从左侧选择已保存的 Redis 连接，或新建连接后浏览键值、执行命令。</p>
              </div>
              <Button disabled={busy} variant="default" onClick={() => setEditor("new")}><Plus size={13} />添加 Redis 连接</Button>
            </div>
          </div>
        )}
      </section>
    </div>

    {editor && <RedisDialog initial={editor === "new" ? undefined : editor} close={() => setEditor(undefined)} connected={() => undefined} />}
    {remove && <Modal open className="max-w-md" title="删除 Redis 连接" onOpenChange={() => { if (!busy) setRemove(undefined); }}
      footer={<>
        <Button disabled={busy} onClick={() => setRemove(undefined)}>取消</Button>
        <Button variant="danger" disabled={busy} onClick={() => void change("redis_remove", { id: remove.id })}>{busy ? "处理中…" : "删除连接"}</Button>
      </>}>
      <div className="flex gap-3">
        <div className="h-fit rounded-lg bg-danger-soft p-2 text-danger"><AlertTriangle className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1 space-y-2.5">
          <p className="text-xs leading-6 text-muted-foreground">删除“{remove.name}”的本地配置和凭据，不删除服务器数据。</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-[11px]">
            <dt className="text-muted-foreground">地址</dt>
            <dd className="break-all font-mono text-foreground">{remove.host}:{remove.port}</dd>
            <dt className="text-muted-foreground">数据库</dt>
            <dd className="text-foreground">DB {remove.database}{remove.tls ? " · TLS" : ""}{remove.readonly ? " · 只读" : ""}</dd>
          </dl>
        </div>
      </div>
    </Modal>}
  </div>;
}

function Pager({ pages, next, change }: { pages: string[]; next?: string; change: (value: string[]) => void }) {
  return <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
    <Button size="icon-sm" aria-label="上一批" disabled={pages.length < 2} onClick={() => change(pages.slice(0, -1))}><ChevronLeft size={14} /></Button>
    <span>第 {pages.length} 批</span>
    <Button size="icon-sm" aria-label="下一批" disabled={!next || next === "0"} onClick={() => next && change([...pages, next])}><ChevronRight size={14} /></Button>
  </div>;
}

function Browser({ session, select, switching }: { session: Session; select: (db: number) => void; switching: boolean }) {
  const { token, profile } = session;
  const client = useQueryClient();
  const [db, setDb] = useState(String(profile.database));
  const [term, setTerm] = useState("");
  const [pattern, setPattern] = useState("*");
  const [pages, setPages] = useState(["0"]);
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [line, setLine] = useState("");
  const [lastCommand, setLastCommand] = useState("");
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const settings = { retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false } as const;
  const keys = useQuery({ ...settings, queryKey: ["redis", token, "keys", pattern, pages.at(-1)],
    queryFn: ({ signal }) => findKeys(token, pattern, pages.at(-1)!, signal) });
  const size = useQuery({ ...settings, queryKey: ["redis", token, "size"], queryFn: () => command(token, "DBSIZE") });
  const refresh = () => client.invalidateQueries({ queryKey: ["redis", token] });
  async function execute(fn: () => Promise<unknown>, done?: (value: unknown) => void, refreshAfter = true) {
    if (busy || switching) return;
    setBusy(true);
    try {
      const value = await fn();
      done?.(value);
      if (refreshAfter) await refresh();
    } catch (e) { toast.error(String(e)); }
    finally { setBusy(false); }
  }
  return <div className="flex min-h-0 min-w-0 flex-1">
    <aside aria-label="Redis 键" className="flex w-[300px] min-w-[220px] max-w-[42%] shrink-0 flex-col gap-2.5 border-r border-border bg-panel p-3">
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (db) select(Number(db)); }}>
        <label htmlFor="redis-db-number" className="shrink-0 text-[11px] font-medium text-muted-foreground">DB</label>
        <Input id="redis-db-number" aria-label="数据库编号" type="number" min={0} max={65535} required className="font-mono" value={db} onChange={e => setDb(e.target.value)} />
        <Button type="submit" disabled={busy || switching || db === String(profile.database)}>切换</Button>
      </form>
      <div className="flex items-center gap-1">
        <div className="mr-auto min-w-0">
          <h3 className="text-xs font-semibold">键列表</h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">总键数 {size.data ?? "—"}</p>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="刷新键" title="刷新键列表" onClick={() => void refresh()}><RefreshCw size={14} /></Button>
        <Button size="sm" disabled={profile.readonly || busy || switching} onClick={() => setCreating(true)}><Plus size={13} />新建键</Button>
      </div>
      <form className="flex gap-1.5" onSubmit={e => { e.preventDefault(); if ((term || "*") === pattern && pages.length === 1) void keys.refetch();
        setPattern(term || "*"); setPages(["0"]); setSelected(undefined); }}>
        <Input aria-label="键名匹配" placeholder="完整键名或 user:*" value={term} onChange={e => setTerm(e.target.value)} />
        <Button type="submit">搜索</Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-panel-subtle/40 p-1">
        {keys.data?.[2] && <p className="px-2 py-2 text-[11px] text-muted-foreground">本批跳过 {keys.data[2]} 个二进制键名</p>}
        {!keys.isFetching && keys.data && <p className="px-2 py-2 text-[11px] text-muted-foreground">本批匹配 {new Set(keys.data[1]).size} 个键</p>}
        {keys.isFetching && <p role="status" className="px-2 py-2 text-[11px] text-muted-foreground">扫描中…</p>}
        {keys.isError && <p className="break-all px-2 py-2 text-[11px] text-danger">{String(keys.error)}</p>}
        {keys.data?.[1].length === 0 && <p className="px-2 py-2 text-[11px] text-muted-foreground">{keys.data[0] === "0" ? "本批无匹配键" : "本批无匹配键，请继续下一批"}</p>}
        {Array.from(new Set(keys.data?.[1])).map(k => <button key={k} type="button" title={k} onClick={() => setSelected(k)} aria-current={selected === k || undefined}
          className={cn("block w-full truncate rounded-md px-2 py-2 text-left font-mono text-[11px] transition-colors hover:bg-muted", selected === k ? "bg-primary-soft font-semibold text-primary" : "text-foreground")}>{k || '""'}</button>)}
      </div>
      <Pager pages={pages} next={keys.data?.[0]} change={setPages} />
    </aside>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {selected === undefined
          ? <div className="grid h-full min-h-48 place-items-center rounded-xl border border-dashed border-border bg-panel-subtle/40 p-6 text-center text-[11px] leading-5 text-muted-foreground">选择左侧键查看内容与过期时间</div>
          : <Detail key={selected} name={selected} session={session} execute={execute} disabled={busy || switching} removed={() => setSelected(undefined)} />}
      </div>
      <form className="shrink-0 space-y-2 border-t border-border bg-panel-subtle/60 p-3" onSubmit={e => {
        e.preventDefault();
        setOutput("");
        setLastCommand(line);
        try {
          const args = parseCommand(line);
          const read = /^(PING|DBSIZE|GET|TTL|PTTL|TYPE|EXISTS|STRLEN|HLEN|LLEN|SCARD|ZCARD|XLEN|HGET|HEXISTS|LINDEX|SISMEMBER|ZSCORE|[HSZ]?SCAN|[LZX]RANGE)$/i.test(args[0]);
          void execute(() => command(token, ...args), value => setOutput(JSON.stringify(value, null, 2)), !read);
        } catch (error) { toast.error(String(error)); }
      }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-xs font-semibold">Redis 命令行</strong>
          <span className="text-[11px] text-muted-foreground">{profile.readonly ? "只读模式" : "写命令立即生效"} · 支持引号和转义</span>
        </div>
        <div className="flex gap-2">
          <Input aria-label="Redis 命令" spellCheck={false} className="font-mono" value={line} onChange={e => setLine(e.target.value)} placeholder='例如 TTL "user:1"' />
          <Button type="submit" variant="default" disabled={busy || switching || !line.trim()}>执行</Button>
        </div>
        {output && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-panel p-2.5 font-mono text-[11px]"><span className="text-muted-foreground">&gt; {lastCommand}{"\n"}</span>{output}</pre>}
      </form>
    </div>
    {creating && <CreateKey token={token} disabled={busy} close={() => setCreating(false)} execute={execute} created={name => {
      setSelected(name); setCreating(false); setTerm(""); setPattern("*"); setPages(["0"]);
    }} />}
  </div>;
}

type Execute = (fn: () => Promise<unknown>, done?: (value: unknown) => void) => Promise<void>;

function CreateKey({ token, close, execute, created, disabled }: { token: string; close: () => void; execute: Execute; created: (key: string) => void; disabled: boolean }) {
  const [name, setName] = useState("");
  const [type, setType] = useState("string");
  const [field, setField] = useState("");
  const [value, setValue] = useState("");
  return <Modal open onOpenChange={() => { if (!disabled) close(); }} title="新建 Redis 键" className="max-w-md" description="设置键名、数据类型与初始值。"
    footer={<><Button disabled={disabled} onClick={close}>取消</Button>
      <Button variant="default" disabled={disabled || !name.trim() || (["hash", "zset", "stream"].includes(type) && !field.trim())} onClick={() => void execute(
        () => invoke("redis_create", { token, name, kind: type, field, value }), () => created(name))}>创建</Button></>}>
    <div className="space-y-3 text-xs">
      <label className="block space-y-1.5">键名<Input value={name} placeholder="例如 user:1" className="font-mono" onChange={e => setName(e.target.value)} /></label>
      <label className="block space-y-1.5">类型<Select value={type} onChange={e => setType(e.target.value)}>
        {["string", "hash", "list", "set", "zset", "stream"].map(t => <option key={t}>{t}</option>)}</Select></label>
      {["hash", "zset", "stream"].includes(type) && <label className="block space-y-1.5">{type === "zset" ? "分数" : "字段"}<Input value={field} className="font-mono" onChange={e => setField(e.target.value)} /></label>}
      <label className="block space-y-1.5">初始值<Textarea rows={4} value={value} className="font-mono" onChange={e => setValue(e.target.value)} /></label>
    </div>
  </Modal>;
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

function Detail({ name, session, execute, disabled, removed }: {
  name: string; session: Session; execute: Execute; disabled: boolean; removed: () => void;
}) {
  const [pages, setPages] = useState(["0"]);
  const [edit, setEdit] = useState<{ previous: string; value: string }>();
  const [seconds, setSeconds] = useState("");
  const [deleting, setDeleting] = useState(false);
  const { token, profile } = session;
  const detail = useQuery({ queryKey: ["redis", token, "value", name, pages.at(-1)],
    queryFn: () => readKey(token, name, pages.at(-1)!), retry: false, gcTime: 0, staleTime: Infinity });
  const data = detail.data;
  const writable = !profile.readonly && !disabled && !detail.isFetching && !detail.isError && data && data.ttl !== -2;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] text-muted-foreground">键名</p>
        <h3 className="mt-0.5 break-all font-mono text-sm font-semibold">{name || '""'}</h3>
      </div>
      <Button size="icon-sm" variant="ghost" aria-label="刷新键值" title="刷新键值" onClick={() => void detail.refetch()}><RefreshCw size={14} /></Button>
      <Button disabled={!writable} variant="danger-ghost" size="sm" onClick={() => setDeleting(true)}>删除键</Button>
    </div>
    {detail.isLoading && <p role="status" className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-[11px] text-muted-foreground">正在读取…</p>}
    {detail.isError && <p role="alert" className="break-all rounded-lg border border-danger/20 bg-danger-soft px-3 py-2.5 text-[11px] text-danger">{String(detail.error)}</p>}
    {data && <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2.5">
        <strong className="rounded-md bg-primary-soft px-2 py-1 font-mono text-primary">{data.type}</strong>
        <Expiry key={detail.dataUpdatedAt} ttl={data.ttl} updated={detail.dataUpdatedAt} />
        {writable && <div className="ml-auto flex flex-wrap items-center gap-2">
          <Input aria-label="过期秒数" className="w-24 font-mono" type="number" min={1} value={seconds} placeholder="秒数" onChange={e => setSeconds(e.target.value)} />
          <Button size="sm" disabled={!/^[1-9]\d*$/.test(seconds)} onClick={() => void execute(() => command(token, "EXPIRE", name, seconds))}>设置过期</Button>
          {data.ttl >= 0 && <Button size="sm" onClick={() => void execute(() => command(token, "PERSIST", name))}>移除过期</Button>}
        </div>}
      </div>
      {typeof data.value === "string" ? <div className="space-y-2">
        <Textarea className="min-h-48 font-mono" aria-label="字符串值" spellCheck={false} readOnly={!writable}
          value={edit?.value ?? data.value} onChange={e => setEdit({ previous: edit?.previous ?? String(data.value), value: e.target.value })} />
        {edit && <div className="flex gap-2">
          <Button disabled={!writable} variant="default" onClick={() => void execute(
            () => invoke("redis_replace", { token, key: name, ...edit }), () => setEdit(undefined))}>保存值</Button>
          <Button onClick={() => setEdit(undefined)}>放弃修改</Button>
        </div>}
      </div> : data.value != null && <>
        <Collection key={data.type + ":" + pages.at(-1)} kind={data.type} name={name} offset={Number(pages.at(-1))}
          entries={data.value as Entry[]} readonly={profile.readonly} disabled={!writable}
          run={(change, done) => execute(() => invoke("redis_member", { token, key: name, kind: data.type, change }), done)} />
        <Pager pages={pages} next={data.next} change={setPages} />
      </>}
    </>}
    {deleting && <Modal open title="删除 Redis 键" className="max-w-md" onOpenChange={() => { if (writable) setDeleting(false); }}
      footer={<>
        <Button onClick={() => setDeleting(false)}>取消</Button>
        <Button disabled={!writable} variant="danger" onClick={() => void execute(() => command(token, "DEL", name), removed)}>确认删除</Button>
      </>}>
      <div className="flex gap-3">
        <div className="h-fit rounded-lg bg-danger-soft p-2 text-danger"><AlertTriangle className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1 space-y-2.5">
          <p className="text-xs leading-6 text-muted-foreground">删除后此键将从 Redis 中移除，且无法撤销。</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-[11px]">
            <dt className="text-muted-foreground">连接</dt>
            <dd className="truncate text-foreground">{profile.name} · DB {profile.database}</dd>
            <dt className="text-muted-foreground">键名</dt>
            <dd className="break-all font-mono text-foreground">{name || '""'}</dd>
          </dl>
        </div>
      </div>
    </Modal>}
  </div>;
}

type Entry = string | [string, string | string[]];
type Draft = { action: "add" | "edit" | "remove"; field: string; value: string; previous: string };

function Collection({ kind, name, entries, offset, readonly, disabled, run }: {
  kind: string; name: string; entries: Entry[]; offset: number; readonly: boolean; disabled: boolean;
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
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono">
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
            <Textarea rows={1} readOnly={draft.action === "edit"} value={draft.field} onChange={e => setDraft({ ...draft, field: e.target.value })} />
          </label>}
          <label className="block space-y-1.5">{kind === "zset" ? "分数" : "成员值"}
            <Textarea rows={4} value={draft.value} onChange={e => setDraft({ ...draft, value: e.target.value })} />
          </label>
          {draft.action === "add" && ["hash", "zset"].includes(kind) && <p>已有字段或成员不会被覆盖，请通过编辑修改。</p>}
        </>}
      </div>
    </Modal>}
  </>;
}
