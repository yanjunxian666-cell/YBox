import { useMemo, useState } from "react";
import { Check, ChevronRight, HardDrive, LockKeyhole, Search } from "lucide-react";
import type { DatabaseType } from "../../types/domain";
import { cn } from "../../lib/utils";
import {
  connectionTypes,
  type ConnectionTypeEntry,
} from "./connection-catalog";

const typeHints: Record<DatabaseType, string> = {
  mysql: "通过主机与端口连接",
  postgres: "通过主机与端口连接",
  sqlite: "打开本地数据库文件",
};

export function ConnectionTypeIcon({
  entry,
}: {
  entry: Pick<ConnectionTypeEntry, "icon" | "tone">;
}) {
  const Icon = entry.tone === "sqlite" ? HardDrive : entry.icon;
  return (
    <span
      className={cn("ybox-connection-icon", `ybox-connection-icon--${entry.tone}`)}
      aria-hidden="true"
    >
      <Icon strokeWidth={1.8} />
    </span>
  );
}

export function ConnectionTypePicker({
  onSelect,
  selected,
}: {
  onSelect: (databaseType: DatabaseType | "redis") => void;
  selected?: DatabaseType | "redis";
}) {
  const [query, setQuery] = useState("");
  const entries = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term
      ? connectionTypes.filter((entry) => `${entry.label} ${entry.id}`.toLocaleLowerCase().includes(term))
      : connectionTypes;
  }, [query]);
  const available = entries.filter((entry) => entry.available);
  const planned = entries.filter((entry) => !entry.available);

  const renderEntry = (entry: ConnectionTypeEntry) => (
    <button
      key={entry.id}
      type="button"
      disabled={!entry.available}
      title={entry.plannedNote}
      aria-label={`${entry.label}${entry.available ? "" : `，${entry.plannedNote}`}`}
      aria-pressed={entry.available ? selected === entry.id : undefined}
      onClick={() => entry.id === "redis" ? onSelect("redis") : entry.databaseType && onSelect(entry.databaseType)}
      className={cn(
        "ybox-connection-type",
        entry.available && selected === entry.id && "is-selected",
        !entry.available && "is-planned",
      )}
    >
      <ConnectionTypeIcon entry={entry} />
      <span className="ybox-connection-type__copy">
        <span className="ybox-connection-type__label">{entry.label}</span>
        {entry.id === "redis" && <span className="ybox-connection-type__hint">键值浏览与命令行</span>}
        {entry.databaseType && (
          <span className="ybox-connection-type__hint">{typeHints[entry.databaseType]}</span>
        )}
      </span>
      {entry.available ? (
        selected === entry.id && (
          <span className="ybox-connection-type__check" aria-hidden="true">
            <Check strokeWidth={3} />
          </span>
        )
      ) : (
        <LockKeyhole className="ybox-connection-type__lock" aria-hidden="true" />
      )}
    </button>
  );

  return (
    <div className="ybox-connection-typepicker">
      <div className="ybox-connection-search-wrap">
        <Search className="ybox-connection-search-icon" aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="ybox-connection-search"
          placeholder="搜索连接类型"
          aria-label="搜索连接类型"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {available.length > 0 && (
        <section aria-label="可用数据库">
          <div className="ybox-connection-grid">
            {available.map(renderEntry)}
          </div>
        </section>
      )}
      {planned.length > 0 && (
        <details className="ybox-connection-planned" open={query.trim() ? true : undefined}>
          <summary>
            <ChevronRight aria-hidden="true" />
            计划支持的连接类型
          </summary>
          {(["database", "server"] as const).map((kind) => {
            const group = planned.filter((entry) => entry.kind === kind);
            if (!group.length) return null;
            return (
              <section key={kind}>
                <h3>{kind === "database" ? "数据库" : "服务器"}</h3>
                <div className="ybox-connection-grid">{group.map(renderEntry)}</div>
              </section>
            );
          })}
        </details>
      )}
      {entries.length === 0 && (
        <div className="ybox-connection-typepicker__empty">
          没有匹配“{query}”的连接类型
        </div>
      )}
    </div>
  );
}
