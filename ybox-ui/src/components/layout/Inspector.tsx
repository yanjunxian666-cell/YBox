import { useQuery } from "@tanstack/react-query";
import { Columns3, Database, KeyRound, Link2, PanelRightClose, Table2 } from "lucide-react";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";

export function Inspector({ width }: { width: number }) {
  const open = useWorkspace((state) => state.inspectorOpen);
  const setOpen = useWorkspace((state) => state.setInspectorOpen);
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const currentConnectionId = useWorkspace((state) => state.activeConnectionId);
  const currentDatabase = useWorkspace((state) => state.database);
  const currentSchema = useWorkspace((state) => state.schema);
  const connectionId = activeTab?.connectionId || currentConnectionId;
  const database = activeTab?.database || currentDatabase;
  const schema = activeTab?.schema || currentSchema;
  const metadata = useQuery({
    queryKey: ["tableMetadata", "inspector", connectionId, database, schema, activeTab?.table],
    queryFn: () => api.getTableMetadata(connectionId!, database, activeTab!.table!, schema || undefined),
    enabled: Boolean(open && connectionId && database && activeTab?.table),
  });

  if (!open) return null;

  return (
    <aside id="workspace-inspector" aria-label="属性面板" style={{ width: `var(--preview-width, ${width}px)` }} className="flex h-full shrink-0 flex-col bg-panel-subtle">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3.5">
        <span className="text-[12px] font-semibold">属性面板</span>
        <div className="flex-1" />
        <Button variant="ghost" size="icon-sm" onClick={() => setOpen(false)} title="收起属性面板" aria-label="收起属性面板"><PanelRightClose className="h-3.5 w-3.5" /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!activeTab?.table ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-panel-subtle p-3">
              <div className="flex items-center gap-2 text-xs font-semibold"><Database className="h-4 w-4 text-primary" />当前数据库</div>
              <p className="mt-3 break-all font-mono text-xs">{database || "未选择"}</p>
              {schema && <p className="mt-1 text-[11px] text-muted-foreground">Schema / {schema}</p>}
            </div>
            <div className="rounded-lg border border-border p-3">
              <h3 className="text-xs font-semibold">工作区</h3>
              <p className="mt-2 text-[11px] leading-5 text-muted-foreground">选择左侧数据表查看字段、索引和外键。双击表可直接浏览数据，ER 图支持拖拽和布局保存。</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <h3 className="text-xs font-semibold">快捷操作</h3>
              <div className="mt-2 space-y-1 text-[11px] text-muted-foreground"><p><kbd className="rounded border border-border px-1">Ctrl K</kbd> 全局搜索</p><p><kbd className="rounded border border-border px-1">Ctrl Enter</kbd> 执行 SQL</p><p><kbd className="rounded border border-border px-1">双击</kbd> 打开数据</p></div>
            </div>
          </div>
        ) : metadata.isLoading ? (
          <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />读取属性…</div>
        ) : metadata.isError || !metadata.data ? (
          <p className="p-3 text-xs text-danger">{metadata.error instanceof Error ? metadata.error.message : "无法读取表属性"}</p>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-panel-subtle p-3">
              <div className="flex items-center gap-2"><Table2 className="h-4 w-4 text-primary" /><span className="break-all font-mono text-xs font-semibold">{metadata.data.name}</span></div>
              {metadata.data.comment && <p className="mt-2 text-[11px] leading-5 text-muted-foreground">{metadata.data.comment}</p>}
              <div className="mt-3 grid grid-cols-3 gap-1 text-center">
                <Stat icon={Columns3} value={metadata.data.columns.length} label="字段" />
                <Stat icon={KeyRound} value={metadata.data.indexes.length} label="索引" />
                <Stat icon={Link2} value={metadata.data.foreign_keys.length} label="外键" />
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">字段</h3>
              <div className="space-y-px">
                {metadata.data.columns.map((column) => (
                  <div key={column.name} className="group flex items-center gap-2 rounded px-1.5 py-1.5 hover:bg-muted">
                    {column.primary_key ? <KeyRound className="h-3 w-3 shrink-0 text-warning" /> : metadata.data.foreign_keys.some((key) => key.columns.includes(column.name)) ? <Link2 className="h-3 w-3 shrink-0 text-primary" /> : <Columns3 className="h-3 w-3 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{column.name}</span>
                    <span className="max-w-[90px] truncate font-mono text-[9px] uppercase text-muted-foreground">{column.data_type}</span>
                    {column.nullable ? <span className="text-[9px] text-muted-foreground">NULL</span> : <Badge className="px-1 py-0 text-[8px]">NN</Badge>}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">索引</h3>
              {metadata.data.indexes.map((index) => <div key={index.name} className="mb-1 rounded border border-border p-2"><div className="flex items-center gap-1.5"><KeyRound className="h-3 w-3 text-muted-foreground" /><span className="truncate font-mono text-[10px]">{index.name}</span>{index.unique && <Badge className="ml-auto border-primary/20 bg-primary-soft text-primary">UNIQUE</Badge>}</div><p className="mt-1 truncate pl-4 font-mono text-[9px] text-muted-foreground">{index.columns.join(", ")}</p></div>)}
              {!metadata.data.indexes.length && <p className="text-[11px] text-muted-foreground">无索引</p>}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function Stat({ icon: Icon, value, label }: { icon: typeof Table2; value: number; label: string }) {
  return <div className={cn("rounded border border-border bg-panel px-1 py-2")}><Icon className="mx-auto h-3 w-3 text-muted-foreground" /><p className="mt-1 text-xs font-semibold tabular-nums">{value}</p><p className="text-[9px] text-muted-foreground">{label}</p></div>;
}

