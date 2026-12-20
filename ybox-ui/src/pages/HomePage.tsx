import {
  ArrowRight,
  Clock3,
  Database,
  FileCode2,
  History,
  LoaderCircle,
  Plug,
  Plus,
  SquarePen,
  Table2,
  Zap,
} from "lucide-react";
import type { DatabaseType, RecentTable, SqlHistoryEntry } from "../types/domain";
import { Button } from "../components/ui/Button";
import { ConnectionIcon, type ConnectionTone } from "../components/connections/ConnectionIcon";
import { cn } from "../lib/utils";

export interface WorkbenchTarget {
  kind: "sql" | "redis";
  id: string;
  name: string;
  address: string;
  tone: ConnectionTone;
  connected: boolean;
}

export interface HomeConnection extends WorkbenchTarget {
  engine?: string;
  readonly?: boolean;
  database?: string;
}

const engineLabels: Record<ConnectionTone, string> = {
  mysql: "MySQL",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
  redis: "Redis",
};

const quickEngines: Array<{ type: DatabaseType; label: string; tone: ConnectionTone; hint: string }> = [
  { type: "mysql", label: "MySQL", tone: "mysql", hint: "3306 · 常用引擎" },
  { type: "postgres", label: "PostgreSQL", tone: "postgres", hint: "5432 · 高级 SQL" },
  { type: "sqlite", label: "SQLite", tone: "sqlite", hint: "本地文件 · 零配置" },
];

function relativeTime(value: string) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return value;
  const diff = Date.now() - time;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(time).toLocaleDateString("zh-CN");
}

function tableLocation(item: RecentTable) {
  return [item.connection_name, item.database, item.schema && item.schema !== item.database ? item.schema : null]
    .filter(Boolean)
    .join(" / ");
}

function sqlPreview(sql: string) {
  return sql.replace(/\s+/g, " ").trim() || "（空 SQL）";
}

function OnboardingIllustration() {
  return (
    <svg viewBox="0 0 200 120" className="h-[108px] w-[180px] text-foreground" aria-hidden="true">
      <circle cx="100" cy="60" r="46" fill="var(--panel-subtle)" />
      <path d="M28 52 H48 L58 42" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="26" cy="52" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M34 76 H50 L60 66" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="32" cy="76" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M140 42 L150 32 H176" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="178" cy="32" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M140 66 L152 78 H172" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="174" cy="78" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M74 34 V72 A26 8 0 0 0 126 72 V34" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
      <ellipse cx="100" cy="34" rx="26" ry="8" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
      <path d="M74 46 A26 8 0 0 0 126 46" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M74 58 A26 8 0 0 0 126 58" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <line x1="88" y1="66" x2="94" y2="66" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="112" y="70" width="30" height="22" rx="6" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
      <text x="127" y="85" textAnchor="middle" fontSize="11" fontFamily="monospace" fontWeight="700" fill="currentColor">&lt;/&gt;</text>
    </svg>
  );
}

