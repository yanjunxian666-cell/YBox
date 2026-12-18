import { useQuery } from "@tanstack/react-query";
import {
  Clock3,
  Columns3,
  Database,
  HardDrive,
  KeyRound,
  Layers3,
  Network,
  RefreshCw,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { api } from "../services/tauri";
import type { SavedConnection } from "../types/domain";
import { cn, formatBytes, formatDuration, formatNumber } from "../lib/utils";
import { databaseMeta } from "../components/connections/connection-catalog";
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
  onOpenSql: (sql?: string) => void;
}) {
  const overview = useQuery({
    queryKey: ["overview", connectionId, database, schema],
    queryFn: () => api.getOverview(connectionId, database, schema || undefined),
  });
  const history = useQuery({ queryKey: ["sqlHistory", "overview", connectionId, database], queryFn: () => api.listSqlHistory(50) });
  const recents = useQuery({ queryKey: ["recentTables"], queryFn: api.listRecentTables });
  const scopedHistory = (history.data ?? []).filter((item) => item.connection_id === connectionId && item.database === database);
  const scopedRecents = (recents.data ?? []).filter((item) => item.connection_id === connectionId && item.database === database);
  const data = overview.data;

  if (overview.isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2.5 bg-background text-sm text-muted-foreground" role="status">
        <Spinner />
        正在读取数据库概览…
      </div>
    );
  }
  if (overview.isError || !data) {
    return (
      <EmptyState
        icon={Database}
        title="无法读取数据库概览"
        description={overview.error instanceof Error ? overview.error.message : "连接可能已断开，请检查连接后重试。"}
        action={<Button onClick={() => overview.refetch()}><RefreshCw className="size-3.5" />重试</Button>}
      />
    );
  }

  const engine = databaseMeta[data.database_type].label;
  const connectionName = connection?.name !== data.database ? connection?.name : undefined;
  const schemaName = data.schema || schema;
  const cards = [
    { label: "数据表", value: formatNumber(data.table_count), icon: Table2 },
    { label: "视图", value: formatNumber(data.view_count), icon: Layers3 },
    { label: "索引", value: formatNumber(data.index_count), icon: KeyRound },
    { label: "数据库大小", value: formatBytes(data.size_bytes), icon: HardDrive },
  ];
  const serverDetails = [
    { label: "数据库引擎", value: engine },
    { label: "服务器版本", value: data.version, mono: true },
    { label: "字符集", value: data.charset, mono: true },
    { label: "活动连接", value: data.active_connections },
    { label: "服务器", value: connection?.host && [connection.host, connection.port].filter(Boolean).join(":"), mono: true },
  ];

  return (
    <div className="@container h-full overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-[1340px] px-5 py-6 @min-[760px]:px-8 @min-[760px]:py-8">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-x-5 gap-y-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
              <Database className="size-[22px]" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h1 className="max-w-full truncate text-[26px] leading-tight font-semibold tracking-tight" title={data.database}>{data.database}</h1>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-success">
                  <span className="size-1.5 rounded-full bg-current" />
                  已连接
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {connectionName && <span className="max-w-60 truncate">{connectionName}</span>}
                {connectionName && <span className="text-border-strong" aria-hidden>·</span>}
                <span>{engine}</span>
                {schemaName && schemaName !== data.database && <><span className="text-border-strong" aria-hidden>·</span><span className="truncate font-mono">{schemaName}</span></>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button aria-label="刷新概览" title="刷新概览" size="icon" onClick={() => overview.refetch()} disabled={overview.isFetching}>
              <RefreshCw className={cn("size-4", overview.isFetching && "animate-spin")} />
            </Button>
            <Button onClick={() => onOpenEr()}><Network className="size-4" />ER 关系图</Button>
            <Button variant="default" onClick={() => onOpenSql()}><TerminalSquare className="size-4" />新建查询</Button>
          </div>
        </header>

        <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border @min-[640px]:grid-cols-4">
          {cards.map(({ label, value, icon: Icon }) => (
            <div key={label} className="min-w-0 bg-panel px-4 py-4 @min-[760px]:px-5">
              <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Icon className="size-4 shrink-0" />
                {label}
              </dt>
              <dd className="mt-2.5 truncate text-[24px] leading-none font-semibold tabular-nums tracking-tight" title={value}>{value}</dd>
            </div>
          ))}
        </dl>

        <div className="grid min-w-0 grid-cols-1 items-start gap-5 @min-[940px]:grid-cols-[minmax(0,1fr)_300px]">
          <section aria-labelledby="overview-objects" className="min-w-0 overflow-hidden rounded-xl border border-border bg-panel">
            <div className="flex items-center gap-2 px-5 py-4">
              <h2 id="overview-objects" className="text-sm font-semibold">表与视图</h2>
              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">{formatNumber(data.tables.length)}</span>
            </div>
            <div className="max-h-[480px] overflow-auto">
              <table className="w-full min-w-[400px] table-fixed border-separate border-spacing-0 text-xs">
                <thead className="sticky top-0 z-10 bg-panel-subtle text-[11px] text-muted-foreground">
                  <tr>
                    <th scope="col" className="border-y border-border px-5 py-2.5 text-left font-medium">名称</th>
                    <th scope="col" className="w-16 border-y border-border px-2 py-2.5 text-left font-medium">类型</th>
                    <th scope="col" className="w-[88px] border-y border-border px-3 py-2.5 text-right font-medium">估算行数</th>
                    <th scope="col" className="w-[84px] border-y border-border px-3 py-2.5 text-right font-medium">大小</th>
                    <th scope="col" className="w-[54px] border-y border-border p-0"><span className="sr-only">操作</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.tables.map((table) => {
                    const isView = table.kind.toLowerCase().includes("view");
                    const ObjectIcon = isView ? Layers3 : Table2;
                    return (
                      <tr key={table.schema + "." + table.name} className="group hover:bg-panel-subtle [&:not(:last-child)>td]:border-b [&>td]:border-border/75">
                        <td className="px-5 py-2.5">
                          <button type="button" onClick={() => onOpenData(table.name, table.schema || schema)} className="flex max-w-full items-center gap-2 rounded-sm text-left font-medium hover:text-primary" title={`浏览 ${table.name} 数据`}>
                            <ObjectIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{table.name}</span>
                          </button>
                          {table.comment && <p className="mt-1 truncate pl-[22px] text-[11px] text-muted-foreground" title={table.comment}>{table.comment}</p>}
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">{isView ? "视图" : "表"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{formatNumber(table.estimated_rows)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{formatBytes(table.size_bytes)}</td>
                        <td className="px-3 py-2 text-right">
                          <Button variant="ghost" size="icon-sm" onClick={() => onOpenTable(table.name, table.schema || schema)} title="查看表结构" aria-label={"查看 " + table.name + " 表结构"}>
                            <Columns3 className="size-4" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {data.tables.length === 0 && (
                    <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">当前数据库没有表或视图</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid min-w-0 gap-5 @min-[640px]:@max-[940px]:grid-cols-2">
            <section aria-labelledby="overview-connection" className="min-w-0 rounded-xl border border-border bg-panel px-5">
              <h2 id="overview-connection" className="border-b border-border py-4 text-sm font-semibold">连接信息</h2>
              <dl className="divide-y divide-border/75 pb-2 text-xs">
                {serverDetails.filter(({ value }) => value !== undefined && value !== null && value !== "").map(({ label, value, mono }) => (
                  <div key={label} className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{label}</dt>
                    <dd className={cn("min-w-0 truncate text-right font-medium", mono && "font-mono text-[11px]")} title={String(value)}>{value}</dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="text-muted-foreground">访问模式</dt>
                  <dd><Badge className={connection?.readonly ? "border-warning/20 bg-warning-soft text-warning" : "border-success/20 bg-success-soft text-success"}>{connection?.readonly ? "只读" : "读写"}</Badge></dd>
                </div>
              </dl>
            </section>

            <section aria-labelledby="overview-activity" className="min-w-0 rounded-xl border border-border bg-panel">
              <h2 id="overview-activity" className="border-b border-border px-5 py-4 text-sm font-semibold">最近活动</h2>
              <div className="p-2">
                {scopedRecents.slice(0, 3).map((recent) => (
                  <button type="button" key={recent.visited_at + "-" + recent.table} onClick={() => onOpenData(recent.table, recent.schema)} className="group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-panel-subtle">
                    <Table2 className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                    <span className="min-w-0"><span className="block truncate text-xs font-medium">{recent.table}</span><span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{recent.connection_name} / {recent.database}</span></span>
                  </button>
                ))}
                {scopedHistory.slice(0, 3).map((item) => (
                  <button type="button" key={item.id} onClick={() => onOpenSql(item.sql)} className="group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-panel-subtle">
                    <Clock3 className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                    <span className="min-w-0"><span className="block truncate font-mono text-[11px]">{item.sql.replace(/\s+/g, " ")}</span><span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className={item.status === "success" ? "text-success" : "text-danger"}>{item.status === "success" ? "成功" : "失败"}</span><span aria-hidden>·</span>{formatDuration(item.duration_ms)}</span></span>
                  </button>
                ))}
                {!scopedRecents.length && !scopedHistory.length && <p className="px-3 py-4 text-xs text-muted-foreground">暂无浏览或查询记录</p>}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
