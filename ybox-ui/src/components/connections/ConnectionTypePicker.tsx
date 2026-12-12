import { useMemo, useState } from "react";
import { ChevronRight, LockKeyhole, Search } from "lucide-react";
import type { DatabaseType } from "../../types/domain";
import { cn } from "../../lib/utils";
import {
  connectionTypes,
  supportedDatabaseTypes,
  type ConnectionTypeEntry,
} from "./connection-catalog";

export function ConnectionTypeIcon({
  entry,
  size = "md",
}: {
  entry: Pick<ConnectionTypeEntry, "icon" | "tone">;
  size?: "sm" | "md";
}) {
  const Icon = entry.icon;
  return (
    <span
      className={cn(
        "ybox-connection-icon",
        `ybox-connection-icon--${entry.tone}`,
        size === "sm" ? "ybox-connection-icon--sm" : "ybox-connection-icon--md",
      )}
      aria-hidden="true"
    >
      <Icon strokeWidth={1.8} />
    </span>
  );
}

export function ConnectionTypePicker({
  onSelect,
  selected,
  supportedOnly = false,
}: {
  onSelect: (databaseType: DatabaseType) => void;
  selected?: DatabaseType;
  supportedOnly?: boolean;
}) {
  const [query, setQuery] = useState("");
  const entries = useMemo(() => {
    const source = supportedOnly ? supportedDatabaseTypes() : connectionTypes;
    const term = query.trim().toLocaleLowerCase();
    return term
      ? source.filter((entry) => `${entry.label} ${entry.id}`.toLocaleLowerCase().includes(term))
      : source;
  }, [query, supportedOnly]);

  const renderEntry = (entry: ConnectionTypeEntry) => (
    <button
      key={entry.id}
      type="button"
      disabled={!entry.available}
      title={entry.plannedNote}
      aria-label={`${entry.label}${entry.available ? "" : `，${entry.plannedNote}`}`}
      onClick={() => entry.databaseType && onSelect(entry.databaseType)}
      className={cn(
        "ybox-connection-type",
        selected === entry.databaseType && "is-selected",
        !entry.available && "is-planned",
      )}
    >
      <ConnectionTypeIcon entry={entry} />
      <span className="ybox-connection-type__label">{entry.label}</span>
      {entry.available ? (
        selected === entry.databaseType && <span className="ybox-connection-type__selected-dot" />
      ) : (
        <LockKeyhole className="ybox-connection-type__lock" />
      )}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-9 w-full rounded-md border border-border bg-panel pl-9 pr-3 text-xs outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary"
          placeholder="搜索连接类型"
          aria-label="搜索连接类型"
        />
      </div>
      {(["database", "server"] as const).map((kind) => {
        const group = entries.filter((entry) => entry.kind === kind);
        if (!group.length) return null;
        return (
          <section key={kind}>
            <h3 className="mb-2 text-xs font-medium text-foreground">
              {kind === "database" ? "数据库" : "服务器"}
            </h3>
            <div className={cn("ybox-connection-grid", supportedOnly && "ybox-connection-grid--compact")}>
              {group.map(renderEntry)}
            </div>
          </section>
        );
      })}
      {entries.length === 0 && (
        <div className="py-8 text-center text-xs text-muted-foreground">
          没有匹配“{query}”的连接类型
        </div>
      )}
      {!supportedOnly && (
        <p className="flex items-center gap-1.5 border-t border-border pt-3 text-[11px] text-muted-foreground">
          <LockKeyhole className="h-3 w-3" />
          带锁的类型尚未实现，不能保存或测试连接。
        </p>
      )}
    </div>
  );
}

export function TypeChangeButton({
  databaseType,
  onChange,
}: {
  databaseType: DatabaseType;
  onChange: (databaseType: DatabaseType) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        更改类型 <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="absolute left-0 top-6 z-10 w-[280px] rounded-lg border border-border bg-panel p-3 shadow-xl">
          <ConnectionTypePicker
            supportedOnly
            selected={databaseType}
            onSelect={(nextType) => {
              onChange(nextType);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
