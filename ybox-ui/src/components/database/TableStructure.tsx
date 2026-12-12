import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Clipboard,
  Columns3,
  Database,
  KeyRound,
  Link2,
  ListPlus,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Table2,
  TerminalSquare,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import type { ColumnDefinition, SavedConnection } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState } from "../ui/EmptyState";
import { Input, Select, Textarea } from "../ui/Input";
import { Modal as DialogModal } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";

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
  const [columnDialog, setColumnDialog] = useState(false);
  const [indexDialog, setIndexDialog] = useState(false);
  const [dropTarget, setDropTarget] = useState<{ type: "table" | "column" | "index"; name: string } | null>(null);
  const metadata = useQuery({
    queryKey: ["tableMetadata", connectionId, database, schema, table],
    queryFn: () => api.getTableMetadata(connectionId, database, table, schema || undefined),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["tableMetadata", connectionId, database, schema, table] });
  const copy = async (value: string, label: string) => {
    await navigator.clipboard.writeText(value);
    toast.success(`${label}已复制`);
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

  return (
    <div className="flex h-full min-w-0 flex-col bg-background">
      <div className="border-b border-border bg-panel px-5 pb-0 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground"><Database className="h-3 w-3" />{database}{schema && schema !== database ? ` / ${schema}` : ""}<ChevronRight className="h-3 w-3" /><span>{data.kind}</span></div>
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><Table2 className="h-5 w-5 text-primary" />{data.name}</h1>
            {data.comment && <p className="mt-1 max-w-2xl text-xs text-muted-foreground">{data.comment}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => metadata.refetch()} disabled={metadata.isFetching}><RefreshCw className={cn("h-3.5 w-3.5", metadata.isFetching && "animate-spin")} />刷新</Button>
            <Button onClick={onOpenData} disabled={!data.capabilities.insert && data.kind === "table"}><Table2 className="h-3.5 w-3.5" />浏览数据</Button>
            <Button onClick={onOpenEr}><Network className="h-3.5 w-3.5" />ER 图</Button>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-1 overflow-x-auto">
          {([
            ["columns", "字段", data.columns.length],
            ["indexes", "索引", data.indexes.length],
            ["foreign_keys", "外键", data.foreign_keys.length],
            ["ddl", "SQL 定义", undefined],
          ] as const).map(([key, label, count]) => (
            <button key={key} onClick={() => setTab(key)} className={cn("relative flex items-center gap-1.5 px-3 py-2 text-xs", tab === key ? "font-medium text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded after:bg-primary" : "text-muted-foreground hover:text-foreground")}>
              {label}{count !== undefined && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">{count}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-5">
        {tab === "columns" && (
          <section className="overflow-hidden rounded-lg border border-border bg-panel">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold"><Columns3 className="h-4 w-4 text-muted-foreground" />字段列表<Badge>{data.columns.length}</Badge></div>
              <Button size="sm" onClick={() => setColumnDialog(true)} disabled={!data.capabilities.alter || connection?.readonly}><Plus className="h-3.5 w-3.5" />新增字段</Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px] border-collapse text-xs">
                <thead className="bg-panel-subtle text-[10px] uppercase tracking-wide text-muted-foreground">
                  <tr><th className="px-4 py-2 text-left font-medium">#</th><th className="px-3 py-2 text-left font-medium">字段名</th><th className="px-3 py-2 text-left font-medium">类型</th><th className="px-3 py-2 text-left font-medium">可空</th><th className="px-3 py-2 text-left font-medium">键</th><th className="px-3 py-2 text-left font-medium">默认值</th><th className="px-3 py-2 text-left font-medium">注释</th><th className="w-16 px-3 py-2" /></tr>
                </thead>
                <tbody>
                  {data.columns.map((column, index) => (
                    <tr key={column.name} className="border-t border-border hover:bg-panel-subtle">
                      <td className="px-4 py-2.5 tabular-nums text-muted-foreground">{index + 1}</td>
                      <td className="px-3 py-2.5"><button onClick={() => copy(column.name, "字段名")} className="flex items-center gap-1.5 font-mono font-medium hover:text-primary" title="复制字段名">{column.primary_key && <KeyRound className="h-3 w-3 text-warning" />}{column.name}<Clipboard className="h-3 w-3 opacity-0 group-hover:opacity-50" /></button></td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-muted-foreground">{column.data_type}{column.length ? `(${column.length}${column.scale != null ? `,${column.scale}` : ""})` : ""}{column.auto_increment && <span className="ml-1.5 rounded bg-primary-soft px-1 py-0.5 text-[9px] text-primary">AUTO</span>}</td>
                      <td className="px-3 py-2.5"><span className={column.nullable ? "text-muted-foreground" : "font-medium"}>{column.nullable ? "YES" : "NO"}</span></td>
                      <td className="px-3 py-2.5">{column.primary_key ? <Badge className="border-warning/20 bg-warning-soft text-warning">PK</Badge> : foreignKeys.some((key) => key.columns.includes(column.name)) ? <Badge className="border-primary/20 bg-primary-soft text-primary">FK</Badge> : <span className="text-muted-foreground">—</span>}</td>
                      <td className="max-w-[140px] truncate px-3 py-2.5 font-mono text-[10px] text-muted-foreground" title={column.default_value}>{column.default_value ?? "NULL"}</td>
                      <td className="max-w-[220px] truncate px-3 py-2.5 text-muted-foreground" title={column.comment}>{column.comment || "—"}</td>
                      <td className="px-3 py-2.5 text-right"><button onClick={() => setDropTarget({ type: "column", name: column.name })} disabled={!data.capabilities.alter || connection?.readonly} className="rounded p-1 text-muted-foreground hover:bg-danger-soft hover:text-danger disabled:opacity-30" title="删除字段"><Trash2 className="h-3.5 w-3.5" /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "indexes" && (
          <section className="overflow-hidden rounded-lg border border-border bg-panel">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5"><div className="flex items-center gap-2 text-xs font-semibold"><KeyRound className="h-4 w-4 text-muted-foreground" />索引</div><Button size="sm" onClick={() => setIndexDialog(true)} disabled={!data.capabilities.alter || connection?.readonly}><ListPlus className="h-3.5 w-3.5" />创建索引</Button></div>
            <table className="w-full text-xs"><thead className="bg-panel-subtle text-[10px] uppercase text-muted-foreground"><tr><th className="px-4 py-2 text-left font-medium">名称</th><th className="px-3 py-2 text-left font-medium">字段</th><th className="px-3 py-2 text-left font-medium">类型</th><th className="px-3 py-2 text-left font-medium">唯一</th><th className="px-3 py-2 text-left font-medium">主键</th><th className="w-12" /></tr></thead><tbody>
              {data.indexes.map((index) => <tr key={index.name} className="border-t border-border hover:bg-panel-subtle"><td className="px-4 py-2.5 font-mono font-medium">{index.name}</td><td className="px-3 py-2.5 font-mono text-[11px] text-muted-foreground">{index.columns.join(", ")}</td><td className="px-3 py-2.5"><Badge>{index.index_type || "BTREE"}</Badge></td><td className="px-3 py-2.5">{index.unique ? "YES" : "NO"}</td><td className="px-3 py-2.5">{index.primary ? <Badge className="border-warning/20 bg-warning-soft text-warning">PK</Badge> : "—"}</td><td className="px-3 py-2.5 text-right"><button onClick={() => setDropTarget({ type: "index", name: index.name })} disabled={index.primary || connection?.readonly} className="rounded p-1 text-muted-foreground hover:bg-danger-soft hover:text-danger disabled:opacity-30"><Trash2 className="h-3.5 w-3.5" /></button></td></tr>)}
              {data.indexes.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">没有索引</td></tr>}
            </tbody></table>
          </section>
        )}

        {tab === "foreign_keys" && (
          <section className="space-y-3">
            {data.foreign_keys.map((key) => (
              <div key={key.name} className="rounded-lg border border-border bg-panel p-4">
                <div className="flex items-center gap-2"><Link2 className="h-4 w-4 text-primary" /><span className="font-mono text-xs font-semibold">{key.name}</span></div>
                <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-xs"><span className="rounded bg-muted px-2 py-1">{table}({key.columns.join(", ")})</span><span className="text-muted-foreground">→</span><span className="rounded bg-primary-soft px-2 py-1 text-primary">{key.referenced_table}({key.referenced_columns.join(", ")})</span></div>
                <div className="mt-3 flex gap-4 text-[11px] text-muted-foreground"><span>ON UPDATE: {key.on_update || "—"}</span><span>ON DELETE: {key.on_delete || "—"}</span></div>
              </div>
            ))}
            {data.foreign_keys.length === 0 && <EmptyState icon={Link2} title="没有外键关系" description="该表未定义外键约束。" />}
          </section>
        )}

        {tab === "ddl" && (
          <section className="overflow-hidden rounded-lg border border-border bg-panel">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5"><span className="flex items-center gap-2 text-xs font-semibold"><TerminalSquare className="h-4 w-4 text-muted-foreground" />CREATE TABLE</span><div className="flex gap-2"><Button size="sm" onClick={() => data.ddl && copy(data.ddl, "DDL")} disabled={!data.ddl}><Clipboard className="h-3.5 w-3.5" />复制</Button><Button size="sm" onClick={() => data.ddl && onOpenSql(data.ddl)} disabled={!data.ddl}><TerminalSquare className="h-3.5 w-3.5" />在 SQL 中打开</Button></div></div>
            <pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-foreground">{data.ddl || "当前数据库驱动未提供 DDL。"}</pre>
          </section>
        )}
      </div>

      <AddColumnDialog open={columnDialog} onOpenChange={setColumnDialog} table={table} onSubmit={async (column) => {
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

function AddColumnDialog({ open, onOpenChange, table, onSubmit }: { open: boolean; onOpenChange: (open: boolean) => void; table: string; onSubmit: (column: ColumnDefinition) => Promise<void> }) {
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
      await onSubmit({ name, data_type: dataType, length: length ? Number(length) : undefined, nullable, primary_key: false, auto_increment: false, default_value: defaultValue || undefined, comment: comment || undefined });
      setName(""); setDefaultValue(""); setComment("");
    } catch (error) { toast.error("添加字段失败", { description: error instanceof Error ? error.message : String(error) }); }
    finally { setSaving(false); }
  };
  return <DialogModal open={open} onOpenChange={onOpenChange} title={`向 ${table} 添加字段`} description="字段类型必须与当前数据库方言兼容。" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button><Button variant="default" onClick={submit} disabled={!name.trim() || saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}添加字段</Button></>}>
    <div className="space-y-3">
      <Field label="字段名称"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="column_name" /></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="数据类型"><Select value={dataType} onChange={(event) => setDataType(event.target.value)}>{["VARCHAR", "TEXT", "INTEGER", "BIGINT", "DECIMAL", "BOOLEAN", "DATE", "DATETIME", "TIMESTAMP", "JSON", "BLOB"].map((type) => <option key={type}>{type}</option>)}</Select></Field><Field label="长度 / 精度"><Input type="number" value={length} onChange={(event) => setLength(event.target.value)} /></Field></div>
      <Field label="默认值"><Input value={defaultValue} onChange={(event) => setDefaultValue(event.target.value)} placeholder="留空表示 NULL" /></Field>
      <Field label="字段注释"><Textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} /></Field>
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

