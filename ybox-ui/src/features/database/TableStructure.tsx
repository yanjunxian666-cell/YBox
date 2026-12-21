import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Clipboard,
  KeyRound,
  Link2,
  ListPlus,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Table2,
  TerminalSquare,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/tauri";
import type { ColumnDefinition, SavedConnection } from "@/types/domain";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { Modal as DialogModal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";

type StructureTab = "columns" | "indexes" | "foreign_keys" | "ddl";

export function TableStructure({
  connectionId,
  database,
  table,
  schema,
  connection,
  onOpenData,
  onOpenEr,
  onOpenSql,
}: {
  connectionId: string;
  database: string;
  table: string;
  schema?: string;
  connection?: SavedConnection;
  onOpenData: () => void;
  onOpenEr: () => void;
  onOpenSql: (sql: string) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<StructureTab>("columns");
  const [columnSearch, setColumnSearch] = useState("");
  const [columnDialog, setColumnDialog] = useState(false);
  const [indexDialog, setIndexDialog] = useState(false);
  const [dropTarget, setDropTarget] = useState<{ type: "table" | "column" | "index"; name: string } | null>(null);
  const metadata = useQuery({
    queryKey: ["tableMetadata", connectionId, database, schema, table],
    queryFn: () => api.getTableMetadata(connectionId, database, table, schema || undefined),
  });

  const refresh = () => {
    window.dispatchEvent(new CustomEvent("ybox:schema-refreshed", { detail: { connectionId, database } }));
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", connectionId, database] }),
      queryClient.invalidateQueries({ queryKey: ["tableMetadata", "inspector", connectionId, database] }),
      queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey;
          if (key[0] !== "table-data") return false;
          const request = key[1] as { connection_id?: string; database?: string; schema?: string; table?: string } | undefined;
          return request?.connection_id === connectionId
            && request.database === database
            && (request.schema ?? "") === (schema ?? "")
            && request.table === table;
        },
      }),
      queryClient.invalidateQueries({ queryKey: ["tables", connectionId, database] }),
      queryClient.invalidateQueries({ queryKey: ["overview", connectionId, database] }),
      queryClient.invalidateQueries({ queryKey: ["sql-model", connectionId, database] }),
    ]);
  };
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label}已复制`);
    } catch {
      toast.error("无法访问剪贴板");
    }
  };

  const drop = useMutation({
    mutationFn: async (target: NonNullable<typeof dropTarget>) => {
      if (!target) return;
      await api.dropObject({
        connection_id: connectionId,
        database,
        schema: schema || undefined,
        object_type: target.type,
        name: target.name,
        table: target.type === "table" ? undefined : table,
        confirm: true,
      });
    },
    onSuccess: async () => {
      toast.success("数据库对象已删除");
      setDropTarget(null);
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["tables", connectionId] })]);
      if (dropTarget?.type === "table") onOpenSql("-- 数据表已删除");
    },
    onError: (error) => toast.error("删除失败", { description: error.message }),
  });

  if (metadata.isLoading) return <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner />读取表结构…</div>;
  if (metadata.isError || !metadata.data) {
    const message = metadata.error instanceof Error
      ? metadata.error.message
      : metadata.error
        ? String(metadata.error)
        : "请检查连接和权限。";
    return <EmptyState icon={Table2} title="无法读取表结构" description={message} action={<Button onClick={() => metadata.refetch()}>重试</Button>} />;
  }

  const data = metadata.data;
  const foreignKeys = data.foreign_keys;
  const columnTerm = columnSearch.trim().toLocaleLowerCase();
  const displayedColumns = data.columns.map((column, index) => ({
    column,
    index,
    type: column.length ? `${column.data_type}(${column.length}${column.scale != null ? `,${column.scale}` : ""})` : column.data_type,
  })).filter(({ column, type }) => [column.name, type, column.comment].some((value) => value?.toLocaleLowerCase().includes(columnTerm)));

  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-col bg-background">
      <header className="shrink-0 px-3 py-3 @min-[860px]:px-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
              <Table2 className="size-[18px]" />
            </span>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {connection?.name && (
                  <>
                    <span className="max-w-32 truncate">{connection.name}</span>
                    <ChevronRight className="size-3 shrink-0 opacity-60" />
                  </>
                )}
                <span className="truncate">{database}</span>
                {schema && schema !== database && (
                  <>
                    <ChevronRight className="size-3 shrink-0 opacity-60" />
                    <span className="truncate">{schema}</span>
                  </>
                )}
                <ChevronRight className="size-3 shrink-0 opacity-60" />
                <span className="shrink-0">{data.kind.toLocaleLowerCase().includes("view") ? "视图结构" : "表结构"}</span>
              </div>
              <h1 className="mt-0.5 truncate text-lg font-semibold leading-tight tracking-tight" title={data.name}>{data.name}</h1>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button onClick={() => metadata.refetch()} disabled={metadata.isFetching} size="icon" aria-label="刷新表结构" title="刷新表结构"><RefreshCw className={cn("size-3.5", metadata.isFetching && "animate-spin")} /></Button>
            <Button onClick={onOpenEr}><Network className="size-3.5" />ER 图</Button>
            <Button variant="default" onClick={onOpenData}><Rows3 className="size-3.5" />浏览数据</Button>
          </div>
        </div>
        {data.comment && <p className="mt-2 max-w-2xl text-xs leading-5 text-muted-foreground">{data.comment}</p>}
        <div aria-label="表结构视图" role="group" className="mt-3 flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-panel p-1">
          {([
            ["columns", "字段", data.columns.length],
            ["indexes", "索引", data.indexes.length],
            ["foreign_keys", "外键", data.foreign_keys.length],
            ["ddl", "SQL 定义", undefined],
          ] as const).map(([key, label, count]) => (
            <button type="button" key={key} onClick={() => setTab(key)} aria-pressed={tab === key} className={cn("flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium", tab === key ? "bg-primary-soft text-primary" : "text-muted-foreground hover:bg-panel-subtle hover:text-foreground")}>
              {label}{count !== undefined && <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] tabular-nums", tab === key ? "bg-primary/10" : "bg-muted")}>{count}</span>}
            </button>
          ))}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-3 @min-[860px]:px-5">
        {tab === "columns" && (
          <section aria-label="字段定义" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-panel">
            <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
              <div className="relative min-w-40 flex-1 @min-[500px]:max-w-64">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
                <Input type="search" aria-label="搜索字段定义" placeholder="按名称、类型或注释搜索" value={columnSearch} onChange={(event) => setColumnSearch(event.target.value)} className="h-7 pl-8" />
              </div>
              {columnTerm && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{displayedColumns.length}/{data.columns.length} 个字段</span>}
              <Button size="sm" className="ml-auto" onClick={() => setColumnDialog(true)} disabled={!data.capabilities.alter || connection?.readonly}><Plus className="size-3.5" />新增字段</Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="db-table w-full min-w-[560px] border-separate border-spacing-0">
                <thead className="sticky top-0 z-10 bg-panel-subtle text-left text-muted-foreground [&_th]:border-b [&_th]:border-border">
                  <tr><th scope="col" className="w-10 px-3 py-2 font-medium">#</th><th scope="col" className="px-2 py-2 font-medium">字段名</th><th scope="col" className="px-2 py-2 font-medium">类型</th><th scope="col" className="w-12 px-2 py-2 font-medium">可空</th><th scope="col" className="w-11 px-2 py-2 font-medium">键</th><th scope="col" className="px-2 py-2 font-medium">默认值</th><th scope="col" className="px-2 py-2 font-medium">注释</th><th scope="col" className="w-9"><span className="sr-only">操作</span></th></tr>
                </thead>
                <tbody>
                  {displayedColumns.map(({ column, index, type }) => (
                    <tr key={column.name} className="group even:bg-panel-subtle/60 hover:bg-primary-soft/55 [&_td]:border-b [&_td]:border-border">
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">{index + 1}</td>
                      <td className="px-2 py-2"><button onClick={() => void copy(column.name, "字段名")} className="flex items-center gap-1.5 font-mono font-medium hover:text-primary" title="复制字段名">{column.primary_key && <KeyRound className="size-3 shrink-0 text-warning" />}<span className="max-w-40 truncate">{column.name}</span><Clipboard className="size-3 shrink-0 opacity-0 group-hover:opacity-50" /></button></td>
                      <td className="px-2 py-2 font-mono">{type}{column.auto_increment && <span className="ml-1.5 rounded bg-primary-soft px-1 py-0.5 text-micro text-primary">AUTO</span>}</td>
                      <td className="px-2 py-2"><span className={column.nullable ? "text-muted-foreground" : "font-medium"}>{column.nullable ? "YES" : "NO"}</span></td>
                      <td className="px-2 py-2">{column.primary_key ? <Badge className="border-warning/20 bg-warning-soft text-warning">PK</Badge> : foreignKeys.some((key) => key.columns.includes(column.name)) ? <Badge className="border-primary/20 bg-primary-soft text-primary">FK</Badge> : <span className="text-muted-foreground">—</span>}</td>
                      <td className="max-w-28 truncate px-2 py-2 font-mono text-muted-foreground" title={column.default_value}>{column.default_value ?? "NULL"}</td>
                      <td className="max-w-44 truncate px-2 py-2 text-muted-foreground" title={column.comment}>{column.comment || "—"}</td>
                      <td className="px-2 py-2 text-right"><button onClick={() => setDropTarget({ type: "column", name: column.name })} disabled={!data.capabilities.alter || connection?.readonly} className="rounded p-1 text-muted-foreground hover:bg-danger-soft hover:text-danger disabled:opacity-30" aria-label={`删除字段 ${column.name}`} title="删除字段"><Trash2 className="size-3.5" /></button></td>
                    </tr>
                  ))}
                  {displayedColumns.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">{columnTerm ? "没有匹配的字段" : "没有字段"}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "indexes" && (
          <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-panel">
            <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-1.5">
              <h2 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4 text-muted-foreground" />索引</h2>
              <Button size="sm" onClick={() => setIndexDialog(true)} disabled={!data.capabilities.alter || connection?.readonly}><ListPlus className="size-3.5" />创建索引</Button>
            </div>
            <div className="min-h-0 overflow-auto">
              <table className="db-table w-full min-w-[520px]">
                <thead className="sticky top-0 z-10 bg-panel-subtle text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium">名称</th>
                    <th className="px-3 py-2 text-left font-medium">字段</th>
                    <th className="px-3 py-2 text-left font-medium">类型</th>
                    <th className="px-3 py-2 text-left font-medium">唯一</th>
                    <th className="px-3 py-2 text-left font-medium">主键</th>
                    <th className="w-12"><span className="sr-only">操作</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.indexes.map((index) => (
                    <tr key={index.name} className="border-t border-border even:bg-panel-subtle/60 hover:bg-primary-soft/55">
                      <td className="px-4 py-2.5 font-mono font-medium">{index.name}</td>
                      <td className="px-3 py-2.5 font-mono text-muted-foreground">{index.columns.join(", ")}</td>
                      <td className="px-3 py-2.5"><Badge>{index.index_type || "BTREE"}</Badge></td>
                      <td className="px-3 py-2.5">{index.unique ? "YES" : "NO"}</td>
                      <td className="px-3 py-2.5">{index.primary ? <Badge className="border-warning/20 bg-warning-soft text-warning">PK</Badge> : "—"}</td>
                      <td className="px-3 py-2.5 text-right">
                        <button onClick={() => setDropTarget({ type: "index", name: index.name })} disabled={index.primary || connection?.readonly} className="rounded-md p-1 text-muted-foreground hover:bg-danger-soft hover:text-danger disabled:opacity-30" aria-label={`删除索引 ${index.name}`} title="删除索引">
                          <Trash2 className="size-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {data.indexes.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">没有索引</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "foreign_keys" && (
          <section className="min-h-0 space-y-3 overflow-auto">
            {data.foreign_keys.map((key) => (
              <div key={key.name} className="rounded-xl border border-border bg-panel p-4">
                <div className="flex items-center gap-2"><Link2 className="h-4 w-4 text-primary" /><span className="db-value font-mono font-semibold">{key.name}</span></div>
                <div className="mt-3 flex flex-wrap items-center gap-2 db-value font-mono"><span className="rounded bg-muted px-2 py-1">{table}({key.columns.join(", ")})</span><span className="text-muted-foreground">→</span><span className="rounded bg-primary-soft px-2 py-1 text-primary">{key.referenced_table}({key.referenced_columns.join(", ")})</span></div>
                <div className="mt-3 flex gap-4 text-[11px] text-muted-foreground"><span>ON UPDATE: {key.on_update || "—"}</span><span>ON DELETE: {key.on_delete || "—"}</span></div>
              </div>
            ))}
            {data.foreign_keys.length === 0 && <EmptyState icon={Link2} title="没有外键关系" description="该表未定义外键约束。" />}
          </section>
        )}

        {tab === "ddl" && (
          <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-panel">
            <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-panel-subtle px-4 py-1.5"><h2 className="flex items-center gap-2 text-sm font-semibold"><TerminalSquare className="size-4 text-muted-foreground" />SQL 定义</h2><div className="flex gap-2"><Button size="sm" onClick={() => data.ddl && void copy(data.ddl, "DDL")} disabled={!data.ddl}><Clipboard className="size-3.5" />复制</Button><Button size="sm" onClick={() => data.ddl && onOpenSql(data.ddl)} disabled={!data.ddl}><TerminalSquare className="size-3.5" />在 SQL 中打开</Button></div></div>
            <pre className="min-h-0 overflow-auto p-4 font-mono db-value text-foreground">{data.ddl || "当前数据库驱动未提供 DDL。"}</pre>
          </section>
        )}
      </div>

      <AddColumnDialog open={columnDialog} onOpenChange={setColumnDialog} table={table} commentSupported={connection?.database_type === "mysql"} onSubmit={async (column) => {
        await api.addColumn({ connection_id: connectionId, database, schema: schema || undefined, table, column });
        toast.success("字段已添加"); setColumnDialog(false); await refresh();
      }} />
      <CreateIndexDialog open={indexDialog} onOpenChange={setIndexDialog} columns={data.columns.map((column) => column.name)} onSubmit={async (input) => {
        await api.createIndex({ connection_id: connectionId, database, schema: schema || undefined, table, ...input });
        toast.success("索引已创建"); setIndexDialog(false); await refresh();
      }} />
      <ConfirmDialog open={Boolean(dropTarget)} onOpenChange={(open) => !open && setDropTarget(null)} onConfirm={() => drop.mutate(dropTarget!)} loading={drop.isPending} title={dropTarget?.type === "table" ? "删除数据表？" : `删除${dropTarget?.type === "column" ? "字段" : "索引"}？`} description={dropTarget?.type === "table" ? `将永久删除“${dropTarget.name}”及其全部数据。此操作无法撤销，请确认已备份。` : `将从“${table}”中移除“${dropTarget?.name}”。字段删除可能导致数据丢失，请确认影响。`} confirmText="确认删除" />
    </div>
  );
}

function AddColumnDialog({ open, onOpenChange, table, commentSupported, onSubmit }: { open: boolean; onOpenChange: (open: boolean) => void; table: string; commentSupported: boolean; onSubmit: (column: ColumnDefinition) => Promise<void> }) {
  const [name, setName] = useState("");
  const [dataType, setDataType] = useState("VARCHAR");
  const [length, setLength] = useState("255");
  const [nullable, setNullable] = useState(true);
  const [defaultValue, setDefaultValue] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      await onSubmit({ name, data_type: dataType, length: length ? Number(length) : undefined, nullable, primary_key: false, auto_increment: false, default_value: defaultValue || undefined, comment: commentSupported ? comment || undefined : undefined });
      setName(""); setDefaultValue(""); setComment("");
    } catch (error) { toast.error("添加字段失败", { description: error instanceof Error ? error.message : String(error) }); }
    finally { setSaving(false); }
  };
  return <DialogModal open={open} onOpenChange={onOpenChange} title={`向 ${table} 添加字段`} description="字段类型必须与当前数据库方言兼容。" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button><Button variant="default" onClick={submit} disabled={!name.trim() || saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}添加字段</Button></>}>
    <div className="space-y-3">
      <Field label="字段名称"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="column_name" /></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="数据类型"><Select value={dataType} onChange={(event) => setDataType(event.target.value)}>{["VARCHAR", "TEXT", "INTEGER", "BIGINT", "DECIMAL", "BOOLEAN", "DATE", "DATETIME", "TIMESTAMP", "JSON", "BLOB"].map((type) => <option key={type}>{type}</option>)}</Select></Field><Field label="长度 / 精度"><Input type="number" value={length} onChange={(event) => setLength(event.target.value)} /></Field></div>
      <Field label="默认值"><Input value={defaultValue} onChange={(event) => setDefaultValue(event.target.value)} placeholder="留空表示 NULL" /></Field>
      <Field label="字段注释"><Textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} disabled={!commentSupported} placeholder={commentSupported ? undefined : "仅 MySQL 支持字段注释"} /></Field>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={nullable} onChange={(event) => setNullable(event.target.checked)} className="accent-[var(--primary)]" />允许 NULL</label>
    </div>
  </DialogModal>;
}

function CreateIndexDialog({ open, onOpenChange, columns, onSubmit }: { open: boolean; onOpenChange: (open: boolean) => void; columns: string[]; onSubmit: (input: { name: string; columns: string[]; unique: boolean }) => Promise<void> }) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [unique, setUnique] = useState(false);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try { await onSubmit({ name, columns: selected, unique }); setName(""); setSelected([]); }
    catch (error) { toast.error("创建索引失败", { description: error instanceof Error ? error.message : String(error) }); }
    finally { setSaving(false); }
  };
  return <DialogModal open={open} onOpenChange={onOpenChange} title="创建索引" description="按字段在查询中的使用顺序选择索引列。" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button><Button variant="default" onClick={submit} disabled={!name.trim() || selected.length === 0 || saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}创建索引</Button></>}>
    <div className="space-y-3"><Field label="索引名称"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="idx_table_column" /></Field><Field label="索引字段"><div className="max-h-52 space-y-1 overflow-y-auto rounded-md border border-border p-2">{columns.map((column) => <label key={column} className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted"><input type="checkbox" checked={selected.includes(column)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, column] : current.filter((item) => item !== column))} className="accent-[var(--primary)]" /><span className="font-mono">{column}</span></label>)}</div></Field><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={unique} onChange={(event) => setUnique(event.target.checked)} className="accent-[var(--primary)]" />唯一索引</label></div>
  </DialogModal>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block space-y-1.5"><span className="text-xs font-medium">{label}</span>{children}</label>;
}

