import { useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Gauge,
  Search,
  Send,
  Server,
  Sparkles,
  X,
  Clock3,
  Database,
  FileCode2,
  History,
  LoaderCircle,
  Plug,
  Plus,
  SquarePen,
  Table2,
} from "lucide-react";
import type { DatabaseType, RecentTable, SqlHistoryEntry } from "../types/domain";
import { Input, Select } from "../components/ui/Input";
import { Button } from "../components/ui/Button";
import { ConnectionIcon, type ConnectionTone } from "@/features/connections/ConnectionIcon";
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

const shortcuts = [
  { id: "testing", section: "testing", view: "request", label: "API 请求", hint: "调试 HTTP 接口", icon: Send, color: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  { id: "operations", section: "operations", view: "servers", label: "服务器", hint: "管理 SSH 连接", icon: Server, color: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  { id: "docker", section: "docker", view: "projects", label: "Docker 项目", hint: "识别 Compose 环境", icon: Boxes, color: "bg-violet-500/10 text-violet-600 dark:text-violet-400" },
  { id: "toolbox", section: "toolbox", view: "speed", label: "网络测速", hint: "查看出口与延迟", icon: Gauge, color: "bg-orange-500/10 text-orange-600 dark:text-orange-400" },
  { id: "assistant", label: "AI 对话", hint: "对话、Agent 与语音", icon: Sparkles, color: "bg-primary/10 text-primary" },
] as const;

const engineLabels: Record<ConnectionTone, string> = {
  mysql: "MySQL",
  mariadb: "MariaDB",
  postgres: "PostgreSQL",
  sqlite: "SQLite",
  sqlserver: "SQL Server",
  oracle: "Oracle",
  mongodb: "MongoDB",
  redis: "Redis",
};

const quickEngines: Array<{ type: DatabaseType; label: string; tone: ConnectionTone; hint: string }> = [
  { type: "mysql", label: "MySQL", tone: "mysql", hint: "3306 · 常用引擎" },
  { type: "mariadb", label: "MariaDB", tone: "mariadb", hint: "3306 · 兼容 MySQL" },
  { type: "postgres", label: "PostgreSQL", tone: "postgres", hint: "5432 · 高级 SQL" },
  { type: "sqlserver", label: "SQL Server", tone: "sqlserver", hint: "1433 · TDS" },
  { type: "oracle", label: "Oracle", tone: "oracle", hint: "1521 · 服务名" },
  { type: "sqlite", label: "SQLite", tone: "sqlite", hint: "本地文件 · 零配置" },
  { type: "mongodb", label: "MongoDB", tone: "mongodb", hint: "27017 · 文档集合" },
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
  onNavigate,
  resumeTitle,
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
  onOpenAssistant,
}: {
  onNavigate?: (section: string, view?: string) => void;
  onOpenAssistant?: () => void;
  resumeTitle?: string;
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
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  const [activity, setActivity] = useState("all");
  const keywords = query.trim().toLowerCase().split(/\s+/);
  const filtered = items.filter(item => {
    if (scope === "online" ? !item.connected : scope !== "all" && item.kind !== scope) return false;
    const text = [item.name, item.address, item.engine, engineLabels[item.tone], item.database].join(" ").toLowerCase();
    return keywords.every(word => text.includes(word));
  });

  const saved = new Set(items.filter(item => item.kind === "sql").map(item => item.id));
  const tables = recentTables.filter(item => saved.has(item.connection_id));
  const history = recentSql.filter(item => saved.has(item.connection_id));
  const activities = [
    ...tables.map(item => ({ type: "table" as const, at: item.visited_at, item })),
    ...history.map(item => ({ type: "sql" as const, at: item.executed_at, item })),
  ].filter(row => activity === "all" || activity === row.type)
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
    .slice(0, 6);

  const busyFor = (item: HomeConnection) => {
    if (connectingId) return connectingId === `${item.kind}:${item.id}`;
    return Boolean(connecting && target && target.kind === item.kind && target.id === item.id);
  };

  const stats = [
    { label: "连接总数", value: items.length, note: `${sqlCount} SQL · ${redisCount} Redis`, icon: Database },
    { label: "已连接", value: connectedCount, icon: Plug },
    { label: "最近访问的表", value: tables.length, icon: Clock3 },
    { label: "最近 SQL", value: history.length, icon: FileCode2 },
  ];

  return (
    <div className="@container h-full overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-4 px-5 py-5 @min-[820px]:px-7 @min-[820px]:py-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-bold tracking-tight">{onNavigate ? "工作台" : "数据库工作台"}</h1>
            {!onNavigate && <p className="mt-1 text-xs text-muted-foreground">选择左侧或下方连接开始浏览和管理数据。</p>}
            {onNavigate && <p className="mt-1 text-xs text-muted-foreground">连接数据库、管理服务器、调试接口与使用 AI 助手</p>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {onNavigate && resumeTitle && (
              <Button title={resumeTitle} onClick={() => onNavigate("database")}>
                <ArrowRight className="size-3.5" />继续工作
                <span className="max-w-36 truncate text-muted-foreground">{resumeTitle}</span>
              </Button>
            )}
            <Button variant="default" onClick={() => onNewConnection()}>
              <Plus className="size-4" />新建连接
            </Button>
          </div>
        </header>

        {onNavigate && (
          <nav aria-label="常用工具" className="grid grid-cols-2 gap-2.5 @min-[560px]:grid-cols-3 @min-[960px]:grid-cols-5">
            {shortcuts.filter((item) => item.id !== "assistant" || onOpenAssistant).map((item) => {
              const { id, label, hint, icon: Icon, color } = item;
              return (
              <button key={id} type="button" aria-label={label} onClick={() => {
                if (id === "assistant") onOpenAssistant?.();
                else onNavigate(item.section, item.view);
              }}
                className="group relative flex min-w-0 items-center gap-2.5 rounded-xl border border-border bg-panel px-3 py-3 text-left shadow-xs transition-all hover:-translate-y-0.5 hover:border-border-strong hover:shadow-sm focus-visible:outline-2 focus-visible:outline-primary">
                <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", color)}><Icon size={18} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold">{label}</span>
                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground" title={hint}>{hint}</span>
                </span>
                <ArrowUpRight size={14} className="absolute top-2.5 right-2.5 shrink-0 text-muted-foreground/45 transition-colors group-hover:text-primary" />
              </button>
              );
            })}
          </nav>
        )}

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
            <section aria-label="工作台统计" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border shadow-xs @min-[720px]:grid-cols-4">
              {stats.map(({ label, value, note, icon: Icon }) => (
                <div key={label} role="group" aria-label={label} className="flex min-w-0 items-center gap-3 bg-panel px-4 py-3">
                  <span className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-lg",
                    label === "已连接" && value ? "bg-success-soft text-success" : "bg-panel-subtle text-muted-foreground",
                  )}>
                    <Icon size={15} />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[11px] text-muted-foreground">{label}</p>
                    <div className="mt-0.5 flex items-baseline gap-1.5">
                      <strong className="text-lg font-semibold leading-none tabular-nums">{value}</strong>
                      {note && <span className="truncate text-[11px] text-muted-foreground" title={note}>{note}</span>}
                    </div>
                  </div>
                </div>
              ))}
            </section>

            <section className="overflow-hidden rounded-xl border border-border bg-panel shadow-xs">
              <div className="grid items-stretch @min-[760px]:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.9fr)] @min-[760px]:divide-x @min-[760px]:divide-border">
                <div className="flex min-w-0 flex-col">
                  <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-3">
                    <h2 className="mr-auto text-sm font-semibold">我的连接</h2>
                    <div className="relative min-w-32 flex-1 @min-[760px]:max-w-[220px]">
                      <Search size={14} className="pointer-events-none absolute top-2 left-2.5 text-muted-foreground" />
                      <Input type="text" aria-label="搜索连接" placeholder="名称、地址或库名" className="h-7.5 pr-7 pl-8"
                        value={query} onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => { if (e.key === "Escape") setQuery(""); }} />
                      {query && <button type="button" aria-label="清除搜索" onClick={() => setQuery("")}
                        className="absolute inset-y-0 right-0 px-2 text-muted-foreground hover:text-foreground"><X size={13} /></button>}
                    </div>
                    <Select aria-label="筛选连接" value={scope} onChange={e => setScope(e.target.value)} className="h-7.5 w-[5.5rem] text-xs">
                      <option value="all">全部</option>
                      <option value="online">在线</option>
                      <option value="sql">SQL</option>
                      <option value="redis">Redis</option>
                    </Select>
                  </div>
                  <div aria-label="我的连接" className="min-h-0 flex-1 divide-y divide-border">
                    {filtered.map(item => {
                      const selected = target?.kind === item.kind && target.id === item.id;
                      const busy = busyFor(item);
                      return (
                        <div key={item.kind + ":" + item.id} className={cn("flex items-center gap-2 px-3.5 py-2.5 transition-colors",
                          selected ? "bg-primary-soft/40" : "hover:bg-panel-subtle")}>
                          <button type="button" aria-label={"选择连接 " + item.name} aria-pressed={selected}
                            disabled={!onSelect} onClick={() => onSelect?.(item)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                            <ConnectionIcon type={item.tone} connected={item.connected} />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                <span className="truncate text-[13px] font-semibold" title={item.name}>{item.name}</span>
                                {selected && <span className="shrink-0 rounded bg-primary-soft px-1.5 py-px text-[11px] leading-4 text-primary">当前</span>}
                                {item.readonly && <span className="shrink-0 text-[11px] text-warning">只读</span>}
                                {item.connected && <span className="shrink-0 text-[11px] text-success">已连接</span>}
                              </span>
                              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span className="shrink-0">{item.engine ?? engineLabels[item.tone]}</span>
                                <span className="truncate font-mono" title={item.address}>{item.address}</span>
                                {item.database && <span className="truncate" title={item.database}>{item.database}</span>}
                              </span>
                            </span>
                          </button>
                          <Button variant="ghost" size="icon-sm" title="编辑连接" aria-label={"编辑连接 " + item.name} onClick={() => onEdit(item)}>
                            <SquarePen size={14} />
                          </Button>
                          <Button variant="secondary" size="sm" disabled={busy}
                            aria-label={(item.connected ? "打开 " : "连接 ") + item.name} onClick={() => void onConnect(item)}>
                            {busy && <LoaderCircle className="size-3.5 animate-spin" />}
                            {busy ? "连接中…" : item.connected ? "打开" : "连接"}
                          </Button>
                        </div>
                      );
                    })}
                    {!filtered.length && <div className="py-7 text-center text-xs text-muted-foreground">
                      没有匹配的连接
                      <Button variant="ghost" size="sm" onClick={() => { setScope("all"); setQuery(""); }}>重置筛选</Button>
                    </div>}
                  </div>
                  <div className="mt-auto border-t border-border bg-panel-subtle/40 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold">快速新建</h3>
                      <button
                        type="button"
                        aria-label="打开连接类型选择"
                        onClick={() => onNewConnection()}
                        className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                      >
                        其他类型
                        <ArrowRight className="size-3.5" />
                      </button>
                    </div>
                    <div className="grid gap-2 @min-[490px]:grid-cols-2 @min-[760px]:grid-cols-4">
                      {quickEngines.map((item) => (
                        <button
                          key={item.type}
                          type="button"
                          aria-label={`新建 ${item.label} 连接`}
                          onClick={() => onNewConnection(item.type)}
                          className="group flex items-center gap-2 rounded-lg border border-border bg-panel px-2.5 py-2 text-left transition-colors hover:border-border-strong"
                        >
                          <ConnectionIcon type={item.tone} size="sm" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium">{item.label}</span>
                            <span className="block truncate text-[10px] text-muted-foreground">{item.hint}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div role="region" aria-label="最近活动" className="flex min-h-0 min-w-0 flex-col border-t border-border @min-[760px]:border-t-0">
                  <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
                    <h2 className="flex items-center gap-2 text-sm font-semibold"><History size={15} />最近活动</h2>
                    <Select aria-label="筛选最近活动" value={activity} onChange={e => setActivity(e.target.value)} className="h-7.5 w-[5.5rem] text-xs">
                      <option value="all">全部</option>
                      <option value="table">数据表</option>
                      <option value="sql">SQL</option>
                    </Select>
                  </div>
                  <div className="max-h-[28rem] divide-y divide-border overflow-y-auto">
                    {activities.map(row => {
                      const table = row.type === "table" ? row.item : null;
                      const sql = row.type === "sql" ? row.item : null;
                      const title = row.type === "table" ? row.item.table : sqlPreview(row.item.sql);
                      const location = table ? tableLocation(table) : [row.item.connection_name, row.item.database].filter(Boolean).join(" / ");
                      const Icon = table ? Table2 : FileCode2;
                      return (
                        <button key={table ? JSON.stringify([table.connection_id, table.database, table.schema, table.table]) : sql?.id}
                          type="button" disabled={table ? !onOpenRecentTable : !onOpenRecentSql}
                          aria-label={table ? "打开最近表 " + title : "打开最近 SQL " + title.slice(0,40)}
                          onClick={() => row.type === "table" ? void onOpenRecentTable?.(row.item) : void onOpenRecentSql?.(row.item)}
                          className="flex w-full min-w-0 items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors enabled:hover:bg-panel-subtle">
                          <Icon size={15} className={cn("shrink-0", table ? "text-primary" : "text-muted-foreground")} />
                          <span className="min-w-0 flex-1">
                            <span className={cn("block truncate text-xs font-medium", sql && "font-mono")} title={title}>{title}</span>
                            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground" title={location}>{location}</span>
                          </span>
                          <span className="shrink-0 text-right text-[11px] text-muted-foreground">
                            <time dateTime={row.at}>{relativeTime(row.at)}</time>
                            {sql && <span className={cn("mt-0.5 block tabular-nums", sql.status === "error" && "text-danger")}>
                              {sql.status === "error" ? "执行失败" : sql.duration_ms + " ms"}
                            </span>}
                          </span>
                        </button>
                      );
                    })}
                    {!activities.length && (
                      <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center text-xs leading-5 text-muted-foreground">
                        <span className="mb-1 grid size-10 place-items-center rounded-xl bg-panel-subtle text-muted-foreground">
                          <History size={18} />
                        </span>
                        {activity !== "sql" && <p>连接数据库并打开表后，最近访问会显示在这里。</p>}
                        {activity !== "table" && <p>还没有执行记录，在 SQL 工作区查询后会显示在这里。</p>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
