import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowUpRight,
  Clock3,
  Columns3,
  Database,
  HardDrive,
  KeyRound,
  Layers3,
  Network,
  PlugZap,
  RefreshCw,
  Server,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { api } from "../services/tauri";
import type { SavedConnection } from "../types/domain";
import { formatBytes, formatDuration, formatNumber } from "../lib/utils";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Spinner } from "../components/ui/Spinner";

export function OverviewPage({
  connectionId,
  database,
  schema,
  connection,
  onOpenTable,
  onOpenData,
  onOpenEr,
  onOpenSql,
}: {
  connectionId: string;
  database: string;
  schema?: string;
  connection?: SavedConnection;
  onOpenTable: (table: string, schema?: string) => void;
  onOpenData: (table: string, schema?: string) => void;
  onOpenEr: () => void;
  onOpenSql: () => void;
}) {
  const overview = useQuery({
    queryKey: ["overview", connectionId, database, schema],
    queryFn: () => api.getOverview(connectionId, database, schema || undefined),
  });
  const history = useQuery({ queryKey: ["sqlHistory", "overview"], queryFn: () => api.listSqlHistory(5) });
  const recents = useQuery({ queryKey: ["recentTables"], queryFn: api.listRecentTables });
  const data = overview.data;

  if (overview.isLoading) {
    return <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner />正在读取数据库概览…</div>;
  }
  if (overview.isError || !data) {
    return (
      <EmptyState
        icon={Database}
        title="无法读取数据库概览"
        description={overview.error instanceof Error ? overview.error.message : "连接可能已断开，请检查连接后重试。"}
        action={<Button onClick={() => overview.refetch()}><RefreshCw className="h-3.5 w-3.5" />重试</Button>}
      />
    );
  }

  const cards = [
    { label: "数据表", value: formatNumber(data.table_count), icon: Table2, hint: "当前 Schema" },
    { label: "视图", value: formatNumber(data.view_count), icon: Layers3, hint: "当前 Schema" },
    { label: "索引", value: formatNumber(data.index_count), icon: KeyRound, hint: "包含主键与唯一索引" },
    { label: "数据库大小", value: formatBytes(data.size_bytes), icon: HardDrive, hint: "数据库报告值" },
  ];

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-[1320px] space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-1 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-success" />Connected Database
            </div>
            <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-panel text-primary"><Database className="h-4.5 w-4.5" /></span>
              {data.database}
              <Badge className="border-success/20 bg-success-soft text-success">已连接</Badge>
            </h1>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{connection?.name ?? "当前连接"}</span><span>·</span>
              <span>{data.database_type}</span>
              {schema && <><span>·</span><span>Schema: {schema}</span></>}
              <span>·</span><span className="max-w-[420px] truncate" title={data.version}>{data.version}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button onClick={() => overview.refetch()} disabled={overview.isFetching}><RefreshCw className={`h-3.5 w-3.5 ${overview.isFetching ? "animate-spin" : ""}`} />刷新</Button>
            <Button variant="default" onClick={onOpenEr}><Network className="h-3.5 w-3.5" />查看 ER 图</Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((card) => (
            <div key={card.label} className="rounded-lg border border-border bg-panel p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{card.label}</span>
                <card.icon className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="mt-3 text-2xl font-semibold tabular-nums tracking-tight">{card.value}</div>
              <div className="mt-1 text-[10px] text-muted-foreground">{card.hint}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.5fr_1fr]">
          <section className="overflow-hidden rounded-lg border border-border bg-panel">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <div className="flex items-center gap-2"><Table2 className="h-4 w-4 text-muted-foreground" /><h2 className="text-sm font-semibold">数据表</h2><Badge>{data.tables.length}</Badge></div>
              <Button variant="ghost" size="sm" onClick={onOpenSql}><TerminalSquare className="h-3.5 w-3.5" />打开 SQL</Button>
            </div>
            <div className="max-h-[390px] overflow-auto">
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 bg-panel-subtle text-[10px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium">名称</th>
                    <th className="px-3 py-2 text-left font-medium">类型</th>
                    <th className="px-3 py-2 text-right font-medium">估算行数</th>
                    <th className="px-3 py-2 text-right font-medium">大小</th>
                    <th className="w-20 px-3 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.tables.map((table) => (
                    <tr key={`${table.schema}.${table.name}`} className="border-t border-border hover:bg-panel-subtle">
                      <td className="px-4 py-2.5">
                        <button onClick={() => onOpenTable(table.name, table.schema || schema)} className="flex items-center gap-2 font-medium hover:text-primary">
                          <Table2 className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="truncate">{table.name}</span>
                        </button>
                        {table.comment && <p className="ml-5 mt-0.5 max-w-[320px] truncate text-[10px] text-muted-foreground">{table.comment}</p>}
                      </td>
                      <td className="px-3 py-2.5"><Badge>{table.kind}</Badge></td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{table.estimated_rows !== undefined ? formatNumber(table.estimated_rows) : "—"}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{formatBytes(table.size_bytes)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <button onClick={() => onOpenData(table.name, table.schema || schema)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-primary" title="浏览数据"><ArrowUpRight className="h-3.5 w-3.5" /></button>
                      </td>
                    </tr>
                  ))}
                  {data.tables.length === 0 && <tr><td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">当前 Schema 没有数据表或视图</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <div className="space-y-4">
            <section className="rounded-lg border border-border bg-panel p-4">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Server className="h-4 w-4 text-muted-foreground" />连接信息</h2>
              <dl className="space-y-2.5 text-xs">
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">数据库引擎</dt><dd className="font-medium capitalize">{data.database_type}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">服务器版本</dt><dd className="max-w-[65%] truncate font-mono text-[10px]" title={data.version}>{data.version}</dd></div>
                {data.charset && <div className="flex justify-between gap-4"><dt className="text-muted-foreground">字符集</dt><dd className="font-mono text-[10px]">{data.charset}</dd></div>}
                {data.active_connections !== undefined && <div className="flex justify-between gap-4"><dt className="text-muted-foreground">活动连接</dt><dd className="tabular-nums">{data.active_connections}</dd></div>}
                {connection?.host && <div className="flex justify-between gap-4"><dt className="text-muted-foreground">服务器</dt><dd className="font-mono text-[10px]">{connection.host}:{connection.port}</dd></div>}
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">安全模式</dt><dd><Badge className={connection?.readonly ? "border-warning/20 bg-warning-soft text-warning" : "border-success/20 bg-success-soft text-success"}>{connection?.readonly ? "只读" : "读写"}</Badge></dd></div>
              </dl>
            </section>

            <section className="rounded-lg border border-border bg-panel p-4">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Activity className="h-4 w-4 text-muted-foreground" />最近活动</h2>
              <div className="space-y-3">
                {recents.data?.slice(0, 3).map((recent) => (
                  <button key={`${recent.visited_at}-${recent.table}`} onClick={() => onOpenTable(recent.table, recent.schema)} className="flex w-full items-start gap-2 text-left">
                    <Table2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0"><p className="truncate text-xs font-medium">{recent.table}</p><p className="truncate text-[10px] text-muted-foreground">{recent.connection_name} / {recent.database}</p></div>
                  </button>
                ))}
                {history.data?.slice(0, 3).map((item) => (
                  <button key={item.id} onClick={onOpenSql} className="flex w-full items-start gap-2 text-left">
                    <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0"><p className="truncate font-mono text-[10px]">{item.sql.replace(/\s+/g, " ")}</p><p className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground"><span className={item.status === "success" ? "text-success" : "text-danger"}>{item.status === "success" ? "成功" : "失败"}</span>·{formatDuration(item.duration_ms)}</p></div>
                  </button>
                ))}
                {!recents.data?.length && !history.data?.length && <p className="py-3 text-xs text-muted-foreground">打开数据表或执行 SQL 后，活动会显示在这里。</p>}
              </div>
            </section>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <QuickAction icon={Columns3} title="浏览表结构" description="查看字段、索引与外键" onClick={() => data.tables[0] && onOpenTable(data.tables[0].name, data.tables[0].schema || schema)} />
          <QuickAction icon={Network} title="自动生成 ER 图" description="直观探索数据表关系" onClick={onOpenEr} />
          <QuickAction icon={PlugZap} title="开始 SQL 查询" description="执行、分析和导出结果" onClick={onOpenSql} />
        </div>
      </div>
    </div>
  );
}

function QuickAction({ icon: Icon, title, description, onClick }: { icon: typeof Table2; title: string; description: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="group flex items-center gap-3 rounded-lg border border-border bg-panel p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary-soft/40">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-muted-foreground group-hover:bg-primary-soft group-hover:text-primary"><Icon className="h-4 w-4" /></span>
      <span className="flex-1"><span className="block text-xs font-semibold">{title}</span><span className="mt-0.5 block text-[10px] text-muted-foreground">{description}</span></span>
      <ArrowUpRight className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
    </button>
  );
}