export function HomePage({
  target,
  connections,
  connecting,
  connectingId,
  recentTables = [],
  recentSql = [],
  onConnect,
  onEdit,
  onNewConnection,
  onSelect,
  onOpenRecentTable,
  onOpenRecentSql,
}: {
  target?: WorkbenchTarget;
  connections?: HomeConnection[];
  connecting?: boolean;
  connectingId?: string | null;
  recentTables?: RecentTable[];
  recentSql?: SqlHistoryEntry[];
  onConnect: (target: WorkbenchTarget) => void | Promise<void>;
  onEdit: (target: WorkbenchTarget) => void;
  onNewConnection: (type?: DatabaseType) => void;
  onSelect?: (target: HomeConnection) => void;
  onOpenRecentTable?: (recent: RecentTable) => void | Promise<void>;
  onOpenRecentSql?: (entry: SqlHistoryEntry) => void | Promise<void>;
}) {
  const items: HomeConnection[] = connections ?? (target ? [target] : []);
  const sqlCount = items.filter((item) => item.kind === "sql").length;
  const redisCount = items.length - sqlCount;
  const connectedCount = items.filter((item) => item.connected).length;
  const visibleTables = recentTables.slice(0, 4);
  const visibleSql = recentSql.slice(0, 3);

  const busyFor = (item: HomeConnection) => {
    if (connectingId) return connectingId === `${item.kind}:${item.id}`;
    return Boolean(connecting && target && target.kind === item.kind && target.id === item.id);
  };

  const stats = [
    { label: "连接总数", value: items.length, note: `${sqlCount} SQL · ${redisCount} Redis`, icon: Database },
    { label: "已连接", value: connectedCount, note: connectedCount ? "活动会话在线" : "尚未建立会话", icon: Plug },
    { label: "最近访问的表", value: recentTables.length, note: recentTables.length ? "可从最近活动快速打开" : "暂无访问记录", icon: Clock3 },
    { label: "最近 SQL", value: recentSql.length, note: recentSql.length ? "可在 SQL 工作台继续编辑" : "暂无执行记录", icon: FileCode2 },
  ];

  return (
    <div className="@container h-full overflow-y-auto bg-panel">
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-5 px-5 py-5 @min-[820px]:px-7 @min-[820px]:py-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-bold tracking-tight">数据库工作台</h1>
            <p className="mt-1.5 max-w-xl text-xs leading-5 text-muted-foreground">
              选择左侧或下方连接开始浏览和管理数据，或快速新建连接、继续最近的工作。
            </p>
          </div>
          <Button variant="default" size="md" className="shrink-0" onClick={() => onNewConnection()}>
            <Plus className="size-4" />新建连接
          </Button>
        </header>

        {items.length === 0 ? (
          <section className="flex flex-col items-center rounded-2xl border border-dashed border-border bg-panel-subtle/40 px-6 py-10 text-center">
            <OnboardingIllustration />
            <h2 className="mt-4 text-base font-semibold">还没有保存的连接</h2>
            <p className="mt-1.5 max-w-md text-xs leading-5 text-muted-foreground">
              选择一个数据库引擎创建第一个连接，连接后可浏览结构、查看数据、执行 SQL 与生成 ER 关系图。
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {quickEngines.map((item) => (
                <Button
                  key={item.type}
                  variant="secondary"
                  size="md"
                  aria-label={`新建 ${item.label} 连接`}
                  onClick={() => onNewConnection(item.type)}
                >
                  <ConnectionIcon type={item.tone} size="sm" />
                  {item.label}
                </Button>
              ))}
            </div>
            <p className="mt-3 text-[11px] text-muted-foreground">也可以点击右上角「新建连接」选择更多类型或导入 URI。</p>
          </section>
        ) : (
          <>
            <section aria-label="工作台统计" className="grid grid-cols-2 gap-3 @min-[860px]:grid-cols-4">
              {stats.map(({ label, value, note, icon: Icon }) => (
                <div key={label} role="group" aria-label={label} className="rounded-xl border border-border bg-panel px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-[11px] text-muted-foreground">{label}</p>
                    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
                      <Icon className="size-3.5" />
                    </span>
                  </div>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={note}>{note}</p>
                </div>
              ))}
            </section>

            <div className="grid items-start gap-4 @min-[1000px]:grid-cols-[minmax(0,1.65fr)_minmax(280px,1fr)]">
              <div className="flex min-w-0 flex-col gap-4">
                <section className="rounded-xl border border-border bg-panel p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="grid size-7 place-items-center rounded-lg bg-primary-soft text-primary">
                        <Database className="size-3.5" />
                      </span>
                      <h2 className="text-sm font-semibold">我的连接</h2>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">{items.length}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground">点击名称选中，连接后进入对应工作区</p>
                  </div>
                  <div className="mt-3 grid gap-3 @min-[620px]:grid-cols-2">
                    {items.map((item) => {
                      const selected = Boolean(target && target.kind === item.kind && target.id === item.id);
                      const busy = busyFor(item);
                      const label = item.name;
                      return (
                        <div
                          key={`${item.kind}:${item.id}`}
                          className={cn(
                            "flex flex-col gap-3 rounded-xl border p-3.5 transition-colors",
                            selected
                              ? "border-primary/50 bg-primary-soft/30 ring-1 ring-primary/10"
                              : "border-border bg-panel hover:border-border-strong hover:bg-muted/20",
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <ConnectionIcon type={item.tone} size="lg" connected={item.connected} />
                            <button
                              type="button"
                              aria-label={`选择连接 ${label}`}
                              disabled={!onSelect}
                              onClick={() => onSelect?.(item)}
                              className={cn("min-w-0 flex-1 text-left", onSelect && "cursor-pointer")}
                            >
                              <span className="flex items-center gap-1.5">
                                <span className="truncate text-[13px] leading-5 font-semibold">{label}</span>
                                {selected && (
                                  <span className="shrink-0 rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium text-primary">当前</span>
                                )}
                              </span>
                              <span className="mt-0.5 block truncate font-mono text-[11px] leading-4 text-muted-foreground">{item.address}</span>
                              <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                                <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/75">
                                  {item.engine ?? engineLabels[item.tone]}
                                </span>
                                {item.database && <span className="truncate">{item.database}</span>}
                                {item.readonly && <span className="rounded bg-warning-soft px-1.5 py-0.5 text-warning">只读</span>}
                                {item.connected && (
                                  <span className="inline-flex items-center gap-1 text-success">
                                    <span aria-hidden className="size-1.5 rounded-full bg-success" />已连接
                                  </span>
                                )}
                              </span>
                            </button>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant={selected ? "default" : "secondary"}
                              size="sm"
                              className="min-w-0 flex-1"
                              disabled={busy}
                              aria-label={`${item.connected ? "打开" : "连接"} ${label}`}
                              onClick={() => void onConnect(item)}
                            >
                              {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                              {busy ? "连接中…" : item.connected ? "打开" : "连接"}
                              {!busy && <ArrowRight className="size-3.5" />}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`编辑连接 ${label}`}
                              onClick={() => onEdit(item)}
                            >
                              <SquarePen className="size-3.5" />编辑
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-panel p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="grid size-7 place-items-center rounded-lg bg-primary-soft text-primary">
                        <Zap className="size-3.5" />
                      </span>
                      <div>
                        <h2 className="text-sm font-semibold">快速新建</h2>
                        <p className="text-[11px] text-muted-foreground">预选引擎，一步进入连接表单</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="打开连接类型选择"
                      onClick={() => onNewConnection()}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                    >
                      其他类型与 URI 导入
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                  <div className="mt-3 grid gap-2 @min-[560px]:grid-cols-3">
                    {quickEngines.map((item) => (
                      <button
                        key={item.type}
                        type="button"
                        aria-label={`新建 ${item.label} 连接`}
                        onClick={() => onNewConnection(item.type)}
                        className="group flex items-center gap-2 rounded-lg border border-border bg-panel px-2.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-muted/40"
                      >
                        <ConnectionIcon type={item.tone} size="md" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{item.label}</span>
                          <span className="block truncate text-[10px] text-muted-foreground">{item.hint}</span>
                        </span>
                        <Plus className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                      </button>
                    ))}
                  </div>
                </section>
              </div>

              <section className="rounded-xl border border-border bg-panel p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="grid size-7 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <History className="size-3.5" />
                    </span>
                    <h2 className="text-sm font-semibold">最近活动</h2>
                  </div>
                  <span className="text-[10px] text-muted-foreground">来自本机记录</span>
                </div>
                <div className="mt-3">
                  <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">最近访问的表</p>
                  {visibleTables.length ? (
                    <div className="mt-1.5 space-y-0.5">
                      {visibleTables.map((item, index) => (
                        <button
                          key={`${item.connection_id}-${item.database}-${item.schema ?? ""}-${item.table}-${index}`}
                          type="button"
                          disabled={!onOpenRecentTable}
                          aria-label={`打开最近表 ${item.table}`}
                          onClick={() => void onOpenRecentTable?.(item)}
                          className="group flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors enabled:hover:bg-muted disabled:cursor-default"
                        >
                          <Table2 className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11px] font-medium">{item.table}</span>
                            <span className="block truncate text-[10px] text-muted-foreground">{tableLocation(item)}</span>
                          </span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">{relativeTime(item.visited_at)}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1.5 rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] leading-5 text-muted-foreground">
                      连接数据库并打开表后，最近访问会显示在这里。
                    </p>
                  )}
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">最近 SQL</p>
                  {visibleSql.length ? (
                    <div className="mt-1.5 space-y-0.5">
                      {visibleSql.map((entry) => {
                        const preview = sqlPreview(entry.sql);
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={!onOpenRecentSql}
                            aria-label={`打开最近 SQL ${preview.slice(0, 40)}`}
                            onClick={() => void onOpenRecentSql?.(entry)}
                            className="group flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors enabled:hover:bg-muted disabled:cursor-default"
                          >
                            <span
                              aria-hidden
                              className={cn("size-1.5 shrink-0 rounded-full", entry.status === "success" ? "bg-success" : "bg-danger")}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-mono text-[11px]">{preview}</span>
                              <span className="block truncate text-[10px] text-muted-foreground">
                                {[entry.connection_name, entry.database].filter(Boolean).join(" / ")} · {relativeTime(entry.executed_at)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-1.5 rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] leading-5 text-muted-foreground">
                      还没有执行记录，在 SQL 工作区查询后会显示在这里。
                    </p>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
